import { spawn } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { platform } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SidecarApp, Response } from 'sidecar_sdk';

import {
  loadConfig,
  loadGlobalConfig,
  saveConfig,
  resetSessionConfig,
  resetSessionCap,
  hasSessionOverride,
  hasSessionCapOverride,
  getSessionOverrideKeys,
  inheritSessionConfig,
  PHASE_PRESETS,
  PRESET_MAX_TOKENS,
  parseTokenCeiling,
  formatTokenCap,
} from '../../core/config.mjs';
import {
  saveArchive,
  searchArchives,
  getArchiveByRef,
  setBlockOverride,
  addMemoryItem,
  listMemoryItems,
  deleteMemoryItem,
  getSessionState,
  updateSessionState,
  inheritSessionMemory,
  inheritRelayState,
  recordEvent,
  listEvents,
  recordCompactionHistory,
  listCompactionHistory,
} from '../../core/archive.mjs';
import {
  applyUpdate,
  checkForUpdates,
  dismissUpdateVersion,
  getInstalledVersion,
} from '../../core/updater.mjs';
import {
  queryConversationMeta,
  conversationExists,
  queryLatestConversationId,
  readTranscriptUsage,
  analyzeTranscript,
  reconcileNativeBreakdown,
  detectCacheAnomaly,
  detectCacheTtlRisk,
  formatModelName,
} from '../../core/telemetry.mjs';
import { estimateSessionPricing } from '../../core/pricing.mjs';
import { checkCeilingAgainstModel } from '../../core/model-limits.mjs';
import { discoverLocalModels } from '../../core/model-discovery.mjs';
import { getLocalUsageSummary, invalidateUsageSummaryCache } from '../../core/usage-summary.mjs';
import { isAutoHandoffEligible, runAutoHandoff } from '../../core/auto-handoff.mjs';
import {
  detectTaskPhase,
  computeDynamicScore,
  buildDryRunPlan,
  buildCheckpointMarkdown,
  writeCheckpointMarkdown,
  buildGuidedCompactCommand,
  buildHandoffBrief,
  resolveHandoffModel,
  resolveHandoffTargetModel,
  resolveHandoffTierFallback,
  extractConversationId,
} from '../../core/policy-engine.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const OS = platform();

// In-memory lock to avoid concurrent auto-handoffs from fast polling
const handoffInFlight = new Set();

function spawnClipboardCmd(cmd, args, text) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: ['pipe', 'ignore', 'pipe'] });
    let errText = '';
    let settled = false;
    const finish = (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (err) reject(err);
      else resolve();
    };
    const timer = setTimeout(() => {
      try { child.kill(); } catch {}
      finish(new Error(`${cmd} timed out`));
    }, 5000);
    child.stderr.on('data', (chunk) => { errText += chunk.toString('utf-8'); });
    child.stdin.on('error', () => {});
    child.on('error', finish);
    child.on('close', (code) => {
      if (code === 0) finish(null);
      else finish(new Error(errText.trim() || `${cmd} exited with ${code}`));
    });
    child.stdin.end(String(text || ''), 'utf-8');
  });
}

async function writeClipboardNative(text) {
  if (OS === 'win32') {
    // Use PowerShell Set-Clipboard with UTF-8 stdin so Chinese/Emoji never turn into OEM/GBK mojibake
    return spawnClipboardCmd('powershell.exe', [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      "$ProgressPreference='SilentlyContinue'; [Console]::InputEncoding=[System.Text.Encoding]::UTF8; Set-Clipboard -Value ([Console]::In.ReadToEnd())",
    ], text);
  }
  if (OS === 'darwin') {
    return spawnClipboardCmd('/usr/bin/pbcopy', [], text);
  }
  // Linux: try Wayland (wl-copy) -> X11 (xclip) -> X11 (xsel)
  const candidates = [
    ['wl-copy', []],
    ['xclip', ['-selection', 'clipboard']],
    ['xsel', ['--clipboard', '--input']],
  ];
  let lastErr = null;
  for (const [cmd, args] of candidates) {
    try {
      await spawnClipboardCmd(cmd, args, text);
      return;
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr || new Error('No clipboard utility found (wl-copy / xclip / xsel)');
}

async function performHandoffViaSidecar(app, cid, { title, projectId, analysis, activePhase, lang, maxTokens = 200000, isAuto = false, focusGoal = '', model = '', thinkingEffort = 'auto', currentModel = '', autoRelay = false, relayDepth = 0, maxRelayDepth = 5 }) {
  let pid = projectId || undefined;
  if (!pid && cid) {
    try {
      const remote = await app.getConversationMetadata(cid);
      const metaEvent = remote?.response?.conversationMetadata || remote?.response?.conversation_metadata;
      pid = metaEvent?.metadata?.projectId || metaEvent?.metadata?.project_id || undefined;
    } catch {
      // ignore metadata fallback error
    }
  }
  const brief = buildHandoffBrief(cid, title, analysis, activePhase, lang, maxTokens, {
    focusGoal,
    autoRelay,
    relayDepth,
    maxRelayDepth,
  });
  let handoffModel = resolveHandoffTargetModel(model, thinkingEffort, currentModel);
  let res;
  try {
    res = await app.startConversation(brief, { model: handoffModel, projectId: pid });
  } catch (firstErr) {
    const fallbackTier = resolveHandoffTierFallback(handoffModel);
    if (fallbackTier !== handoffModel) {
      recordEvent(cid, 'L3', `目标模型 ${handoffModel} 启动受限，已自动回退为 ${fallbackTier} 档位`);
      handoffModel = fallbackTier;
      res = await app.startConversation(brief, { model: handoffModel, projectId: pid });
    } else {
      throw firstErr;
    }
  }
  const newCid = extractConversationId(res);

  // Inherit parent session's isolated config, pinned memory & relay task state onto the newly created handoff conversation
  let migratedMem = 0;
  let relayMeta = { relayDepth: 0, copiedTaskState: false };
  if (newCid) {
    inheritSessionConfig(cid, newCid);
    migratedMem = inheritSessionMemory(cid, newCid);
    relayMeta = inheritRelayState(cid, newCid);
  }

  // ALWAYS persist handoff_done=1 once startConversation has been called, even if SDK omitted newCid
  updateSessionState(cid, {
    handoff_done: 1,
    ...(newCid ? { handoff_new_cid: newCid } : {}),
    handoff_at: Date.now(),
    l3_wrap_up_at: 0,
  });
  const memNote = migratedMem > 0 ? `（继承 ${migratedMem} 条锁定记忆）` : '';
  const relayNote = autoRelay && !focusGoal ? ` · 自动接力第 ${relayMeta.relayDepth} 棒` : '';
  recordEvent(
    cid,
    'L3',
    newCid
      ? `${isAuto ? '侧边栏全自动静默触发 L3 无损交接' : '手动触发 L3 无损交接'} → 新会话 ${newCid.slice(0, 8)}${memNote}${relayNote}`
      : `${isAuto ? '侧边栏全自动静默触发 L3 无损交接' : '手动触发 L3 无损交接'} → 已创建纯净新会话`
  );
  return { newConversationId: newCid, projectId: pid || '', migratedMem, relayDepth: relayMeta.relayDepth };
}

const app = new SidecarApp();
const abCreateInFlight = new Set();
let updateInFlight = false;
const staticCache = new Map();

function readStaticCached(relPath) {
  const full = join(__dirname, relPath);
  try {
    const mtime = statSync(full).mtimeMs;
    const hit = staticCache.get(full);
    if (hit && hit.mtime === mtime) return hit.content;
    const content = readFileSync(full, 'utf-8');
    staticCache.set(full, { mtime, content });
    return content;
  } catch {
    return readFileSync(full, 'utf-8');
  }
}

app.page('/', () => new Response(readStaticCached('index.html'), {
  contentType: 'text/html; charset=utf-8',
  headers: { 'Cache-Control': 'no-store' },
}));

app.api('/styles.css', () => new Response(readStaticCached('styles.css'), {
  contentType: 'text/css; charset=utf-8',
  headers: { 'Cache-Control': 'no-store' },
}), 'GET');

app.api('/ui-helpers.js', () => new Response(readStaticCached('ui-helpers.js'), {
  contentType: 'application/javascript; charset=utf-8',
  headers: { 'Cache-Control': 'no-store' },
}), 'GET');

app.api('/app.js', () => new Response(readStaticCached('app.js'), {
  contentType: 'application/javascript; charset=utf-8',
  headers: { 'Cache-Control': 'no-store' },
}), 'GET');

app.api('/api/state', async (data) => {
  try {
  let cid = String(data?.conversationId || '').trim();
  if (!cid) cid = queryLatestConversationId();
  const globalCfg = loadGlobalConfig();
  const cfg = loadConfig(cid, globalCfg);

  if (!cid) {
    return {
      ok: true,
      empty: true,
      version: getInstalledVersion(),
      config: cfg,
      globalMaxTokens: globalCfg.maxTokens,
      hasSessionOverride: false,
      hasSessionCapOverride: false,
      sessionOverrideKeys: [],
      presetMaxTokens: PRESET_MAX_TOKENS,
      modelLimit: checkCeilingAgainstModel(cfg.maxTokens),
      phasePresets: PHASE_PRESETS,
    };
  }

  const meta = queryConversationMeta(cid);
  const transcript = readTranscriptUsage(cid);
  const usage = transcript.usage;
  const totalTokens = usage?.totalTokens || 0;
  const maxTokens = cfg.maxTokens || 200000;
  const percent = Math.round((totalTokens / maxTokens) * 1000) / 10;
  const running = Boolean(meta?.not_fully_idle) || transcript.idleSec < 4;
  const stepCount = Number(meta?.step_count || usage?.stepIndex || 0);
  const sessionState = getSessionState(cid);

  // Lightweight revision signature so idle polling can skip heavy serialization when unchanged
  const revision = [
    cid,
    totalTokens,
    stepCount,
    running ? 1 : 0,
    maxTokens,
    cfg.phase,
    cfg.lang,
    cfg.darkTheme,
    cfg.currency,
    cfg.l1Pct,
    cfg.l2Pct,
    cfg.l3Pct,
    cfg.l3Mode,
    cfg.safeBoundaryHandoff ? 1 : 0,
    cfg.autoRelay ? 1 : 0,
    cfg.maxRelayDepth,
    cfg.autoSilent ? 1 : 0,
    cfg.l0Enabled ? 1 : 0,
    cfg.readShield ? 1 : 0,
    sessionState.updated_at || 0,
    sessionState.total_saved_tokens || 0,
    sessionState.handoff_done || 0,
    sessionState.l3_wrap_up_at || 0,
    sessionState.relay_depth || 0,
    Math.floor((transcript.idleSec || 0) / 30),
  ].join(':');
  if (data?.ifRevision && String(data.ifRevision) === revision) {
    return { ok: true, unchanged: true, revision };
  }

  let level = 'green';
  if (percent >= 92) level = 'red';
  else if (percent >= cfg.l3Pct) level = 'orange';
  else if (percent >= cfg.l1Pct) level = 'yellow';

  const title =
    (meta?.title || '').trim() ||
    (meta?.preview || '').trim().slice(0, 36) ||
    `Session #${cid.slice(0, 8)}`;

  const analysis = analyzeTranscript(cid, { totalTokensHint: totalTokens });
  const activePhase = cfg.autoDetectPhase ? detectTaskPhase(analysis) : cfg.phase;

  // Read-only: auto-handoff is executed by POST /api/auto-handoff (never as a side effect of polling)
  const handoffNewCid = sessionState.handoff_new_cid || '';
  const autoHandoffPending = isAutoHandoffEligible({
    cfg, totalTokens, percent, sessionState, running, stepCount,
    compactedPending: Boolean(usage?.compactedPending),
  }) && !handoffInFlight.has(cid);

  const reconciled = reconcileNativeBreakdown(analysis, usage);
  const scoredBlocks = reconciled.blocks.map((b) => ({
    id: b.id,
    stepIndex: b.stepIndex,
    age: b.age,
    category: b.category,
    title: b.title,
    snippet: b.snippet,
    tokens: b.tokens,
    origTokens: b.origTokens,
    status: b.status,
    pinned: b.pinned,
    immutable: b.immutable,
    ref: b.ref,
    score: computeDynamicScore(b, activePhase),
  }));

  const dryRun = buildDryRunPlan(reconciled.blocks, cfg, percent, activePhase);
  const guidedCompact = buildGuidedCompactCommand(cid, analysis, cfg, activePhase);

  const turnHistory = Array.isArray(usage?.turnHistory) ? usage.turnHistory : [];
  const pricing = estimateSessionPricing(turnHistory, {
    modelFallback: usage?.model || '',
    currency: cfg.currency || 'CNY',
    cnyRate: cfg.cnyRate,
  });
  const cacheAnomaly = detectCacheAnomaly(turnHistory);
  const cacheTtlRisk = detectCacheTtlRisk({
    totalTokens,
    idleSec: transcript.idleSec,
    running,
  });
  const modelLimit = checkCeilingAgainstModel(maxTokens, {
    modelName: usage?.model || '',
    reportedMaxTokens: usage?.reportedMaxTokens ?? null,
  });

  const effectiveCategories = reconciled.categories;
  const topHogs = reconciled.topHogs;

  return {
    ok: true,
    empty: false,
    revision,
    version: getInstalledVersion(),
    conversationId: cid,
    title,
    model: formatModelName(usage?.model),
    rawModel: usage?.model || '',
    availableModels: discoverLocalModels({ currentModel: usage?.model || '' }),
    running,
    idleSec: transcript.idleSec,
    totalTokens,
    inputTokens: usage?.inputTokens || 0,
    cacheReadTokens: usage?.cacheReadTokens || 0,
    outputTokens: usage?.outputTokens || 0,
    thinkingTokens: usage?.thinkingTokens || 0,
    cacheRatio: usage?.cacheRatio ?? 100,
    burnRatePerTurn: usage?.burnRatePerTurn || 0,
    ttftMs: usage?.ttftMs ?? null,
    tps: usage?.tps ?? null,
    compactionCount: usage?.compactionCount || 0,
    compactedPending: Boolean(usage?.compactedPending),
    telemetrySource: usage?.telemetrySource || 'transcript',
    turnHistory: turnHistory.slice(-20).map((t) => ({
      stepIndex: t.stepIndex,
      totalTokens: t.totalTokens,
      cacheReadTokens: t.cacheReadTokens,
      cacheRatio: t.cacheRatio,
    })),
    pricing,
    cacheAnomaly,
    cacheTtlRisk,
    modelLimit,
    stepCount,
    maxTokens,
    globalMaxTokens: globalCfg.maxTokens,
    presetMaxTokens: PRESET_MAX_TOKENS,
    warnPercent: cfg.l3Pct || cfg.warnPercent || 90,
    percent,
    level,
    activePhase,
    config: cfg,
    hasSessionOverride: hasSessionOverride(cid, globalCfg),
    hasSessionCapOverride: hasSessionCapOverride(cid, globalCfg),
    sessionOverrideKeys: getSessionOverrideKeys(cid, globalCfg),
    phasePresets: PHASE_PRESETS,
    categories: effectiveCategories,
    topHogs,
    totalSavedTokens: sessionState.total_saved_tokens || 0,
    archivedTokens: sessionState.archived_tokens || 0,
    handoffDone: Boolean(sessionState.handoff_done),
    handoffNewCid: handoffNewCid || sessionState.handoff_new_cid || '',
    handoffTargetExists: Boolean((handoffNewCid || sessionState.handoff_new_cid) && conversationExists(handoffNewCid || sessionState.handoff_new_cid)),
    handoffAt: sessionState.handoff_at || 0,
    relayDepth: sessionState.relay_depth || 0,
    wrapUpPending: Boolean(sessionState.l3_wrap_up_at && !sessionState.handoff_done),
    autoHandoffPending,
    blocks: scoredBlocks,
    dryRun: {
      targetTier: dryRun.targetTier,
      totalSaved: dryRun.totalSaved,
      items: dryRun.items.map(({ block, ...rest }) => rest),
    },
    guidedCompact,
    memoryVault: listMemoryItems(cid, 30),
    archives: searchArchives('', { conversationId: cid, limit: 25 }),
    events: listEvents(cid, 25),
    history: listCompactionHistory(cid, 15),
  };
  } catch (err) {
    return { ok: false, error: err?.message || 'Failed to read state' };
  }
}, 'GET');

app.api('/api/auto-handoff', async (data) => {
  try {
    const cid = String(data?.conversationId || '').trim() || queryLatestConversationId();
    if (!cid) return { ok: true, triggered: false };
    const cfg = loadConfig(cid);
    const meta = queryConversationMeta(cid);
    const transcript = readTranscriptUsage(cid);
    const totalTokens = transcript.usage?.totalTokens || 0;
    const maxTokens = cfg.maxTokens || 200000;
    const percent = Math.round((totalTokens / maxTokens) * 1000) / 10;
    const running = Boolean(meta?.not_fully_idle) || transcript.idleSec < 4;
    const stepCount = Number(meta?.step_count || transcript.usage?.stepIndex || 0);
    const eligibility = {
      cfg, totalTokens, percent, sessionState: getSessionState(cid), running, stepCount,
      compactedPending: Boolean(transcript.usage?.compactedPending),
    };
    if (!isAutoHandoffEligible(eligibility)) return { ok: true, triggered: false };

    const analysis = analyzeTranscript(cid, { totalTokensHint: totalTokens });
    const activePhase = cfg.autoDetectPhase ? detectTaskPhase(analysis) : cfg.phase;
    const title = (meta?.title || '').trim() || (meta?.preview || '').trim().slice(0, 36) || `Session #${cid.slice(0, 8)}`;
    const res = await runAutoHandoff({
      cid, eligibility, totalTokens, percent, inFlight: handoffInFlight,
      perform: () => performHandoffViaSidecar(app, cid, {
        title,
        projectId: meta?.project_id || '',
        analysis,
        activePhase,
        lang: cfg.lang,
        maxTokens,
        isAuto: true,
        model: 'same',
        thinkingEffort: 'auto',
        currentModel: transcript.usage?.model || '',
        autoRelay: cfg.autoRelay,
        relayDepth: eligibility.sessionState.relay_depth || 0,
        maxRelayDepth: cfg.maxRelayDepth || 5,
      }),
    });
    return { ok: true, ...res };
  } catch (err) {
    return { ok: false, error: err?.message || 'Auto-handoff failed' };
  }
}, 'POST');

app.api('/api/config', async (data) => {
  try {
    const raw = { ...(data || {}) };
    const cid = String(raw.conversationId || '').trim() || queryLatestConversationId();
    const scope = raw.scope === 'global' || raw.scope === 'session' ? raw.scope : '';
    delete raw.conversationId;
    delete raw.scope;

    if (raw.maxTokens !== undefined) {
      const parsed = parseTokenCeiling(raw.maxTokens);
      if (parsed === null) {
        return { ok: false, error: '无效的上下文上限（支持如 200k、500k、1M、320000）' };
      }
      raw.maxTokens = parsed;
    }
    const saved = saveConfig(raw, { conversationId: cid, scope });
    // If user switches to L3 auto-handoff while a stale handoff_done lock has no existing target chat, clear the lock
    if (cid && saved.l3Mode === 'handoff') {
      const st = getSessionState(cid);
      if (st.handoff_done && (!st.handoff_new_cid || !conversationExists(st.handoff_new_cid))) {
        updateSessionState(cid, { handoff_done: 0, handoff_new_cid: '' });
      }
    }
    const appliedScope = scope || (cid && saved.scopeToSession ? 'session' : 'global');
    return {
      ok: true,
      config: saved,
      globalMaxTokens: loadGlobalConfig().maxTokens,
      scope: appliedScope,
      hasSessionOverride: hasSessionOverride(cid),
      hasSessionCapOverride: hasSessionCapOverride(cid),
    };
  } catch (err) {
    return { ok: false, error: err?.message || '保存策略失败' };
  }
}, 'POST');

app.api('/api/config/reset-cap', async (data) => {
  try {
    const cid = String(data?.conversationId || '').trim() || queryLatestConversationId();
    if (!cid) return { ok: false, error: 'No active conversation' };
    const config = resetSessionCap(cid);
    const globalMax = loadGlobalConfig().maxTokens;
    recordEvent(cid, 'CONFIG', `当前会话上下文上限已恢复为全局默认 (${formatTokenCap(globalMax)})`);
    return {
      ok: true,
      config,
      globalMaxTokens: globalMax,
      hasSessionOverride: hasSessionOverride(cid),
      hasSessionCapOverride: false,
    };
  } catch (err) {
    return { ok: false, error: err?.message || '恢复全局上限失败' };
  }
}, 'POST');

app.api('/api/config/reset-session', async (data) => {
  try {
    const cid = String(data?.conversationId || '').trim() || queryLatestConversationId();
    if (!cid) return { ok: false, error: 'No active conversation' };
    const config = resetSessionConfig(cid);
    const globalMax = loadGlobalConfig().maxTokens;
    recordEvent(cid, 'CONFIG', `已全部恢复为全局默认上下文配置 (上限 ${formatTokenCap(globalMax)})`);
    return {
      ok: true,
      config,
      globalMaxTokens: globalMax,
      hasSessionOverride: false,
      hasSessionCapOverride: false,
    };
  } catch (err) {
    return { ok: false, error: err?.message || '重置会话配置失败' };
  }
}, 'POST');

app.api('/api/block-action', async (data) => {
  try {
    const cid = String(data?.conversationId || '').trim() || queryLatestConversationId();
    const blockId = String(data?.blockId || '').trim().slice(0, 128);
    const action = String(data?.action || '').trim();
    if (!cid || !blockId) return { ok: false, error: 'Missing conversationId or blockId' };

    const { usage } = readTranscriptUsage(cid);
    const analysis = analyzeTranscript(cid, { totalTokensHint: usage?.totalTokens || 0 });
    const blk = analysis.blocks.find((b) => b.id === blockId);

    if (action === 'pin') {
      setBlockOverride(cid, blockId, { pinned: true, masked: false });
      recordEvent(cid, 'PIN', `手术台已锁定块: ${blk?.title || blockId}`);
    } else if (action === 'unpin') {
      setBlockOverride(cid, blockId, { pinned: false });
      recordEvent(cid, 'PIN', `手术台已解锁块: ${blk?.title || blockId}`);
    } else if (action === 'mask') {
      let ref = blk?.ref || '';
      if (blk) {
        const res = saveArchive({
          conversationId: cid,
          tier: 'L1',
          category: blk.category,
          title: blk.title,
          summary: blk.snippet,
          rawContent: blk.rawContent || blk.snippet,
          keptText: `[Masked] ${blk.title}`,
        });
        ref = res.ref;
      }
      setBlockOverride(cid, blockId, { masked: true, pinned: false, ref });
      recordEvent(cid, 'SURGEON', `手动遮蔽并归档: ${blk?.title || blockId} → ${ref}`);
    } else if (action === 'restore') {
      setBlockOverride(cid, blockId, { masked: false });
      recordEvent(cid, 'RESTORE', `手术台无损恢复块: ${blk?.title || blockId}`);
    } else {
      return { ok: false, error: `Unknown action: ${action}` };
    }
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err?.message || '块操作失败' };
  }
}, 'POST');

app.api('/api/block-batch', async (data) => {
  try {
    const cid = String(data?.conversationId || '').trim() || queryLatestConversationId();
    const action = String(data?.action || '').trim();
    const blockIds = Array.isArray(data?.blockIds)
      ? data.blockIds.map((x) => String(x || '').trim().slice(0, 128)).filter(Boolean).slice(0, 80)
      : [];
    if (!cid || !blockIds.length) return { ok: false, error: 'Missing conversationId or blockIds' };
    if (action !== 'mask' && action !== 'restore') return { ok: false, error: `Unsupported batch action: ${action}` };

    const { usage } = readTranscriptUsage(cid);
    const analysis = analyzeTranscript(cid, { totalTokensHint: usage?.totalTokens || 0 });
    const byId = new Map(analysis.blocks.map((b) => [b.id, b]));
    let affected = 0;

    for (const blockId of blockIds) {
      const blk = byId.get(blockId);
      if (blk?.immutable) continue;
      if (action === 'mask') {
        let ref = blk?.ref || '';
        if (blk && !ref) {
          const res = saveArchive({
            conversationId: cid,
            tier: 'L1',
            category: blk.category,
            title: blk.title,
            summary: blk.snippet,
            rawContent: blk.rawContent || blk.snippet,
            keptText: `[Masked] ${blk.title}`,
          });
          ref = res.ref;
        }
        setBlockOverride(cid, blockId, { masked: true, pinned: false, ref });
        affected++;
      } else if (action === 'restore') {
        setBlockOverride(cid, blockId, { masked: false });
        affected++;
      }
    }
    recordEvent(cid, 'SURGEON', `批量${action === 'mask' ? '归档遮蔽' : '无损恢复'} ${affected} 个上下文块`);
    return { ok: true, affected };
  } catch (err) {
    return { ok: false, error: err?.message || 'Batch block action failed' };
  }
}, 'POST');

app.api('/api/compact', async (data) => {
  try {
    const cid = String(data?.conversationId || '').trim() || queryLatestConversationId();
    if (!cid) return { ok: false, error: 'No active conversation' };

    const cfg = loadConfig(cid);
    const tier = String(data?.tier || 'L1');
    if (tier !== 'L1' && tier !== 'L2') return { ok: false, error: 'Invalid compaction tier' };
    const { usage } = readTranscriptUsage(cid);
    const total = usage?.totalTokens || 0;
    const pct = (total / (cfg.maxTokens || 200000)) * 100;
    const analysis = analyzeTranscript(cid, { totalTokensHint: total });
    const reconciled = reconcileNativeBreakdown(analysis, usage);
    const activePhase = cfg.autoDetectPhase ? detectTaskPhase(analysis) : cfg.phase;
    const meta = queryConversationMeta(cid);
    const title = (meta?.title || '').trim() || `Session #${cid.slice(0, 8)}`;

    const plan = buildDryRunPlan(reconciled.blocks, cfg, pct, activePhase);
    const targets = plan.items.filter((x) =>
      tier === 'L1' ? x.action === 'MASK' : (x.action === 'MASK' || x.action === 'FOLD')
    );

    let savedEst = 0;
    for (const item of targets) {
      const res = saveArchive({
        conversationId: cid,
        tier,
        category: item.category,
        title: item.title,
        summary: item.block.snippet,
        rawContent: item.block.rawContent || item.block.snippet,
        keptText: `[${tier}] ${item.title}`,
      });
      setBlockOverride(cid, item.id, { masked: true, ref: res.ref });
      savedEst += item.saved;
    }

    const cp = writeCheckpointMarkdown(cid, title, analysis, activePhase);
    recordCompactionHistory({
      conversationId: cid,
      tier: `${tier} Manual`,
      beforeTokens: total,
      afterTokens: Math.max(0, total - savedEst),
      savedTokens: savedEst,
      detail: `手动执行 ${tier} 压缩：归档 ${targets.length} 个低权块并刷新 CHECKPOINT.md`,
    });
    recordEvent(cid, tier, `手动执行 ${tier} 压缩：处理 ${targets.length} 个块，释放约 ${(savedEst / 1000).toFixed(1)}K`);

    return { ok: true, affected: targets.length, savedTokens: savedEst, checkpointPath: cp.path };
  } catch (err) {
    return { ok: false, error: err?.message || '执行压缩失败' };
  }
}, 'POST');

app.api('/api/handoff', async (data) => {
  const cid = String(data?.conversationId || '').trim() || queryLatestConversationId();
  if (!cid) return { ok: false, error: 'No active conversation' };
  if (handoffInFlight.has(cid)) {
    return { ok: false, error: '交接正在进行中，请勿重复点击' };
  }
  handoffInFlight.add(cid);
  try {
    const cfg = loadConfig(cid);
    const lang = data?.lang === 'en' || data?.lang === 'zh' ? data.lang : cfg.lang;
    const meta = queryConversationMeta(cid);
    const { usage } = readTranscriptUsage(cid);
    const total = usage?.totalTokens || 0;
    const analysis = analyzeTranscript(cid, { totalTokensHint: total });
    const activePhase = cfg.autoDetectPhase ? detectTaskPhase(analysis) : cfg.phase;
    const title = (meta?.title || data?.title || '').trim() || `Session #${cid.slice(0, 8)}`;

    const focusGoal = String(data?.focusGoal || '').trim().slice(0, 500);
    const rawTargetModel = String(data?.targetModel || 'same').trim().toLowerCase().slice(0, 64);
    const rawEffort = String(data?.thinkingEffort || 'auto').trim().toLowerCase().slice(0, 16);
    const targetModel = /^[a-z0-9_.-]+$/.test(rawTargetModel) ? rawTargetModel : 'same';
    const thinkingEffort = ['auto', 'low', 'medium', 'high', 'xhigh'].includes(rawEffort) ? rawEffort : 'auto';
    const resolvedModelLabel = resolveHandoffTargetModel(targetModel, thinkingEffort, usage?.model || '');
    const out = await performHandoffViaSidecar(app, cid, {
      title,
      projectId: String(data?.projectId || meta?.project_id || ''),
      analysis,
      activePhase,
      lang,
      maxTokens: cfg.maxTokens || 200000,
      isAuto: false,
      focusGoal,
      model: targetModel,
      thinkingEffort,
      currentModel: usage?.model || '',
      autoRelay: !focusGoal && Boolean(cfg.autoRelay),
      relayDepth: getSessionState(cid).relay_depth || 0,
      maxRelayDepth: cfg.maxRelayDepth || 5,
    });
    const effortNote = thinkingEffort !== 'auto' ? ` · 思考强度 ${thinkingEffort}` : '';
    recordCompactionHistory({
      conversationId: cid,
      tier: 'L3 Manual Handoff',
      beforeTokens: total,
      afterTokens: Math.round(total * 0.05),
      savedTokens: Math.round(total * 0.95),
      detail: `手动无损交接 → ${resolvedModelLabel}${effortNote}`,
      newConversationId: out.newConversationId || '',
    });
    return { ok: true, resolvedModel: resolvedModelLabel, thinkingEffort, ...out };
  } catch (err) {
    return { ok: false, error: err?.message || '创建交接新对话失败' };
  } finally {
    handoffInFlight.delete(cid);
  }
}, 'POST');

app.api('/api/copy-compact', async (data) => {
  try {
    const rawText = String(data?.text || '/compact').trim() || '/compact';
    const text = rawText.length > 1048576 ? rawText.slice(0, 1048576) : rawText;
    await writeClipboardNative(text);
    return { ok: true, text };
  } catch (err) {
    return { ok: false, error: err?.message || 'Clipboard write failed' };
  }
}, 'POST');

app.api('/api/archive/search', async (data) => {
  try {
    const cid = String(data?.conversationId || '').trim() || queryLatestConversationId();
    const limit = Math.max(1, Math.min(200, Math.floor(Number(data?.limit) || 30)));
    const rows = searchArchives(String(data?.q || '').slice(0, 300), {
      conversationId: cid,
      limit,
    });
    return { ok: true, items: rows };
  } catch (err) {
    return { ok: false, error: err?.message || 'Archive search failed' };
  }
}, 'GET');

app.api('/api/archive/ref', async (data) => {
  try {
    const cid = String(data?.conversationId || '').trim() || queryLatestConversationId();
    const startLine = Math.max(1, Math.floor(Number(data?.startLine) || 1));
    const reqEnd = Math.floor(Number(data?.endLine) || (startLine + 399));
    const endLine = Math.min(Math.max(startLine, reqEnd), startLine + 399);
    const rec = getArchiveByRef(String(data?.ref || ''), {
      startLine,
      endLine,
      conversationId: cid,
    });
    if (!rec) return { ok: false, error: 'Archive entry not found' };
    return { ok: true, item: rec };
  } catch (err) {
    return { ok: false, error: err?.message || 'Failed to read archive entry' };
  }
}, 'GET');

app.api('/api/memory/add', async (data) => {
  try {
    const cid = String(data?.conversationId || '').trim() || queryLatestConversationId() || 'global';
    const kind = String(data?.kind || '决策').trim().slice(0, 64) || '决策';
    const tag = String(data?.tag || '架构').trim().slice(0, 64) || '架构';
    const content = String(data?.content || '').trim().slice(0, 4000);
    const res = addMemoryItem(cid, { kind, tag, content });
    if (!res) return { ok: false, error: 'Memory content cannot be empty' };
    recordEvent(cid, 'MEMORY', `新增结构化记忆 [${kind}]: ${content.slice(0, 50)}`);
    return { ok: true, id: res.id };
  } catch (err) {
    return { ok: false, error: err?.message || 'Failed to add memory' };
  }
}, 'POST');

app.api('/api/memory/delete', async (data) => {
  try {
    const id = Number(data?.id);
    if (!Number.isInteger(id) || id <= 0) return { ok: false, error: 'Invalid memory id' };
    deleteMemoryItem(id, String(data?.conversationId || '').trim());
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err?.message || 'Failed to delete memory' };
  }
}, 'POST');

app.api('/api/checkpoint', async (data) => {
  try {
    const cid = String(data?.conversationId || '').trim() || queryLatestConversationId();
    if (!cid) return { ok: false, error: 'No active conversation' };
    const cfg = loadConfig(cid);
    const meta = queryConversationMeta(cid);
    const { usage } = readTranscriptUsage(cid);
    const analysis = analyzeTranscript(cid, { totalTokensHint: usage?.totalTokens || 0 });
    const activePhase = cfg.autoDetectPhase ? detectTaskPhase(analysis) : cfg.phase;
    const title = (meta?.title || '').trim() || `Session #${cid.slice(0, 8)}`;
    const cp = buildCheckpointMarkdown(cid, title, analysis, activePhase);
    return { ok: true, path: cp.path, markdown: cp.markdown };
  } catch (err) {
    return { ok: false, error: err?.message || 'Failed to generate CHECKPOINT.md' };
  }
}, 'GET');

app.api('/api/usage-summary', async (data) => {
  try {
    const cid = String(data?.conversationId || '').trim() || queryLatestConversationId();
    const cfg = loadConfig(cid);
    const currency = data?.currency === 'USD' || data?.currency === 'CNY' ? data.currency : (cfg.currency || 'CNY');
    const warnThreshold = Math.round((cfg.maxTokens || 200000) * (cfg.l3Pct || 90) / 100);
    if (String(data?.refresh || '') === '1') invalidateUsageSummaryCache();
    return { ok: true, summary: getLocalUsageSummary({ currency, warnThreshold }) };
  } catch (err) {
    return { ok: false, error: err?.message || 'Failed to load local usage summary' };
  }
}, 'GET');

app.api('/api/ab-create', async (data) => {
  const lockKey = String(data?.conversationId || 'global').trim() || 'global';
  if (abCreateInFlight.has(lockKey)) {
    return { ok: false, error: 'A/B benchmark creation is already in progress' };
  }
  abCreateInFlight.add(lockKey);
  try {
    const cid = String(data?.conversationId || '').trim() || queryLatestConversationId();
    const mode = data?.mode === 'handoff' ? 'handoff' : 'clean';
    const taskPrompt = String(data?.taskPrompt || '').trim().slice(0, 4000);
    const cfg = loadConfig(cid);
    const lang = cfg.lang === 'en' ? 'en' : 'zh';
    const { usage } = cid ? readTranscriptUsage(cid) : { usage: null };
    const handoffModel = resolveHandoffTargetModel('same', 'auto', usage?.model || '');
    const fallbackTier = resolveHandoffTierFallback(usage?.model || '');

    let pid = undefined;
    if (cid) {
      try {
        const remote = await app.getConversationMetadata(cid);
        const metaEvent = remote?.response?.conversationMetadata || remote?.response?.conversation_metadata;
        pid = metaEvent?.metadata?.projectId || metaEvent?.metadata?.project_id || undefined;
      } catch {}
    }

    let basePrompt = '';
    let shieldPrompt = '';
    if (mode === 'handoff' && cid) {
      const meta = queryConversationMeta(cid);
      const title = (meta?.title || '').trim() || `Session #${cid.slice(0, 8)}`;
      const analysis = analyzeTranscript(cid, { totalTokensHint: usage?.totalTokens || 0 });
      const activePhase = cfg.autoDetectPhase ? detectTaskPhase(analysis) : cfg.phase;
      const sharedBrief = buildHandoffBrief(cid, title, analysis, activePhase, lang, cfg.maxTokens || 200000, { focusGoal: taskPrompt });
      basePrompt = (lang === 'en'
        ? `[ContextPilot A/B Baseline · Shield OFF]\n\n${sharedBrief}`
        : `[ContextPilot A/B 对照组 · 纯观测无护盾]\n\n${sharedBrief}`);
      shieldPrompt = (lang === 'en'
        ? `[ContextPilot A/B Experimental · Shield ON]\n\n${sharedBrief}`
        : `[ContextPilot A/B 实验组 · 护盾全开]\n\n${sharedBrief}`);
    } else {
      basePrompt = taskPrompt
        ? (lang === 'en' ? `[A/B Baseline · Shield OFF] ${taskPrompt}` : `[A/B 对照组 · 无护盾] ${taskPrompt}`)
        : (lang === 'en'
          ? '[ContextPilot A/B Baseline · Shield OFF] This is a clean pure-observation baseline session (all ContextPilot shields bypassed). Reply "Baseline ready" and wait for my benchmark prompt.'
          : '[ContextPilot A/B 对照组 · 纯观测无护盾] 这是一个用于对照实验的干净会话（ContextPilot 护盾已完全旁路，仅做统计观测）。请回复「对照组已就绪」并等待测试任务。');
      shieldPrompt = taskPrompt
        ? (lang === 'en' ? `[A/B Experimental · Shield ON] ${taskPrompt}` : `[A/B 实验组 · 护盾全开] ${taskPrompt}`)
        : (lang === 'en'
          ? '[ContextPilot A/B Experimental · Shield ON] This is a clean experimental session with ContextPilot L0-L3 shields enabled. Reply "Experimental ready" and wait for my benchmark prompt.'
          : '[ContextPilot A/B 实验组 · 护盾全开] 这是一个用于对照实验的干净会话（ContextPilot L0–L3 护盾全开）。请回复「实验组已就绪」并等待测试任务。');
    }

    const startWithFallback = async (prompt) => {
      try {
        return await app.startConversation(prompt, { model: handoffModel, projectId: pid });
      } catch (err) {
        if (handoffModel !== fallbackTier) {
          return await app.startConversation(prompt, { model: fallbackTier, projectId: pid });
        }
        throw err;
      }
    };

    const baseRes = await startWithFallback(basePrompt);
    const baselineCid = extractConversationId(baseRes);
    let shieldedCid = '';
    if (baselineCid) {
      const shieldRes = await startWithFallback(shieldPrompt);
      shieldedCid = extractConversationId(shieldRes);
    }

    if (!baselineCid || !shieldedCid) {
      return {
        ok: false,
        partialBaselineCid: baselineCid || '',
        error: lang === 'en'
          ? `Failed to create both A/B conversations${baselineCid ? ` (baseline ${baselineCid.slice(0, 8)} was created)` : ''}`
          : `创建 A/B 双对照会话失败${baselineCid ? `（对照组 ${baselineCid.slice(0, 8)} 已创建）` : ''}`,
      };
    }

    saveConfig({
      benchmarkRole: 'baseline',
      l0Enabled: false,
      readShield: false,
      l0DedupReads: false,
      l1Enabled: false,
      l2Enabled: false,
      l3Enabled: false,
      autoSilent: false,
    }, { conversationId: baselineCid, scope: 'session' });

    saveConfig({
      benchmarkRole: 'shielded',
      l0Enabled: true,
      readShield: true,
      l0DedupReads: true,
      l1Enabled: true,
      l2Enabled: true,
      l3Enabled: true,
      autoSilent: true,
    }, { conversationId: shieldedCid, scope: 'session' });

    if (mode === 'handoff' && cid) {
      inheritSessionMemory(cid, shieldedCid);
      inheritSessionMemory(cid, baselineCid);
    }

    invalidateUsageSummaryCache();
    if (cid) {
      recordEvent(cid, 'AB', `已创建 A/B 对照实验（${mode === 'handoff' ? '同起点无损交接' : '双干净会话'}）：对照组 ${baselineCid.slice(0, 8)} vs 实验组 ${shieldedCid.slice(0, 8)}`);
    }
    return { ok: true, baselineCid, shieldedCid, mode };
  } catch (err) {
    return { ok: false, error: err?.message || 'Failed to create A/B benchmark pair' };
  } finally {
    abCreateInFlight.delete(lockKey);
  }
}, 'POST');

app.api('/api/update-check', async (data) => {
  try {
    const globalCfg = loadGlobalConfig();
    const force = String(data?.force || '') === '1';
    return await checkForUpdates({ force, enabled: force || globalCfg.checkUpdates !== false });
  } catch (err) {
    return { ok: false, error: err?.message || 'Update check failed' };
  }
}, 'GET');

app.api('/api/update-dismiss', async (data) => {
  try {
    const version = String(data?.version || '').trim().slice(0, 32);
    if (!version) return { ok: false, error: 'Missing version' };
    return dismissUpdateVersion(version);
  } catch (err) {
    return { ok: false, error: err?.message || 'Failed to dismiss update' };
  }
}, 'POST');

app.api('/api/update-apply', async (data) => {
  if (updateInFlight) {
    return { ok: false, error: 'Update is already in progress' };
  }
  updateInFlight = true;
  try {
    return await applyUpdate({
      assetUrl: String(data?.assetUrl || '').trim(),
      sha256Url: String(data?.sha256Url || '').trim(),
      latestVersion: String(data?.latestVersion || '').trim(),
    });
  } catch (err) {
    return { ok: false, error: err?.message || 'Failed to apply update' };
  } finally {
    updateInFlight = false;
  }
}, 'POST');

app.api('/api/export-report', async (data) => {
  try {
    const cid = String(data?.conversationId || '').trim() || queryLatestConversationId();
    if (!cid) return { ok: false, error: 'No active conversation' };
    const cfg = loadConfig(cid);
    const meta = queryConversationMeta(cid);
    const transcript = readTranscriptUsage(cid);
    const usage = transcript.usage;
    const total = usage?.totalTokens || 0;
    const maxTokens = cfg.maxTokens || 200000;
    const pct = Math.round((total / maxTokens) * 1000) / 10;
    const analysis = analyzeTranscript(cid, { totalTokensHint: total });
    const reconciled = reconcileNativeBreakdown(analysis, usage);
    const turnHistory = Array.isArray(usage?.turnHistory) ? usage.turnHistory : [];
    const pricing = estimateSessionPricing(turnHistory, {
      modelFallback: usage?.model || '',
      currency: cfg.currency || 'CNY',
      cnyRate: cfg.cnyRate,
    });
    const cacheAnomaly = detectCacheAnomaly(turnHistory);
    const state = getSessionState(cid);
    const title = (meta?.title || '').trim() || `Session #${cid.slice(0, 8)}`;

    const md = [
      `# ContextPilot Diagnostic Report (v${getInstalledVersion()})`,
      '',
      `- **Generated**: ${new Date().toISOString()}`,
      `- **Session**: \`${cid.slice(0, 12)}…\` (${title})`,
      `- **Model**: ${formatModelName(usage?.model) || 'Unknown'}`,
      `- **Context Watermark**: ${total.toLocaleString()} / ${maxTokens.toLocaleString()} (${pct}%)`,
      `- **KV-Cache Hit Rate**: ${usage?.cacheRatio ?? 0}% | **Compactions**: ${usage?.compactionCount ?? 0}`,
      `- **Estimated Cost**: ${pricing.totalCostText} (Cache Saved: ${pricing.cacheSavingsText}, >200K Turns: ${pricing.over200kTurns})`,
      `- **L0/ReadShield Saved**: ${(state.total_saved_tokens || 0).toLocaleString()} tok | **L1/L2 Archived**: ${(state.archived_tokens || 0).toLocaleString()} tok`,
      `- **Cache Anomaly**: ${cacheAnomaly?.detected ? cacheAnomaly.reason : 'None'}`,
      '',
      '## Category Breakdown',
      ...Object.entries(reconciled.categories || {}).map(([k, v]) => `- **${k}**: ${Number(v || 0).toLocaleString()} tok`),
      '',
      '## Top 5 Token Hogs',
      ...(reconciled.topHogs?.length
        ? reconciled.topHogs.map((h, i) => `${i + 1}. [${h.category}] ${h.title} — ${Number(h.tokens || 0).toLocaleString()} tok`)
        : ['- (none)']),
      '',
      '## Recent Shield Events',
      ...listEvents(cid, 12).map((e) => `- [${e.tier}] ${e.message}`),
    ].join('\n');

    return { ok: true, filename: `context-pilot-report-${cid.slice(0, 8)}.md`, markdown: md };
  } catch (err) {
    return { ok: false, error: err?.message || 'Failed to export diagnostic report' };
  }
}, 'GET');

app.run();
