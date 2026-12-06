import { closeSync, existsSync, openSync, readdirSync, readSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { estimateTokens, getBlockOverrides } from './archive.mjs';
import { readNativeConversationDb } from './native-db.mjs';
import { getBrainDir, getSummaryDbPath, getTranscriptPath, getConversationDbPath } from './paths.mjs';

const usageCache = new Map();
const blocksCache = new Map();

export function readTailBytes(filePath, fileSize, maxBytes) {
  const readLen = Math.min(fileSize, maxBytes);
  if (readLen <= 0) return '';
  const startOffset = Math.max(0, fileSize - readLen);
  const buf = Buffer.allocUnsafe(readLen);
  let fd = null;
  try {
    fd = openSync(filePath, 'r');
    const bytesRead = readSync(fd, buf, 0, readLen, startOffset);
    if (bytesRead <= 0) return '';
    let text = buf.subarray(0, bytesRead).toString('utf-8');
    // When slicing mid-file, drop the first potentially truncated UTF-8/JSONL line fragment
    if (startOffset > 0) {
      const nl = text.indexOf('\n');
      if (nl !== -1) text = text.slice(nl + 1);
    }
    return text;
  } catch {
    return '';
  } finally {
    if (fd !== null) {
      try { closeSync(fd); } catch {}
    }
  }
}

export function cleanUserRequest(raw) {
  const s = String(raw || '');
  const m = s.match(/<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/i);
  const body = m ? m[1] : s.replace(/<ADDITIONAL_METADATA>[\s\S]*$/i, '').replace(/<[^>]+>/g, ' ');
  return body.replace(/\s+/g, ' ').trim();
}

export function formatModelName(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  const cleaned = s
    .replace(/-tiered-(xhigh|high|medium|low)$/i, '')
    .replace(/-(xhigh|high|medium|low|preview)$/i, '');
  return cleaned
    .split(/[-_]+/)
    .filter(Boolean)
    .map((p) => (p.length <= 2 && /^\d/.test(p) ? p : p[0].toUpperCase() + p.slice(1)))
    .join(' ');
}

export function smartTruncate(text, maxLen) {
  const s = String(text || '').trim();
  if (s.length <= maxLen) return s;
  const cut = s.slice(0, maxLen);
  const lastBreak = Math.max(cut.lastIndexOf('\n'), cut.lastIndexOf('。'), cut.lastIndexOf('. '), cut.lastIndexOf('；'));
  if (lastBreak > Math.floor(maxLen * 0.6)) {
    return cut.slice(0, lastBreak + 1).trim() + '\n…';
  }
  return cut.trim() + '…';
}

// Native node:sqlite read-only query of Antigravity conversation_summaries.db (zero external CLI dependency!)
const summaryMetaCache = new Map();
let latestCidCache = { stamp: '', value: '' };

function getSummaryDbStamp() {
  const dbPath = getSummaryDbPath();
  return [dbPath, `${dbPath}-wal`]
    .map((p) => { try { const s = statSync(p); return `${s.mtimeMs}:${s.size}`; } catch { return ''; } })
    .join('|');
}

export function queryConversationMeta(cid) {
  const dbPath = getSummaryDbPath();
  if (!cid || !existsSync(dbPath)) return null;
  const safeId = String(cid).replace(/[^a-zA-Z0-9_-]/g, '');
  if (!safeId) return null;
  const stamp = getSummaryDbStamp();
  const cached = summaryMetaCache.get(safeId);
  if (cached && cached.stamp === stamp) return cached.value;

  let db = null;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
    try { db.exec('PRAGMA busy_timeout = 1000;'); } catch {}
    const row = db.prepare(`
      SELECT conversation_id, title, preview, project_id, step_count, not_fully_idle, last_modified_time
      FROM conversation_summaries
      WHERE conversation_id = ?
      LIMIT 1
    `).get(safeId);
    const val = row || null;
    summaryMetaCache.set(safeId, { stamp, value: val });
    if (summaryMetaCache.size > 128) summaryMetaCache.delete(summaryMetaCache.keys().next().value);
    return val;
  } catch {
    return null;
  } finally {
    if (db) {
      try { db.close(); } catch {}
    }
  }
}

export function conversationExists(cid) {
  const safeId = String(cid || '').replace(/[^a-zA-Z0-9_-]/g, '');
  if (!safeId) return false;
  if (queryConversationMeta(safeId)) return true;
  const dbPath = getConversationDbPath(safeId);
  if (dbPath && existsSync(dbPath)) return true;
  const tp = getTranscriptPath(safeId);
  if (tp && existsSync(tp)) return true;
  return false;
}

export function queryLatestConversationId() {
  // Primary: conversation_summaries.db via node:sqlite
  const dbPath = getSummaryDbPath();
  if (existsSync(dbPath)) {
    const stamp = getSummaryDbStamp();
    if (latestCidCache.stamp === stamp && latestCidCache.value) return latestCidCache.value;
    let db = null;
    try {
      db = new DatabaseSync(dbPath, { readOnly: true });
      try { db.exec('PRAGMA busy_timeout = 1000;'); } catch {}
      const row = db.prepare(`
        SELECT conversation_id
        FROM conversation_summaries
        WHERE (parent_conversation_id = '' OR parent_conversation_id IS NULL) AND nesting_depth = 0
        ORDER BY last_modified_time DESC
        LIMIT 1
      `).get();
      if (row?.conversation_id) {
        const val = String(row.conversation_id);
        latestCidCache = { stamp, value: val };
        return val;
      }
    } catch {
      // Fallback below
    } finally {
      if (db) {
        try { db.close(); } catch {}
      }
    }
  }

  // Fallback: scan BRAIN_DIR for most recently modified transcript.jsonl
  try {
    const brainDir = getBrainDir();
    if (!existsSync(brainDir)) return '';
    let bestCid = '';
    let bestMtime = 0;
    for (const entry of readdirSync(brainDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const tp = join(brainDir, entry.name, '.system_generated', 'logs', 'transcript.jsonl');
      if (!existsSync(tp)) continue;
      try {
        const st = statSync(tp);
        if (st.mtimeMs > bestMtime) {
          bestMtime = st.mtimeMs;
          bestCid = entry.name;
        }
      } catch {}
    }
    return bestCid;
  } catch {
    return '';
  }
}

export function queryConversationMetaBatch(cids = []) {
  const map = new Map();
  const list = [...new Set((Array.isArray(cids) ? cids : []).filter(Boolean))];
  if (!list.length) return map;
  const dbPath = getSummaryDbPath();
  if (!existsSync(dbPath)) return map;
  let db = null;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
    try { db.exec('PRAGMA busy_timeout = 1000;'); } catch {}
    const placeholders = list.map(() => '?').join(',');
    const rows = db.prepare(`
      SELECT conversation_id, title, step_count, last_modified_time, not_fully_idle
      FROM conversation_summaries
      WHERE conversation_id IN (${placeholders})
    `).all(...list);
    for (const r of rows) {
      if (r?.conversation_id) {
        map.set(String(r.conversation_id), {
          title: r.title || '',
          stepCount: Number(r.step_count || 0),
          lastModifiedMs: Number(r.last_modified_time || 0),
          running: Number(r.not_fully_idle || 0) === 1,
        });
      }
    }
  } catch {}
  finally {
    if (db) {
      try { db.close(); } catch {}
    }
  }
  return map;
}

export function queryRecentActiveConversations(limit = 5, activeWithinMs = 15 * 60 * 1000) {
  const safeLimit = Math.max(1, Math.min(20, Number(limit) || 5));
  const dbPath = getSummaryDbPath();
  if (existsSync(dbPath)) {
    let db = null;
    try {
      db = new DatabaseSync(dbPath, { readOnly: true });
      try { db.exec('PRAGMA busy_timeout = 1000;'); } catch {}
      const rows = db.prepare(`
        SELECT conversation_id, title, last_modified_time, not_fully_idle
        FROM conversation_summaries
        WHERE (parent_conversation_id = '' OR parent_conversation_id IS NULL) AND nesting_depth = 0
        ORDER BY last_modified_time DESC
        LIMIT ?
      `).all(safeLimit);
      const now = Date.now();
      return rows
        .map((r) => {
          const ts = Number(r.last_modified_time || 0);
          const tsMs = ts > 1e12 ? ts : ts * 1000;
          return {
            conversationId: String(r.conversation_id || ''),
            title: String(r.title || '').trim() || `Session #${String(r.conversation_id || '').slice(0, 8)}`,
            running: Boolean(r.not_fully_idle),
            lastModifiedMs: tsMs,
          };
        })
        .filter((r) => r.conversationId && (r.running || !activeWithinMs || now - r.lastModifiedMs <= activeWithinMs));
    } catch {
      // Fallback below
    } finally {
      if (db) {
        try { db.close(); } catch {}
      }
    }
  }
  return [];
}

export function detectCacheAnomaly(turnHistory = [], {
  maxGapMs = 5 * 60 * 1000,
  dropThresholdPct = 25,
  minPrevHitPct = 50,
  minPrevTokens = 15000,
  stopLossMinTokens = 80000,
} = {}) {
  if (!Array.isArray(turnHistory) || turnHistory.length < 2) {
    return { detected: false, count: 0, latest: null, reason: null, stopLossRecommended: false, currentTokens: 0 };
  }
  const hits = [];
  for (let i = 1; i < turnHistory.length; i++) {
    const prev = turnHistory[i - 1];
    const cur = turnHistory[i];
    if (!prev || !cur) continue;
    // Skip cold start / small context
    if ((prev.totalTokens || 0) < minPrevTokens) continue;
    // Skip post-compaction drop (totalTokens shrank sharply)
    if (cur.totalTokens < prev.totalTokens * 0.72) continue;
    const modelSwitched = Boolean(prev.model && cur.model && String(prev.model) !== String(cur.model));
    // Skip long idle gaps where provider KV-Cache TTL naturally expired (unless model switched mid-session)
    let gapMs = null;
    if (Number.isFinite(prev.timestampMs) && Number.isFinite(cur.timestampMs) && cur.timestampMs >= prev.timestampMs) {
      gapMs = cur.timestampMs - prev.timestampMs;
      if (!modelSwitched && gapMs > maxGapMs) continue;
    }
    const prevHit = Number(prev.cacheRatio || 0);
    const curHit = Number(cur.cacheRatio || 0);
    const dropPct = Math.round((prevHit - curHit) * 10) / 10;
    if (prevHit >= minPrevHitPct && dropPct >= dropThresholdPct) {
      hits.push({
        stepIndex: cur.stepIndex,
        prevRatio: prevHit,
        curRatio: curHit,
        dropPct,
        gapSec: gapMs != null ? Math.round(gapMs / 1000) : null,
        reason: modelSwitched ? 'model_switch' : 'cache_drop',
        prevModel: prev.model || '',
        curModel: cur.model || '',
      });
    }
  }
  const latest = hits.at(-1) || null;
  const lastTurn = turnHistory.at(-1);
  const lastStep = lastTurn?.stepIndex;
  const currentTokens = Number(lastTurn?.totalTokens || 0);
  // Highlight as active anomaly if it happened on the latest turn or second-to-latest turn
  const latestIdx = latest ? turnHistory.findLastIndex((t) => t.stepIndex === latest.stepIndex) : -1;
  const active = Boolean(latest && (latest.stepIndex === lastStep || (latestIdx >= 0 && turnHistory.length - 1 - latestIdx <= 1)));
  return {
    detected: active,
    count: hits.length,
    latest,
    reason: active ? (latest?.reason || 'cache_drop') : null,
    stopLossRecommended: active && currentTokens >= stopLossMinTokens,
    currentTokens,
  };
}

export function detectCacheTtlRisk({
  totalTokens = 0,
  idleSec = 0,
  running = false,
  warnTokens = 100000,
  ttlWarnSec = 300,
  highRiskSec = 600,
} = {}) {
  const tokens = Number(totalTokens || 0);
  const idle = Number(idleSec);
  if (running || tokens < warnTokens || !Number.isFinite(idle) || idle < ttlWarnSec) {
    return { atRisk: false, idleMin: 0, severity: 'none', totalTokens: tokens };
  }
  const idleMin = Math.max(1, Math.floor(idle / 60));
  const severity = (idle >= highRiskSec || tokens >= 160000) ? 'high' : 'warn';
  return { atRisk: true, idleMin, severity, totalTokens: tokens };
}

export function parseTailUsageText(text) {
  if (!text) return null;
  const lines = text.split('\n');
  let latest = null;
  let firstTokens = 0;
  let plannerTurns = 0;
  const historyRev = [];

  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i];
    if (!line || !line.includes('"input_tokens"')) continue;
    try {
      const obj = JSON.parse(line);
      if (obj.input_tokens !== undefined) {
        const inp = Number(obj.input_tokens || 0);
        const cr = Number(obj.cache_read_tokens || 0);
        const out = Number(obj.output_tokens || 0);
        const total = inp + cr;
        if (total > 0) {
          plannerTurns++;
          firstTokens = total;
          const ratio = Math.round((cr / total) * 1000) / 10;
          if (historyRev.length < 24) {
            historyRev.push({
              stepIndex: Number(obj.step_index || 0),
              model: String(obj.model || ''),
              inputTokens: inp,
              cacheReadTokens: cr,
              outputTokens: out,
              totalTokens: total,
              cacheRatio: ratio,
              timestampMs: obj.timestamp ? Date.parse(obj.timestamp) || null : null,
              ttftMs: null,
              tps: null,
            });
          }
          if (!latest) {
            latest = {
              inputTokens: inp,
              cacheReadTokens: cr,
              outputTokens: out,
              totalTokens: total,
              cacheRatio: ratio,
              stepIndex: Number(obj.step_index || 0),
              model: String(obj.model || ''),
            };
          }
        }
      }
    } catch {
      // ignore partial lines
    }
  }

  if (latest) {
    latest.plannerTurns = plannerTurns;
    latest.burnRatePerTurn = plannerTurns > 1
      ? Math.max(800, Math.round((latest.totalTokens - firstTokens) / Math.max(1, plannerTurns - 1)))
      : Math.max(1500, Math.round(latest.totalTokens / Math.max(1, plannerTurns)));
    latest.turnHistory = historyRev.reverse();
  }
  return latest;
}

function enrichWithNativeDb(cid, usage) {
  const native = cid ? readNativeConversationDb(cid) : null;
  if (!native || !native.latestTurn) return usage;
  const base = usage ? { ...usage } : {
    inputTokens: native.latestTurn.inputTokens,
    cacheReadTokens: native.latestTurn.cacheReadTokens,
    outputTokens: native.latestTurn.outputTokens,
    totalTokens: native.effectiveTotalTokens,
    cacheRatio: native.latestTurn.cacheRatio,
    stepIndex: native.latestTurn.stepIndex,
    model: native.latestTurn.model,
    plannerTurns: native.turnHistory.length,
    burnRatePerTurn: 1500,
  };
  if (native.compactedPending && native.effectiveTotalTokens > 0) {
    base.totalTokens = native.effectiveTotalTokens;
    base.compactedPending = true;
    base.preCompactTokens = native.preCompactTokens;
  }
  base.reportedMaxTokens = native.reportedMaxTokens;
  base.compactionCount = native.compactionCount;
  base.ttftMs = native.latestTurn.ttftMs;
  base.tps = native.latestTurn.tps;
  base.thinkingTokens = native.latestTurn.thinkingTokens || 0;
  base.nativeCategories = native.nativeCategories;
  base.nativeBaseOverhead = native.nativeBaseOverhead;
  base.stepTokens = native.stepTokens || [];
  if (native.turnHistory.length) base.turnHistory = native.turnHistory.slice(-24);
  if (!base.model && native.latestTurn.model) base.model = native.latestTurn.model;
  base.telemetrySource = 'native-db';
  return base;
}

// Adaptive tail scan (128KB -> 512KB -> 2MB -> 8MB) with mtime/size cache + native DB enrichment
export function readTranscriptUsage(cid, explicitTranscriptPath = '') {
  const transcriptPath = getTranscriptPath(cid, explicitTranscriptPath);
  if (!transcriptPath || !existsSync(transcriptPath)) {
    const nativeOnly = enrichWithNativeDb(cid, null);
    return { usage: nativeOnly, mtimeMs: 0, idleSec: nativeOnly ? 10 : 999, transcriptPath };
  }
  let stat;
  try {
    stat = statSync(transcriptPath);
  } catch {
    return { usage: enrichWithNativeDb(cid, null), mtimeMs: 0, idleSec: 999, transcriptPath };
  }

  const idleSec = Math.max(0, Math.round((Date.now() - stat.mtimeMs) / 1000));
  if (!stat.size) return { usage: enrichWithNativeDb(cid, null), mtimeMs: stat.mtimeMs, idleSec, transcriptPath };

  const cacheKey = transcriptPath;
  const cached = usageCache.get(cacheKey);
  if (cached && cached.size === stat.size && cached.mtimeMs === stat.mtimeMs) {
    return { usage: enrichWithNativeDb(cid, cached.usage), mtimeMs: stat.mtimeMs, idleSec, transcriptPath };
  }

  const windows = [131072, 524288, 2097152, 8388608];
  let usage = null;
  for (const win of windows) {
    const text = readTailBytes(transcriptPath, stat.size, win);
    usage = parseTailUsageText(text);
    if (usage || stat.size <= win) break;
  }

  if (!usage && cached?.usage) usage = cached.usage;

  usageCache.set(cacheKey, { size: stat.size, mtimeMs: stat.mtimeMs, usage });
  if (usageCache.size > 32) {
    usageCache.delete(usageCache.keys().next().value);
  }

  return { usage: enrichWithNativeDb(cid, usage), mtimeMs: stat.mtimeMs, idleSec, transcriptPath };
}

function safeParseToolArg(val) {
  if (typeof val !== 'string') return val;
  try {
    return JSON.parse(val);
  } catch {
    return val;
  }
}

function classifyToolCall(name) {
  const n = String(name || '').toLowerCase();
  if (/read_file|view_file|view_code|list_dir|find_by_name/.test(n)) return 'files';
  if (/write_file|edit_file|replace_file|multi_replace/.test(n)) return 'files';
  if (/mcp|plugin/.test(n)) return 'mcp';
  return 'tools';
}

// Structured transcript analysis: extracts real context blocks, category totals, modified files, recent user goals, and tool stats
export function reconcileNativeBreakdown(analysis, usage) {
  const blocks = analysis?.blocks || [];
  const stepTokens = Array.isArray(usage?.stepTokens) ? usage.stepTokens : [];
  const base = usage?.nativeBaseOverhead;

  // Build stepIndex -> category & title maps from full transcript step index + recent blocks
  const stepCat = new Map();
  if (analysis?.allStepCategories) {
    for (const [k, v] of Object.entries(analysis.allStepCategories)) {
      stepCat.set(Number(k), v);
    }
  }
  const stepBlock = new Map();
  for (const b of blocks) {
    if (b.immutable) continue;
    if (!stepCat.has(b.stepIndex)) stepCat.set(b.stepIndex, b.category);
    if (!stepBlock.has(b.stepIndex) || b.category === 'files' || b.category === 'tools') {
      stepBlock.set(b.stepIndex, b);
    }
  }

  let categories = { system: 0, mcp: 0, summary: 0, chat: 0, files: 0, tools: 0, pinned: 0, other: 0, ...(analysis?.categories || {}) };
  const exactStepTokMap = new Map();

  if (base && stepTokens.length > 0) {
    const buckets = { system: base.system || 0, mcp: base.mcp || 0, summary: 0, chat: 0, files: 0, tools: 0, pinned: 0, other: base.other || 0 };
    for (const st of stepTokens) {
      exactStepTokMap.set(st.stepIndex, (exactStepTokMap.get(st.stepIndex) || 0) + st.tokens);
      const blk = stepBlock.get(st.stepIndex);
      if (blk?.pinned) {
        buckets.pinned += st.tokens;
        continue;
      }
      if (st.kind === 'SYSTEM_MESSAGE') {
        buckets.system += st.tokens;
      } else if (st.kind === 'CHECKPOINT') {
        buckets.summary += st.tokens;
      } else if (st.kind === 'USER_INPUT' || st.kind === 'PLANNER_RESPONSE') {
        buckets.chat += st.tokens;
      } else if (st.kind === 'GENERIC') {
        const cat = stepCat.get(st.stepIndex) || 'tools';
        buckets[cat] = (buckets[cat] || 0) + st.tokens;
      } else {
        buckets.other += st.tokens;
      }
    }
    categories = buckets;
  } else if (usage?.nativeCategories && !stepTokens.length) {
    const pinnedTok = categories.pinned || 0;
    categories = {
      system: 0, mcp: 0, summary: 0, chat: 0, files: 0, tools: 0, pinned: 0, other: 0,
      ...usage.nativeCategories,
      pinned: pinnedTok,
      chat: Math.max(0, (usage.nativeCategories.chat || 0) - pinnedTok),
    };
  }

  // Reconcile any residual unaccounted tokens into "other" so the breakdown sum matches totalTokens
  const reportedTotal = Number(usage?.totalTokens || 0);
  if (reportedTotal > 0) {
    const knownSum = (categories.system || 0) + (categories.mcp || 0) + (categories.summary || 0)
      + (categories.chat || 0) + (categories.files || 0) + (categories.tools || 0)
      + (categories.pinned || 0) + (categories.other || 0);
    if (reportedTotal > knownSum) {
      categories.other = (categories.other || 0) + (reportedTotal - knownSum);
    }
  }

  // Enrich blocks with exact host step tokens when available (split proportionally if multiple blocks share a step)
  const stepBlockTotals = new Map();
  for (const b of blocks) {
    if (b.immutable || b.status === 'masked') continue;
    stepBlockTotals.set(b.stepIndex, (stepBlockTotals.get(b.stepIndex) || 0) + Math.max(1, b.tokens || 0));
  }
  const enrichedBlocks = blocks.map((b) => {
    if (b.immutable) return b;
    const exact = exactStepTokMap.get(b.stepIndex);
    if (exact > 0 && b.status !== 'masked') {
      const denom = stepBlockTotals.get(b.stepIndex) || Math.max(1, b.tokens || 1);
      const share = denom > 0 ? Math.max(1, Math.round((exact * Math.max(1, b.tokens || 1)) / denom)) : exact;
      return { ...b, tokens: share, origTokens: share };
    }
    return b;
  });

  const topHogs = enrichedBlocks
    .filter((b) => !b.immutable && b.tokens >= 200)
    .sort((a, b) => b.tokens - a.tokens)
    .slice(0, 5)
    .map((b) => ({
      id: b.id,
      stepIndex: b.stepIndex,
      category: b.category,
      title: b.title,
      tokens: b.tokens,
      status: b.status,
      pinned: Boolean(b.pinned),
    }));

  return { categories, blocks: enrichedBlocks, topHogs };
}

export function analyzeTranscript(cid, { explicitTranscriptPath = '', totalTokensHint = 0 } = {}) {
  const transcriptPath = getTranscriptPath(cid, explicitTranscriptPath);
  if (!transcriptPath || !existsSync(transcriptPath)) {
    return {
      blocks: [],
      categories: { system: 0, mcp: 0, chat: 0, files: 0, tools: 0, pinned: 0 },
      recentUsers: [],
      modifiedFiles: [],
      lastAssistant: '',
      toolCounts: {},
      errorHits: 0,
      turnCount: 0,
    };
  }

  let stat;
  try {
    stat = statSync(transcriptPath);
  } catch {
    return {
      blocks: [],
      categories: { system: 0, mcp: 0, chat: 0, files: 0, tools: 0, pinned: 0 },
      recentUsers: [],
      modifiedFiles: [],
      lastAssistant: '',
      toolCounts: {},
      errorHits: 0,
      turnCount: 0,
    };
  }

  const cacheKey = transcriptPath;
  const cached = blocksCache.get(cacheKey);
  const overrides = getBlockOverrides(cid);

  let parsed = null;
  if (cached && cached.size === stat.size && cached.mtimeMs === stat.mtimeMs) {
    parsed = cached.parsed;
  } else {
    // Read up to last 4MB of transcript for fast structured parsing
    const text = readTailBytes(transcriptPath, stat.size, 4 * 1024 * 1024);
    const lines = text.split('\n');

    const rawBlocks = [];
    const allStepCategories = {};
    const recentUsers = [];
    const seenUsers = new Set();
    const modifiedFilesSet = new Set();
    const toolCounts = {};
    let lastAssistant = '';
    let errorHits = 0;
    let turnCount = 0;

    // Track pending tool names from PLANNER_RESPONSE to label following GENERIC tool result steps
    let pendingTools = [];

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (!line || line[0] !== '{') continue;
      let obj;
      try {
        obj = JSON.parse(line);
      } catch {
        continue;
      }

      const stepIdx = Number(obj.step_index ?? i);
      const type = String(obj.type || '');
      const source = String(obj.source || '');
      const content = String(obj.content || obj.text || obj.message || '');

      if (type === 'USER_INPUT' || source === 'USER_EXPLICIT') {
        turnCount++;
        const clean = cleanUserRequest(content);
        if (clean && clean !== '/compact') {
          if (!seenUsers.has(clean)) {
            seenUsers.add(clean);
            recentUsers.push(smartTruncate(clean, 240));
          }
          rawBlocks.push({
            id: `step-${stepIdx}-user`,
            stepIndex: stepIdx,
            turn: turnCount,
            category: 'chat',
            title: `用户指令 #${turnCount}: ${smartTruncate(clean, 68)}`,
            snippet: smartTruncate(clean, 240),
            rawContent: clean,
            estTokens: estimateTokens(clean),
            immutable: false,
          });
        }
      } else if (type === 'PLANNER_RESPONSE' && source === 'MODEL') {
        const calls = Array.isArray(obj.tool_calls) ? obj.tool_calls : [];
        pendingTools = [];
        for (const tc of calls) {
          const name = String(tc.name || 'tool');
          toolCounts[name] = (toolCounts[name] || 0) + 1;
          const args = tc.args || {};
          const pathArg = safeParseToolArg(args.Path || args.TargetFile || args.path || '');
          const cmdArg = safeParseToolArg(args.CommandLine || args.command || '');
          if (/write_file|edit_file|replace_file|multi_replace/i.test(name) && pathArg) {
            modifiedFilesSet.add(String(pathArg));
          }
          const callId = String(tc.id || tc.tool_call_id || '');
          const toolEntry = {
            id: callId,
            name,
            category: classifyToolCall(name),
            label: pathArg ? `${name}: ${pathArg}` : (cmdArg ? `${name}: ${smartTruncate(String(cmdArg), 60)}` : name),
          };
          pendingTools.push(toolEntry);
        }

        const respText = content.trim();
        if (respText) {
          lastAssistant = smartTruncate(respText, 1600);
          rawBlocks.push({
            id: `step-${stepIdx}-model`,
            stepIndex: stepIdx,
            turn: turnCount,
            category: 'chat',
            title: `助手回复 (Step #${stepIdx})`,
            snippet: smartTruncate(respText, 220),
            rawContent: respText.slice(0, 12000),
            estTokens: estimateTokens(respText) + estimateTokens(obj.thinking || '') * 0.25,
            immutable: false,
          });
        }
      } else if (type === 'GENERIC' && content.trim()) {
        const resCallId = String(obj.tool_call_id || obj.call_id || '');
        let toolMeta = null;
        if (resCallId) {
          const idx = pendingTools.findIndex((t) => t.id === resCallId);
          if (idx !== -1) toolMeta = pendingTools.splice(idx, 1)[0];
        }
        if (!toolMeta) {
          toolMeta = pendingTools.shift() || { name: 'tool_output', category: 'tools', label: `工具输出 (Step #${stepIdx})` };
        }
        allStepCategories[stepIdx] = toolMeta.category;
        if (/(exit code [1-9]|FAIL|Error:|Exception|Traceback|SyntaxError)/i.test(content)) {
          errorHits++;
        }
        const tok = estimateTokens(content);
        if (tok >= 40) {
          rawBlocks.push({
            id: `step-${stepIdx}-tool`,
            stepIndex: stepIdx,
            turn: turnCount,
            category: toolMeta.category,
            toolName: toolMeta.name,
            title: smartTruncate(toolMeta.label, 78),
            snippet: smartTruncate(content.replace(/\s+/g, ' '), 220),
            rawContent: content.slice(0, 12000),
            estTokens: tok,
            immutable: false,
          });
        }
      }
    }

    parsed = {
      rawBlocks,
      allStepCategories,
      recentUsers: recentUsers.slice(-5),
      modifiedFiles: Array.from(modifiedFilesSet).slice(-15),
      lastAssistant,
      toolCounts,
      errorHits,
      turnCount: Math.max(1, turnCount),
    };
    blocksCache.set(cacheKey, { size: stat.size, mtimeMs: stat.mtimeMs, parsed });
    if (blocksCache.size > 16) blocksCache.delete(blocksCache.keys().next().value);
  }

  // Reconcile estimated block tokens with exact API totalTokensHint (System & MCP overhead = baseline delta)
  const rawSum = parsed.rawBlocks.reduce((s, b) => s + b.estTokens, 0);
  const totalReal = totalTokensHint > 0 ? totalTokensHint : Math.max(rawSum + 14000, 14000);
  const minOverhead = Math.min(6000, Math.round(totalReal * 0.4));
  const baseOverhead = Math.min(totalReal, Math.max(minOverhead, totalReal - rawSum));
  const systemTokens = Math.round(baseOverhead * 0.62);
  const mcpTokens = Math.max(0, baseOverhead - systemTokens);

  const available = Math.max(0, totalReal - minOverhead);
  const scale = rawSum > 0 && rawSum > available
    ? available / rawSum
    : 1;

  const blocks = [
    {
      id: 'sys-prompt-rules',
      stepIndex: 0,
      turn: 0,
      age: parsed.turnCount,
      category: 'system',
      title: 'System Instructions & Rules (AGENTS.md / Built-in)',
      snippet: 'Core system instructions, workspace guidelines, and active plugin rules.',
      tokens: systemTokens,
      origTokens: systemTokens,
      status: 'active',
      pinned: false,
      immutable: true,
      ref: '',
    },
    {
      id: 'mcp-skills-schemas',
      stepIndex: 0,
      turn: 0,
      age: parsed.turnCount,
      category: 'mcp',
      title: 'Tool Definitions, MCP Servers & Skill Metadata',
      snippet: 'Declared tool JSON schemas and progressive skill headers.',
      tokens: mcpTokens,
      origTokens: mcpTokens,
      status: 'active',
      pinned: false,
      immutable: true,
      ref: '',
    },
  ];

  // Keep most relevant / recent 80 blocks for fast UI + scoring
  const recentRaw = parsed.rawBlocks.slice(-80);
  for (const rb of recentRaw) {
    const ov = overrides.get(rb.id);
    const scaledTok = Math.max(20, Math.round(rb.estTokens * scale));
    const isMasked = Boolean(ov?.masked);
    const effectiveTokens = isMasked ? Math.min(scaledTok, Math.max(120, Math.round(scaledTok * 0.1))) : scaledTok;
    blocks.push({
      id: rb.id,
      stepIndex: rb.stepIndex,
      turn: rb.turn,
      age: Math.max(0, parsed.turnCount - rb.turn),
      category: rb.category,
      toolName: rb.toolName || '',
      title: rb.title,
      snippet: rb.snippet,
      rawContent: rb.rawContent,
      tokens: effectiveTokens,
      origTokens: scaledTok,
      status: isMasked ? 'masked' : 'active',
      pinned: Boolean(ov?.pinned),
      immutable: false,
      ref: ov?.ref || '',
    });
  }

  const categories = { system: 0, mcp: 0, chat: 0, files: 0, tools: 0, pinned: 0 };
  for (const b of blocks) {
    const key = b.pinned ? 'pinned' : b.category;
    categories[key] = (categories[key] || 0) + b.tokens;
  }

  return {
    blocks,
    allStepCategories: parsed.allStepCategories || {},
    categories,
    recentUsers: parsed.recentUsers,
    modifiedFiles: parsed.modifiedFiles,
    lastAssistant: parsed.lastAssistant,
    toolCounts: parsed.toolCounts,
    errorHits: parsed.errorHits,
    turnCount: parsed.turnCount,
  };
}
