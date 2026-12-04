import { atomicWriteFile } from './atomic-fs.mjs';
import { PHASE_PRESETS, formatTokenCap } from './config.mjs';
import { listMemoryItems, searchArchives } from './archive.mjs';
import { getCheckpointPath } from './paths.mjs';

export function detectTaskPhase(analysis) {
  const counts = analysis?.toolCounts || {};
  const reads = (counts.read_file || 0) + (counts.view_file || 0) + (counts.search_web || 0) + (counts.grep_search || 0);
  const writes = (counts.write_file || 0) + (counts.edit_file || 0) + (counts.replace_file_content || 0) + (counts.multi_replace_file_content || 0);
  const cmds = counts.run_command || 0;
  const errors = analysis?.errorHits || 0;

  const recentText = (analysis?.recentUsers || []).join(' ').toLowerCase();
  if (/(review|audit|diff|pr |code review|评审|审查)/.test(recentText)) return 'review';
  if (errors >= 2 || /(fix|bug|error|fail|crash|debug|报错|修复|排查)/.test(recentText)) return 'debugging';
  if (writes >= 2) return 'coding';
  if (reads > writes * 2 && cmds <= 2) return 'research';
  return 'coding';
}

export function computeDynamicScore(block, phaseId = 'coding') {
  if (block.immutable) return 99;
  if (block.pinned) return 100;
  const preset = PHASE_PRESETS[phaseId] || PHASE_PRESETS.coding;
  const base = preset.weights[block.category] || 50;
  const age = Math.max(0, Number(block.age || 0));
  const recencyBonus = Math.round(28 * Math.exp(-0.22 * age));
  const bloatPenalty = Math.round(Math.log2(1 + (block.tokens || 0) / 1800) * 5);
  return Math.max(5, Math.min(98, Math.round(base * 0.72 + recencyBonus - bloatPenalty)));
}

export function buildDryRunPlan(blocks, config, usedPct, activePhase) {
  const keepTurns = config.keepRecentTurns || 3;
  const targetTier = usedPct >= config.l3Pct
    ? 'L3'
    : (usedPct >= config.l2Pct ? 'L2' : 'L1');

  const items = blocks.map((b) => {
    const score = computeDynamicScore(b, activePhase);
    let action = 'KEEP';
    let newTokens = b.tokens;
    let reason = '高权保护';

    if (b.immutable) {
      action = 'KEEP';
      reason = '系统常驻';
    } else if (b.pinned) {
      action = 'PINNED';
      reason = '已 Pin 锁定';
    } else if (b.status !== 'active') {
      action = 'ALREADY';
      reason = '已归档/遮蔽';
    } else if (b.age <= keepTurns && targetTier !== 'L3') {
      action = 'KEEP';
      reason = `工作尾保护 (${keepTurns}轮)`;
    } else if (b.category === 'tools' || (b.category === 'files' && score < 62)) {
      action = 'MASK';
      newTokens = Math.min(b.tokens, Math.max(160, Math.round(b.tokens * 0.08)));
      reason = `L1 观测遮蔽 (分:${score})`;
    } else if (targetTier === 'L2' || targetTier === 'L3' || score < 60) {
      action = 'FOLD';
      newTokens = Math.min(b.tokens, Math.max(300, Math.round(b.tokens * 0.22)));
      reason = `L2 增量折叠 (分:${score})`;
    }

    return {
      id: b.id,
      title: b.title,
      category: b.category,
      tokens: b.tokens,
      score,
      action,
      saved: Math.max(0, b.tokens - newTokens),
      newTokens,
      reason,
      block: b,
    };
  });

  const totalSaved = items.reduce((s, x) => s + x.saved, 0);
  return { targetTier, activePhase, items, totalSaved };
}

export function buildGuidedCompactCommand(cid, analysis, config, activePhase) {
  const preset = PHASE_PRESETS[activePhase] || PHASE_PRESETS.coding;
  const pinnedBlocks = (analysis?.blocks || []).filter((b) => b.pinned).map((b) => b.title);
  const vault = listMemoryItems(cid, 8).map((m) => `[${m.kind}] ${m.content}`);
  const modFiles = (analysis?.modifiedFiles || []).slice(-6);
  const archives = searchArchives('', { conversationId: cid, limit: 5 }).map((a) => a.ref);

  const parts = [`/compact 聚焦保留【${preset.nameZh}/${preset.nameEn}】关键状态：`];
  if (vault.length) parts.push(`核心记忆：${vault.slice(0, 4).join('；')}。`);
  if (pinnedBlocks.length) parts.push(`已 Pin 锁定块：${pinnedBlocks.slice(0, 4).join('、')}。`);
  if (modFiles.length) parts.push(`活跃修改文件：${modFiles.join(', ')}。`);
  if (archives.length) parts.push(`已落盘 FTS5 归档索引：${archives.join(', ')}（旧工具日志可安全折叠，需要时按 ref# 召回）。`);
  return parts.join(' ');
}

export function buildCheckpointMarkdown(cid, title, analysis, activePhase) {
  const preset = PHASE_PRESETS[activePhase] || PHASE_PRESETS.coding;
  const pinnedBlocks = (analysis?.blocks || []).filter((b) => b.pinned);
  const vault = listMemoryItems(cid, 15);
  const archives = searchArchives('', { conversationId: cid, limit: 12 });

  const lines = [
    `# ContextPilot Checkpoint · ${title || cid}`,
    `- Conversation ID: \`${cid}\``,
    `- Phase: **${preset.nameZh} (${preset.nameEn})**`,
    `- Updated: ${new Date().toISOString()}`,
    '',
    '## 1. Core Decisions & Memory Vault (Pin 不变量)',
    ...(vault.length ? vault.map((m) => `- **[${m.kind}/${m.tag}]** ${m.content}`) : ['- (暂无手动记录，自动保留以下关键上下文)']),
    ...(pinnedBlocks.length ? pinnedBlocks.map((b) => `- **[Pinned Block]** ${b.title}: ${b.snippet}`) : []),
    '',
    '## 2. Recent User Goals (最近诉求)',
    ...(analysis?.recentUsers?.length
      ? analysis.recentUsers.slice(-3).map((u, i) => `${i + 1}. ${u}`)
      : ['(未提取到近期用户诉求)']),
    '',
    '## 3. Active & Modified Files (活跃代码文件)',
    ...(analysis?.modifiedFiles?.length
      ? analysis.modifiedFiles.map((f) => `- \`${f}\``)
      : ['- (暂无文件写入记录)']),
    '',
    '## 4. Latest Assistant Progress (最新进展)',
    analysis?.lastAssistant || '(暂无助手阶段总结)',
    '',
    '## 5. SQLite FTS5 Reversible Archive Handles (可按需召回)',
    ...(archives.length
      ? archives.map((a) => `- \`${a.ref}\` [${a.tier}] ${a.title} (原 ${a.orig_tokens} → ${a.kept_tokens} tok)`)
      : ['- (当前无归档句柄)']),
  ];

  return { path: getCheckpointPath(cid), markdown: lines.join('\n') + '\n' };
}

export function writeCheckpointMarkdown(cid, title, analysis, activePhase) {
  const cp = buildCheckpointMarkdown(cid, title, analysis, activePhase);
  atomicWriteFile(cp.path, cp.markdown, 'utf-8');
  return cp;
}

export function buildHandoffBrief(cid, title, analysis, activePhase, lang = 'zh', maxTokens = 200000, { focusGoal = '' } = {}) {
  const { path: cpPath } = writeCheckpointMarkdown(cid, title, analysis, activePhase);
  const preset = PHASE_PRESETS[activePhase] || PHASE_PRESETS.coding;
  const capLabel = formatTokenCap(maxTokens);
  const goal = String(focusGoal || '').trim();
  const vault = listMemoryItems(cid, 10);
  const pinnedBlocks = (analysis?.blocks || []).filter((b) => b.pinned);
  const archives = searchArchives('', { conversationId: cid, limit: 8 });
  const recentUsers = (analysis?.recentUsers || []).slice(-3);
  const modFiles = (analysis?.modifiedFiles || []).slice(-10);

  if (lang === 'en') {
    const capNote = maxTokens <= 200000 ? `${capLabel} pricing/compaction cliff` : `${capLabel} context ceiling`;
    const lines = [
      goal
        ? `Branching from previous session ("${title}", ID: ${cid}) via **ContextPilot** with a clean 0-token context.`
        : `Seamlessly continue from previous session ("${title}", ID: ${cid}), auto-handed off by **ContextPilot** to reset context to 0 tokens before the ${capNote}.`,
      `- Active Phase: **${preset.nameEn}** | Checkpoint file: \`${cpPath}\``,
      ...(goal ? ['', '### 🎯 Branch Focus Goal', goal] : []),
      '',
      '### 1. Recent User Requests',
      ...(recentUsers.length ? recentUsers.map((u, i) => `${i + 1}. ${u}`) : ['(None extracted)']),
    ];
    if (vault.length || pinnedBlocks.length) {
      lines.push('', '### 2. Pinned Decisions & Invariants');
      for (const m of vault) lines.push(`- **[${m.kind}]** ${m.content}`);
      for (const b of pinnedBlocks) lines.push(`- **[Pinned]** ${b.title} — ${b.snippet}`);
    }
    if (modFiles.length) {
      lines.push('', '### 3. Modified Files', ...modFiles.map((f) => `- \`${f}\``));
    }
    if (analysis?.lastAssistant) {
      lines.push('', '### 4. Latest Progress', analysis.lastAssistant);
    }
    if (archives.length) {
      lines.push('', '### 5. Archived Logs/Outputs (Recall via `context_pilot_restore_ref`)');
      for (const a of archives) lines.push(`- \`${a.ref}\`: ${a.title}`);
    }
    lines.push(
      '',
      'Instruction: This structured brief contains everything required to continue. Confirm takeover in 2 concise sentences and continue or wait for my next instruction. **Do NOT read the old `transcript.jsonl`** (use `context_pilot_search_archive` / `context_pilot_restore_ref` only if a specific archived detail is needed).'
    );
    return lines.join('\n');
  }

  const capNoteZh = maxTokens <= 200000 ? `${capLabel} 费率翻倍红线` : `${capLabel} 上下文上限红线`;
  const lines = [
    goal
      ? `请基于原会话「${title}」（ID: ${cid}）以 **0-Token 纯净上下文**开展新的分支任务（由 **ContextPilot** 生成结构化交接）。`
      : `请无缝续接上一个对话（原会话「${title}」，ID: ${cid}，已由 **ContextPilot** 触发无损交接以清零上下文并避开 ${capNoteZh}）。`,
    `- 当前动态阶段：**${preset.nameZh} (${preset.nameEn})** | 结构化检查点：\`${cpPath}\``,
    ...(goal ? ['', '### 🎯 本次分支聚焦目标', goal] : []),
    '',
    '### 1. 上一对话核心诉求',
    ...(recentUsers.length ? recentUsers.map((u, i) => `${i + 1}. ${u}`) : ['（暂未提取到用户诉求）']),
  ];
  if (vault.length || pinnedBlocks.length) {
    lines.push('', '### 2. 已锁定架构决策与不变量（Pin Memory）');
    for (const m of vault) lines.push(`- **[${m.kind}]** ${m.content}`);
    for (const b of pinnedBlocks) lines.push(`- **[Pinned]** ${b.title} — ${b.snippet}`);
  }
  if (modFiles.length) {
    lines.push('', '### 3. 活跃修改文件清单', ...modFiles.map((f) => `- \`${f}\``));
  }
  if (analysis?.lastAssistant) {
    lines.push('', '### 4. 最新阶段进展', analysis.lastAssistant);
  }
  if (archives.length) {
    lines.push('', '### 5. SQLite FTS5 可逆归档索引（需要原文时按 ref# 精准召回）');
    for (const a of archives) lines.push(`- \`${a.ref}\` [${a.tier}] ${a.title}`);
  }
  lines.push(
    '',
    '注意：以上结构化交接单已完整保留关键决策、修改文件与归档句柄。请用 2 句话确认已接手并等待下一步指令；**不要去读取原会话的 `transcript.jsonl`**（如需查某段历史日志原文，直接调用 `context_pilot_search_archive` 或 `context_pilot_restore_ref`）。'
  );
  return lines.join('\n');
}

const MODEL_EFFORT_SPECS = {
  'gemini-4-neon':     { efforts: ['medium', 'high', 'xhigh'], defaultEffort: 'high',     tier: 'pro' },
  'gemini-4-carbon':   { efforts: ['medium', 'high'],          defaultEffort: 'high',     tier: 'pro' },
  'gemini-4-argon':    { efforts: ['low', 'medium', 'high'],   defaultEffort: 'high',     tier: 'pro' },
  'gemini-4-hydrogen': { efforts: ['medium', 'high', 'xhigh'], defaultEffort: 'high',     tier: 'flash' },
  'claude-opus-5-5':   { efforts: ['medium', 'high'],          defaultEffort: 'medium',   tier: 'pro' },
  'claude-sonnet-5-5': { efforts: ['medium', 'high'],          defaultEffort: 'medium',   tier: 'pro' },
  'claude-opus-4-6':   { efforts: ['thinking'],                defaultEffort: 'thinking', tier: 'pro' },
  'claude-sonnet-4-6': { efforts: ['thinking'],                defaultEffort: 'thinking', tier: 'pro' },
  'gemini-3-1-pro':    { efforts: ['high'],                    defaultEffort: 'high',     tier: 'pro' },
  'gemini-3-8-flash':  { efforts: ['medium'],                  defaultEffort: '',         tier: 'flash' },
};

const VALID_EFFORTS = new Set(['auto', 'low', 'medium', 'high', 'xhigh']);

function normalizeEffort(rawEffort) {
  const e = String(rawEffort || 'auto').trim().toLowerCase();
  return VALID_EFFORTS.has(e) ? e : 'auto';
}

function normalizeModelBase(rawModel) {
  const s = String(rawModel || '').trim().toLowerCase();
  if (!s) return '';
  return s
    .replace(/\([^)]*\)/g, '')
    .trim()
    .replace(/[._\s]+/g, '-')
    .replace(/-(?:tiered|xhigh|high|medium|low|preview|thinking)+$/g, '');
}

export function resolveHandoffModel(rawModel) {
  const s = String(rawModel || '').toLowerCase();
  if (/flash[\s_-]*lite/.test(s)) return 'flash_lite';
  if (s.includes('flash') || s.includes('hydrogen')) return 'flash';
  return 'pro';
}

export const resolveHandoffTierFallback = resolveHandoffModel;

export function resolveHandoffTargetModel(rawModel, thinkingEffort = 'auto', currentModel = '') {
  const raw = String(rawModel || '').trim().toLowerCase();
  const effort = normalizeEffort(thinkingEffort);

  // Explicit tier aliases (backwards-compatible)
  if (raw === 'pro' || raw === 'flash' || raw === 'flash_lite') {
    return raw;
  }

  // Resolve target source (explicit model or current session model when 'same' / empty)
  const source = (!raw || raw === 'same') ? String(currentModel || '').trim().toLowerCase() : raw;
  if (!source) return 'pro';

  const base = normalizeModelBase(source);
  const spec = MODEL_EFFORT_SPECS[base];

  if (spec) {
    // If keeping current model with 'auto' effort and source already has a concrete model ID, preserve it
    if ((!raw || raw === 'same') && effort === 'auto' && /^[a-z0-9-]+$/.test(source)) {
      return source;
    }
    let chosen = effort === 'auto' ? spec.defaultEffort : effort;
    if (chosen && !spec.efforts.includes(chosen)) {
      if (spec.efforts.includes('thinking')) {
        chosen = 'thinking';
      } else if (chosen === 'xhigh' && spec.efforts.includes('high')) {
        chosen = 'high';
      } else if (chosen === 'low' && spec.efforts.includes('medium')) {
        chosen = 'medium';
      } else {
        chosen = spec.defaultEffort;
      }
    }
    return chosen ? `${base}-${chosen}` : base;
  }

  // Pass through any other dynamically discovered kebab-case model ID (supporting effort suffix)
  if (/^[a-z0-9]+(?:-[a-z0-9]+)+$/.test(base)) {
    if ((!raw || raw === 'same') && effort === 'auto' && /^[a-z0-9-]+$/.test(source)) {
      return source;
    }
    return effort !== 'auto' ? `${base}-${effort}` : source;
  }

  return resolveHandoffModel(source);
}

export function extractConversationId(res, depth = 0) {
  if (!res || depth > 4) return '';
  if (typeof res === 'string') {
    const s = res.trim();
    return /^[a-zA-Z0-9_-]{8,}$/.test(s) ? s : '';
  }
  if (typeof res !== 'object') return '';

  const direct =
    res.conversationId ||
    res.conversation_id ||
    res.cascadeId ||
    res.cascade_id ||
    res.conversation?.id ||
    res.conversation?.conversationId ||
    res.conversation?.conversation_id ||
    res.response?.conversationId ||
    res.response?.conversation_id ||
    res.response?.cascadeId ||
    res.response?.conversation?.id ||
    res.response?.startConversation?.conversationId ||
    res.response?.start_conversation?.conversation_id ||
    res.response?.startConversation?.cascadeId ||
    res.id;

  if (typeof direct === 'string' && direct.trim()) return direct.trim();

  for (const [k, v] of Object.entries(res)) {
    if (!v || typeof v !== 'object') continue;
    if (k === 'metadata' || k === 'annotations') continue;
    const found = extractConversationId(v, depth + 1);
    if (found) return found;
  }
  return '';
}
