import { execFileSync } from 'node:child_process';
import { atomicWriteFile } from './atomic-fs.mjs';
import { PHASE_PRESETS, formatTokenCap } from './config.mjs';
import { getTaskState, listMemoryItems, searchArchives } from './archive.mjs';
import { lookupModelSpec, normalizeModelBaseId } from './model-registry.mjs';
import { getCheckpointPath } from './paths.mjs';

export function collectWorkspaceGitSnapshot(cwd = '') {
  const targetDir = String(cwd || process.cwd() || '').trim();
  if (!targetDir) return null;
  const runGit = (args) => {
    try {
      return execFileSync('git', args, {
        cwd: targetDir,
        encoding: 'utf-8',
        timeout: 1200,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'ignore'],
      }).trim();
    } catch {
      return null;
    }
  };
  const branch = runGit(['rev-parse', '--abbrev-ref', 'HEAD']);
  if (!branch) return null;
  const statusRaw = runGit(['status', '--short']) || '';
  const diffRaw = runGit(['diff', '--stat']) || '';
  const statusLines = statusRaw ? statusRaw.split(/\r?\n/).filter(Boolean).slice(0, 25) : [];
  const diffLines = diffRaw ? diffRaw.split(/\r?\n/).filter(Boolean).slice(0, 20) : [];
  return {
    branch,
    clean: statusLines.length === 0 && diffLines.length === 0,
    statusLines,
    diffStat: diffLines.join('\n'),
  };
}

export function detectTaskPhase(analysis) {
  const counts = analysis?.toolCounts || {};
  const reads = (counts.read_file || 0) + (counts.view_file || 0) + (counts.search_web || 0) + (counts.grep_search || 0);
  const writes = (counts.write_file || 0) + (counts.edit_file || 0) + (counts.replace_file_content || 0) + (counts.multi_replace_file_content || 0);
  const cmds = counts.run_command || 0;
  const errors = analysis?.errorHits || 0;

  const recentText = (analysis?.recentUsers || []).join(' ').toLowerCase();
  if (/(\breview\b|\baudit\b|\bdiff\b|\bpr\b|code review|评审|审查)/.test(recentText)) return 'review';
  if (errors >= 2 || /(\bfix\b|\bbug\b|\berror\b|\bfail\b|\bcrash\b|\bdebug\b|报错|修复|排查)/.test(recentText)) return 'debugging';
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

export function buildCheckpointMarkdown(cid, title, analysis, activePhase, { cwd = '', skipGit = false } = {}) {
  const preset = PHASE_PRESETS[activePhase] || PHASE_PRESETS.coding;
  const pinnedBlocks = (analysis?.blocks || []).filter((b) => b.pinned);
  const vault = listMemoryItems(cid, 15);
  const archives = searchArchives('', { conversationId: cid, limit: 12 });
  const taskState = getTaskState(cid);
  const gitSnap = skipGit ? null : collectWorkspaceGitSnapshot(cwd);

  const lines = [
    `# ContextPilot Checkpoint · ${title || cid}`,
    `- Conversation ID: \`${cid}\``,
    `- Phase: **${preset.nameZh} (${preset.nameEn})**`,
    `- Updated: ${new Date().toISOString()}`,
    '',
    '## 1. Core Decisions & Memory Vault (Pin 不变量)',
    ...(vault.length ? vault.map((m) => `- **[${m.kind}/${m.tag}]** ${m.content}`) : ['- (暂无手动记录，自动保留以下关键上下文)']),
    ...(pinnedBlocks.length ? pinnedBlocks.map((b) => `- **[Pinned Block]** ${b.title}: ${b.snippet}`) : []),
  ];

  if (taskState && (taskState.goal || taskState.completed?.length || taskState.remaining?.length || taskState.currentBlocker || taskState.verification)) {
    lines.push('', '## 2. Structured Task Continuity State (任务进度与剩余待办)');
    if (taskState.goal) lines.push(`- **Goal**: ${taskState.goal}`);
    if (taskState.completed?.length) {
      lines.push('- **Completed**:');
      for (const item of taskState.completed) lines.push(`  - [x] ${item}`);
    }
    if (taskState.remaining?.length) {
      lines.push('- **Remaining TODOs (Ordered)**:');
      taskState.remaining.forEach((item, i) => lines.push(`  ${i + 1}. [ ] ${item}`));
    }
    if (taskState.currentBlocker) lines.push(`- **Blocker**: ${taskState.currentBlocker}`);
    if (taskState.verification) lines.push(`- **Verification**: ${taskState.verification}`);
  }

  lines.push(
    '',
    '## 3. Recent User Goals (最近诉求)',
    ...(analysis?.recentUsers?.length
      ? analysis.recentUsers.slice(-3).map((u, i) => `${i + 1}. ${u}`)
      : ['(未提取到近期用户诉求)']),
    '',
    '## 4. Active & Modified Files (活跃代码文件)',
    ...(analysis?.modifiedFiles?.length
      ? analysis.modifiedFiles.map((f) => `- \`${f}\``)
      : ['- (暂无文件写入记录)']),
  );

  if (gitSnap && !gitSnap.clean) {
    lines.push('', `## 5. Workspace Git Ground Truth (Branch: \`${gitSnap.branch}\`)`);
    if (gitSnap.statusLines.length) {
      lines.push('```text', ...gitSnap.statusLines, '```');
    }
    if (gitSnap.diffStat) {
      lines.push('```text', gitSnap.diffStat, '```');
    }
  }

  lines.push(
    '',
    '## 6. Latest Assistant Progress (最新进展)',
    analysis?.lastAssistant || '(暂无助手阶段总结)',
    '',
    '## 7. SQLite FTS5 Reversible Archive Handles (可按需召回)',
    ...(archives.length
      ? archives.map((a) => `- \`${a.ref}\` [${a.tier}] ${a.title} (原 ${a.orig_tokens} → ${a.kept_tokens} tok)`)
      : ['- (当前无归档句柄)']),
  );

  return { path: getCheckpointPath(cid), markdown: lines.join('\n') + '\n' };
}

export function writeCheckpointMarkdown(cid, title, analysis, activePhase, opts = {}) {
  const cp = buildCheckpointMarkdown(cid, title, analysis, activePhase, opts);
  atomicWriteFile(cp.path, cp.markdown, 'utf-8');
  return cp;
}

export function buildHandoffBrief(
  cid,
  title,
  analysis,
  activePhase,
  lang = 'zh',
  maxTokens = 200000,
  { focusGoal = '', autoRelay = false, relayDepth = 0, maxRelayDepth = 5, cwd = '', skipGit = false } = {}
) {
  const { path: cpPath } = writeCheckpointMarkdown(cid, title, analysis, activePhase, { cwd, skipGit });
  const preset = PHASE_PRESETS[activePhase] || PHASE_PRESETS.coding;
  const capLabel = formatTokenCap(maxTokens);
  const goal = String(focusGoal || '').trim();
  const vault = listMemoryItems(cid, 10);
  const pinnedBlocks = (analysis?.blocks || []).filter((b) => b.pinned);
  const archives = searchArchives('', { conversationId: cid, limit: 8 });
  const recentUsers = (analysis?.recentUsers || []).slice(-3);
  const modFiles = (analysis?.modifiedFiles || []).slice(-10);
  const taskState = getTaskState(cid);
  const gitSnap = skipGit ? null : collectWorkspaceGitSnapshot(cwd);
  const safeMaxRelay = Math.max(1, Math.min(10, Number(maxRelayDepth) || 5));
  const curDepth = Math.max(0, Number(relayDepth) || 0);
  const canAutoRelay = Boolean(autoRelay && !goal && curDepth < safeMaxRelay);
  const hitRelayCap = Boolean(autoRelay && !goal && curDepth >= safeMaxRelay);

  if (lang === 'en') {
    const capNote = maxTokens <= 200000 ? `${capLabel} pricing/compaction cliff` : `${capLabel} context ceiling`;
    const relayTag = canAutoRelay
      ? ` · **Auto-Relay Hop ${curDepth + 1}/${safeMaxRelay}**`
      : (hitRelayCap ? ` · **Auto-Relay Cap Reached (${curDepth}/${safeMaxRelay})**` : '');
    const lines = [
      goal
        ? `Branching from previous session ("${title}", ID: ${cid}) via **ContextPilot** with a clean 0-token context.`
        : `Seamlessly continue from previous session ("${title}", ID: ${cid}), auto-handed off by **ContextPilot** to reset context to 0 tokens before the ${capNote}.`,
      `- Active Phase: **${preset.nameEn}**${relayTag} | Checkpoint file: \`${cpPath}\``,
      ...(goal ? ['', '### 🎯 Branch Focus Goal', goal] : []),
      '',
      '### 1. Recent User Requests',
      ...(recentUsers.length ? recentUsers.map((u, i) => `${i + 1}. ${u}`) : ['(None extracted)']),
    ];
    if (taskState && (taskState.goal || taskState.completed?.length || taskState.remaining?.length || taskState.currentBlocker || taskState.verification)) {
      lines.push('', '### 2. Structured Task State (Continuity Envelope)');
      if (taskState.goal) lines.push(`- **Goal**: ${taskState.goal}`);
      if (taskState.completed?.length) lines.push(`- **Completed**: ${taskState.completed.join('; ')}`);
      if (taskState.remaining?.length) {
        lines.push('- **Remaining TODOs (execute in order)**:');
        taskState.remaining.forEach((item, i) => lines.push(`  ${i + 1}. ${item}`));
      }
      if (taskState.currentBlocker) lines.push(`- **Blocker**: ${taskState.currentBlocker}`);
      if (taskState.verification) lines.push(`- **Verification**: ${taskState.verification}`);
    }
    if (vault.length || pinnedBlocks.length) {
      lines.push('', '### 3. Pinned Decisions & Invariants');
      for (const m of vault) lines.push(`- **[${m.kind}]** ${m.content}`);
      for (const b of pinnedBlocks) lines.push(`- **[Pinned]** ${b.title} — ${b.snippet}`);
    }
    if (modFiles.length) {
      lines.push('', '### 4. Modified Files', ...modFiles.map((f) => `- \`${f}\``));
    }
    if (gitSnap && !gitSnap.clean) {
      lines.push('', `### 5. Workspace Git Snapshot (Branch: \`${gitSnap.branch}\`)`);
      if (gitSnap.statusLines.length) lines.push('```text', ...gitSnap.statusLines, '```');
      if (gitSnap.diffStat) lines.push('```text', gitSnap.diffStat, '```');
    }
    if (analysis?.lastAssistant) {
      lines.push('', '### 6. Latest Progress', analysis.lastAssistant);
    }
    if (archives.length) {
      lines.push('', '### 7. Archived Logs/Outputs (Recall via `context_pilot_restore_ref`)');
      for (const a of archives) lines.push(`- \`${a.ref}\`: ${a.title}`);
    }
    if (canAutoRelay) {
      lines.push(
        '',
        `Auto-Relay Instruction (Hop ${curDepth + 1}/${safeMaxRelay}): **Do NOT pause to wait for user confirmation.** Confirm takeover in 1 concise sentence, then **immediately resume execution from item #1 of Remaining TODOs** (or the unfinished task above) until verified complete. **Do NOT read the old \`transcript.jsonl\`** (use \`context_pilot_search_archive\` / \`context_pilot_restore_ref\` only if a specific archived detail is needed).`
      );
    } else if (hitRelayCap) {
      lines.push(
        '',
        `Instruction: Auto-Relay reached its safety limit (${curDepth}/${safeMaxRelay} hops). Confirm takeover in 2 concise sentences, summarize remaining work, and wait for user approval before continuing. **Do NOT read the old \`transcript.jsonl\`**.`
      );
    } else {
      lines.push(
        '',
        'Instruction: This structured brief contains everything required to continue. Confirm takeover in 2 concise sentences and continue or wait for my next instruction. **Do NOT read the old `transcript.jsonl`** (use `context_pilot_search_archive` / `context_pilot_restore_ref` only if a specific archived detail is needed).'
      );
    }
    return lines.join('\n');
  }

  const capNoteZh = maxTokens <= 200000 ? `${capLabel} 费率翻倍红线` : `${capLabel} 上下文上限红线`;
  const relayTagZh = canAutoRelay
    ? ` · **长任务自动接力 第 ${curDepth + 1}/${safeMaxRelay} 棒**`
    : (hitRelayCap ? ` · **已达自动接力上限 (${curDepth}/${safeMaxRelay})，暂停等人工确认**` : '');
  const lines = [
    goal
      ? `请基于原会话「${title}」（ID: ${cid}）以 **0-Token 纯净上下文**开展新的分支任务（由 **ContextPilot** 生成结构化交接）。`
      : `请无缝续接上一个对话（原会话「${title}」，ID: ${cid}，已由 **ContextPilot** 触发无损交接以清零上下文并避开 ${capNoteZh}）。`,
    `- 当前动态阶段：**${preset.nameZh} (${preset.nameEn})**${relayTagZh} | 结构化检查点：\`${cpPath}\``,
    ...(goal ? ['', '### 🎯 本次分支聚焦目标', goal] : []),
    '',
    '### 1. 上一对话核心诉求',
    ...(recentUsers.length ? recentUsers.map((u, i) => `${i + 1}. ${u}`) : ['（暂未提取到用户诉求）']),
  ];
  if (taskState && (taskState.goal || taskState.completed?.length || taskState.remaining?.length || taskState.currentBlocker || taskState.verification)) {
    lines.push('', '### 2. 结构化任务进度与剩余待办（Continuity Envelope）');
    if (taskState.goal) lines.push(`- **总目标**：${taskState.goal}`);
    if (taskState.completed?.length) lines.push(`- **已完成**：${taskState.completed.join('；')}`);
    if (taskState.remaining?.length) {
      lines.push('- **剩余待办（按顺序执行）**：');
      taskState.remaining.forEach((item, i) => lines.push(`  ${i + 1}. ${item}`));
    }
    if (taskState.currentBlocker) lines.push(`- **当前卡点**：${taskState.currentBlocker}`);
    if (taskState.verification) lines.push(`- **验收命令/状态**：${taskState.verification}`);
  }
  if (vault.length || pinnedBlocks.length) {
    lines.push('', '### 3. 已锁定架构决策与不变量（Pin Memory）');
    for (const m of vault) lines.push(`- **[${m.kind}]** ${m.content}`);
    for (const b of pinnedBlocks) lines.push(`- **[Pinned]** ${b.title} — ${b.snippet}`);
  }
  if (modFiles.length) {
    lines.push('', '### 4. 活跃修改文件清单', ...modFiles.map((f) => `- \`${f}\``));
  }
  if (gitSnap && !gitSnap.clean) {
    lines.push('', `### 5. 工作区 Git 真实物理变更（分支：\`${gitSnap.branch}\`）`);
    if (gitSnap.statusLines.length) lines.push('```text', ...gitSnap.statusLines, '```');
    if (gitSnap.diffStat) lines.push('```text', gitSnap.diffStat, '```');
  }
  if (analysis?.lastAssistant) {
    lines.push('', '### 6. 最新阶段进展', analysis.lastAssistant);
  }
  if (archives.length) {
    lines.push('', '### 7. SQLite FTS5 可逆归档索引（需要原文时按 ref# 精准召回）');
    for (const a of archives) lines.push(`- \`${a.ref}\` [${a.tier}] ${a.title}`);
  }
  if (canAutoRelay) {
    lines.push(
      '',
      `自动接力指令（第 ${curDepth + 1}/${safeMaxRelay} 棒）：请**不要停下来等待用户确认**。先用 1 句话确认已接手，然后**立即从「剩余待办」第 1 项（或上述未完成任务）开始连续执行**，直到全部完成并通过验收。**不要去读取原会话的 \`transcript.jsonl\`**（如需查某段历史日志原文，直接调用 \`context_pilot_search_archive\` 或 \`context_pilot_restore_ref\`）。`
    );
  } else if (hitRelayCap) {
    lines.push(
      '',
      `注意：已达到长任务自动接力安全上限（${curDepth}/${safeMaxRelay} 棒），为防止无限循环已暂停自动续跑。请用 2 句话汇报当前进度与剩余待办，并等待用户确认后再继续；**不要去读取原会话的 \`transcript.jsonl\`**。`
    );
  } else {
    lines.push(
      '',
      '注意：以上结构化交接单已完整保留关键决策、修改文件与归档句柄。请用 2 句话确认已接手并等待下一步指令；**不要去读取原会话的 `transcript.jsonl`**（如需查某段历史日志原文，直接调用 `context_pilot_search_archive` 或 `context_pilot_restore_ref`）。'
    );
  }
  return lines.join('\n');
}

const VALID_EFFORTS = new Set(['auto', 'low', 'medium', 'high', 'xhigh']);

function normalizeEffort(rawEffort) {
  const e = String(rawEffort || 'auto').trim().toLowerCase();
  return VALID_EFFORTS.has(e) ? e : 'auto';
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

  const base = normalizeModelBaseId(source);
  const found = lookupModelSpec(source);
  const spec = found?.spec || null;
  const canonicalBase = found?.baseId || base;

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
    return chosen ? `${canonicalBase}-${chosen}` : canonicalBase;
  }

  // Pass through any other dynamically discovered kebab-case model ID (supporting effort suffix)
  if (/^[a-z0-9]+(?:-[a-z0-9]+)+$/.test(base)) {
    if ((!raw || raw === 'same') && effort === 'auto' && /^[a-z0-9-]+$/.test(source)) {
      return source;
    }
    return effort !== 'auto' ? `${base}-${effort}` : base;
  }

  return resolveHandoffModel(source);
}

const VALID_CID_RE = /^[a-zA-Z0-9_-]{8,}$/;

export function extractConversationId(res, depth = 0) {
  if (!res || depth > 4) return '';
  if (typeof res === 'string') {
    const s = res.trim();
    return VALID_CID_RE.test(s) ? s : '';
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

  if (typeof direct === 'string' && VALID_CID_RE.test(direct.trim())) return direct.trim();

  for (const [k, v] of Object.entries(res)) {
    if (!v || typeof v !== 'object') continue;
    if (k === 'metadata' || k === 'annotations') continue;
    const found = extractConversationId(v, depth + 1);
    if (found) return found;
  }
  return '';
}
