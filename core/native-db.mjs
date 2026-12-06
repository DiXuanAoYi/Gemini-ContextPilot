// Zero-dependency read-only reader for Antigravity native conversations/<cid>.db
// Extracts exact host-reported context breakdown, /compact checkpoints (compactedPending),
// TTFT / decode speed (TPS), thinking tokens, and Orchestrator planner/execution split.
import { existsSync, statSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { estimateTokens } from './archive.mjs';
import { getConversationDbPath } from './paths.mjs';

const dbCache = new Map();
const MAX_CACHE = 128;

const KNOWN_MODEL_ENUMS = new Map([
  [342, 'GPT-OSS 120B (Medium)'],
  [1016, 'Gemini 3.1 Pro (High)'],
  [1026, 'Claude Opus 4.6 (Thinking)'],
  [1035, 'Claude Sonnet 4.6 (Thinking)'],
  [1071, 'Gemini 3.6 Flash (High)'],
  [1132, 'Gemini 3.5 Flash (High)'],
  [1298, 'Gemini 3.7 Flash'],
  [1318, 'Gemini 3.8 Flash'],
  [1319, 'Gemini 3.8 Flash (Medium)'],
  [1320, 'Gemini 3.8 Flash'],
  [1401, 'Claude Opus 5.5 (Medium)'],
  [1402, 'Claude Opus 5.5 (High)'],
  [1417, 'Gemini 4 Argon (High)'],
  [1418, 'Gemini 4 Argon (Medium)'],
  [1419, 'Gemini 4 Argon (Low)'],
  [1427, 'Gemini 4 Carbon (High)'],
  [1437, 'Gemini 4 Carbon (Medium)'],
  [1525, 'Gemini 4 Hydrogen (High)'],
  [1526, 'Gemini 4 Hydrogen (Medium)'],
  [1528, 'Gemini 4 Hydrogen (XHigh)'],
  [1530, 'Gemini 4 Hydrogen (High)'],
  [1532, 'Gemini 4 Neon (High)'],
  [1533, 'Gemini 4 Neon (Medium)'],
  [1535, 'Gemini 4 Neon (XHigh)'],
  [1537, 'Orchestrator (Neon)'],
  [1668, 'Orchestrator (Argon)'],
  [1669, 'Gemini 4 Hydrogen (Orchestrator)'],
]);

// Minimal protobuf wire reader (unknown fields safely skipped)
export function decodeProtobufFields(bytes) {
  const data = Buffer.from(bytes || []);
  const result = new Map();
  let offset = 0;
  const readVarint = () => {
    let val = 0n;
    for (let shift = 0n; shift < 70n && offset < data.length; shift += 7n) {
      const b = data[offset++];
      val |= BigInt(b & 127) << shift;
      if (!(b & 128)) return val;
    }
    throw new Error('Invalid protobuf varint');
  };
  while (offset < data.length) {
    const key = Number(readVarint());
    const num = key >>> 3;
    const wire = key & 7;
    if (!num) throw new Error('Invalid protobuf field');
    let value;
    if (wire === 0) {
      value = Number(BigInt.asIntN(64, readVarint()));
    } else if (wire === 1 || wire === 2 || wire === 5) {
      const len = wire === 2 ? Number(readVarint()) : wire === 1 ? 8 : 4;
      if (len < 0 || offset + len > data.length) throw new Error('Truncated protobuf');
      value = data.subarray(offset, offset + len);
      offset += len;
    } else {
      throw new Error('Unsupported protobuf wire type');
    }
    if (!result.has(num)) result.set(num, []);
    result.get(num).push(value);
  }
  return result;
}

const pbFirst = (map, num, fallback = null) => map.get(num)?.[0] ?? fallback;
const pbNested = (map, num) => decodeProtobufFields(pbFirst(map, num));
const pbString = (map, num) => Buffer.from(pbFirst(map, num, [])).toString('utf-8');
function pbMillis(bytes) {
  if (!bytes) return null;
  const m = decodeProtobufFields(bytes);
  const sec = pbFirst(m, 1, 0);
  const nanos = pbFirst(m, 2, 0);
  if (!sec && !nanos) return null;
  return sec * 1000 + nanos / 1e6;
}

// Largest-remainder apportionment so category token sum matches provider total exactly
export function apportionCounts(weights, targetTotal) {
  const sumW = weights.reduce((s, w) => s + Math.max(0, w), 0);
  if (!(sumW > 0) || !(targetTotal > 0)) return weights.map(() => 0);
  const exact = weights.map((w) => (targetTotal * Math.max(0, w)) / sumW);
  const counts = exact.map(Math.floor);
  const order = exact
    .map((v, i) => ({ i, rem: v - counts[i] }))
    .sort((a, b) => b.rem - a.rem);
  const rem = targetTotal - counts.reduce((s, c) => s + c, 0);
  for (let k = 0; k < rem; k++) counts[order[k % order.length].i]++;
  return counts;
}

function decodeGeneration(bytes) {
  const gen = decodeProtobufFields(bytes);
  const chat = pbNested(gen, 1);
  const plannerCfg = pbNested(gen, 3);
  const planExec = pbNested(plannerCfg, 60);
  const usage = pbNested(chat, 4);
  const start = pbNested(chat, 9);
  const ctx = pbNested(start, 10);
  const breakdown = pbNested(ctx, 3);

  const modelEnum = pbFirst(chat, 3, 0) || null;
  const executionModelEnum = pbFirst(planExec, 1, 0) || null;
  const inputTokens = pbFirst(usage, 2, 0);
  const cacheReadTokens = pbFirst(usage, 5, 0);
  const outputTokens = pbFirst(usage, 3, 0);
  const thinkingTokens = pbFirst(usage, 9, 0);
  const responseTokens = pbFirst(usage, 10, 0);
  const providerInputTokens = (usage.has(2) || usage.has(5)) ? inputTokens + cacheReadTokens : null;

  const stepIndices = (gen.get(2) || []).flatMap((val) => {
    if (typeof val === 'number') return [val];
    const arr = [];
    let idx = 0;
    let shift = 0;
    for (const byte of val) {
      idx |= (byte & 127) << shift;
      if (byte & 128) shift += 7;
      else { arr.push(idx); idx = 0; shift = 0; }
    }
    return arr;
  });

  const categories = pbFirst(ctx, 4, 0) > 0
    ? (breakdown.get(1) || []).map((buf) => {
        const g = decodeProtobufFields(buf);
        const children = (g.get(5) || []).map((cbuf) => {
          const c = decodeProtobufFields(cbuf);
          return { label: pbString(c, 1), tokens: pbFirst(c, 3, 0) };
        });
        return { label: pbString(g, 1), tokens: pbFirst(g, 4, 0), children };
      })
    : [];

  return {
    stepIndices,
    modelName: pbString(chat, 21) || pbString(chat, 19) || KNOWN_MODEL_ENUMS.get(modelEnum) || '',
    modelEnum,
    executionModelEnum,
    role: executionModelEnum ? (modelEnum === executionModelEnum ? 'execution' : 'planner') : '',
    providerInputTokens,
    inputTokens,
    cacheReadTokens,
    outputTokens,
    thinkingTokens,
    responseTokens,
    ttftMs: pbMillis(pbFirst(chat, 11)),
    streamingMs: pbMillis(pbFirst(chat, 12)),
    context: pbFirst(ctx, 4, 0) > 0
      ? { usedTokens: pbFirst(ctx, 1, 0), maxTokens: pbFirst(ctx, 4, 0), categories }
      : null,
  };
}

function classifyCheckpoint(stepPayload, { status = null, hasStatus = false, hasPayload = true } = {}) {
  if (!hasPayload) return { isCompaction: !hasStatus || status === 3 || status === 5, summaryTokens: 0 };
  if (stepPayload && stepPayload.length) {
    try {
      const payload = decodeProtobufFields(stepPayload);
      const cp = pbNested(payload, 30);
      if (cp && cp.size) {
        const summary = pbString(cp, 5);
        if (summary) {
          let tokens = estimateTokens(summary);
          for (const reqBuf of cp.get(30) || []) {
            if (typeof reqBuf !== 'number') tokens += estimateTokens(pbString(decodeProtobufFields(reqBuf), 1));
          }
          const artCount = (cp.get(14) || []).length;
          tokens += Math.min(artCount, 200) * 35;
          return { isCompaction: true, summaryTokens: Math.max(500, tokens) };
        }
        return { isCompaction: false, summaryTokens: 0 };
      }
      if (hasStatus && status === 5) return { isCompaction: true, summaryTokens: 0 };
      return { isCompaction: false, summaryTokens: 0 };
    } catch {
      return { isCompaction: false, summaryTokens: 0 };
    }
  }
  return { isCompaction: Boolean(hasStatus && status === 5), summaryTokens: 0 };
}

function mapNativeTopCategoryKey(label = '') {
  const s = String(label || '').toLowerCase();
  if (/system|rule|subagent|instruction/.test(s)) return 'system';
  // In Antigravity protobuf, top-level "Tools" is tool JSON schemas (read_file, run_command, etc.), NOT tool outputs
  if (/mcp|skill|plugin|tool/.test(s)) return 'mcp';
  if (/chat|message/.test(s)) return 'chat_messages';
  return 'other';
}

export function readNativeConversationDb(conversationId) {
  const dbPath = getConversationDbPath(conversationId);
  if (!dbPath || !existsSync(dbPath)) return null;

  const stamp = [dbPath, `${dbPath}-wal`]
    .map((p) => { try { const s = statSync(p); return `${s.mtimeMs}:${s.size}`; } catch { return ''; } })
    .join('|');
  const cached = dbCache.get(dbPath);
  if (cached && cached.stamp === stamp) {
    // LRU touch so hot sessions aren't evicted by background usage scans
    dbCache.delete(dbPath);
    dbCache.set(dbPath, cached);
    return cached.value;
  }

  let db = null;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
    try { db.exec('PRAGMA query_only = ON; PRAGMA busy_timeout = 1000;'); } catch {}

    const generations = [];
    for (const row of db.prepare('SELECT idx, data FROM gen_metadata ORDER BY idx').all()) {
      try {
        generations.push({ index: row.idx, ...decodeGeneration(row.data) });
      } catch { /* skip partial */ }
    }

    const times = new Map();
    const checkpointSteps = [];
    let latestCheckpoint = null;

    const cols = db.prepare('PRAGMA table_info(steps)').all().map((c) => c.name);
    const hasStepType = cols.includes('step_type');
    const hasStatus = cols.includes('status');
    const hasPayload = cols.includes('step_payload');
    const stepSql = hasStepType
      ? `SELECT idx, step_type${hasStatus ? ', status' : ''}, metadata FROM steps ORDER BY idx`
      : 'SELECT idx, metadata FROM steps ORDER BY idx';

    const cpRows = [];
    for (const row of db.prepare(stepSql).all()) {
      try {
        const f = decodeProtobufFields(row.metadata);
        times.set(row.idx, {
          createdMs: pbMillis(pbFirst(f, 1)),
          completedMs: pbMillis(pbFirst(f, 8)) ?? pbMillis(pbFirst(f, 7)),
        });
      } catch {}
      if (hasStepType && row.step_type === 23) {
        cpRows.push({ idx: row.idx, status: hasStatus ? row.status : null });
      }
    }

    const payloadStmt = hasPayload && cpRows.length ? db.prepare('SELECT step_payload FROM steps WHERE idx = ?') : null;
    for (const row of cpRows) {
      let stepPayload = null;
      if (payloadStmt) {
        try { stepPayload = payloadStmt.get(row.idx)?.step_payload ?? null; } catch {}
      }
      const { isCompaction, summaryTokens } = classifyCheckpoint(stepPayload, {
        status: row.status,
        hasStatus,
        hasPayload,
      });
      if (isCompaction) {
        checkpointSteps.push(row.idx);
        if (!hasStatus || row.status === 3) {
          latestCheckpoint = { stepIndex: row.idx, summaryTokens };
        }
      }
    }

    const landed = generations.filter((g) => (Number.isFinite(g.providerInputTokens) && g.providerInputTokens > 0) || (g.context && g.stepIndices.length));
    const turnHistory = landed.map((g) => {
      const total = g.providerInputTokens ?? g.context?.usedTokens ?? 0;
      const stepIndex = g.stepIndices.length ? Math.max(...g.stepIndices) : g.index;
      const stepTimes = g.stepIndices.map((i) => times.get(i)?.createdMs).filter(Number.isFinite);
      const timestampMs = stepTimes.length ? Math.min(...stepTimes) : null;
      const decodeMs = g.streamingMs > 250 ? g.streamingMs : (g.ttftMs != null && g.streamingMs != null ? g.ttftMs + g.streamingMs : null);
      const tps = decodeMs && decodeMs > 250 && g.outputTokens > 0
        ? Math.round((g.outputTokens / (decodeMs / 1000)) * 10) / 10
        : null;
      return {
        stepIndex,
        model: g.modelName,
        role: g.role,
        inputTokens: g.inputTokens,
        cacheReadTokens: g.cacheReadTokens,
        outputTokens: g.outputTokens,
        thinkingTokens: g.thinkingTokens,
        totalTokens: total,
        cacheRatio: total > 0 ? Math.round((g.cacheReadTokens / total) * 1000) / 10 : 0,
        timestampMs,
        ttftMs: g.ttftMs ? Math.round(g.ttftMs) : null,
        tps,
      };
    });

    // Build latest snapshot + post-compact pending awareness + native category breakdown
    const latest = landed.at(-1) || null;
    let compactedPending = false;
    let preCompactTokens = null;
    let effectiveTotalTokens = latest ? (latest.providerInputTokens ?? latest.context?.usedTokens ?? 0) : 0;
    let nativeCategories = null;
    let nativeBaseOverhead = null;
    let stepTokens = [];
    const reportedMaxTokens = latest?.context?.maxTokens > 0 ? latest.context.maxTokens : null;

    if (latest) {
      const genMaxStep = latest.stepIndices.length ? Math.max(...latest.stepIndices) : -1;
      if (latestCheckpoint && latestCheckpoint.stepIndex > genMaxStep && genMaxStep >= 0 && effectiveTotalTokens > 0) {
        const summaryEst = latestCheckpoint.summaryTokens > 0
          ? latestCheckpoint.summaryTokens
          : Math.min(Math.round(effectiveTotalTokens * 0.12), 12000);
        const rawGroups = (latest.context?.categories || []).filter((g) => g.tokens > 0);
        const nonMessages = rawGroups.filter((g) => !/^(?:chat\s+)?messages$/i.test(String(g.label || '')));
        const fixedTokens = nonMessages.length
          ? nonMessages.reduce((s, g) => s + g.tokens, 0)
          : Math.min(Math.round(effectiveTotalTokens * 0.12), 18000);
        const estTotal = fixedTokens + summaryEst;
        if (estTotal < effectiveTotalTokens) {
          compactedPending = true;
          preCompactTokens = effectiveTotalTokens;
          effectiveTotalTokens = estTotal;
        }
      }

      if (latest.context?.categories?.length && effectiveTotalTokens > 0) {
        const groups = latest.context.categories.filter((g) => g.tokens > 0);
        if (groups.length) {
          const apportioned = apportionCounts(groups.map((g) => g.tokens), effectiveTotalTokens);
          const base = { system: 0, mcp: 0, other: 0 };
          let chatMsgTotal = 0;
          const rawStepChildren = [];

          groups.forEach((g, idx) => {
            const key = mapNativeTopCategoryKey(g.label);
            const tok = apportioned[idx];
            if (key === 'system') base.system += tok;
            else if (key === 'mcp') base.mcp += tok;
            else if (key === 'other') base.other += tok;
            else {
              chatMsgTotal += tok;
              if (Array.isArray(g.children) && g.children.length) {
                for (const ch of g.children) {
                  const m = String(ch.label || '').match(/^(\d+):\s*(\S+)/);
                  if (m && ch.tokens > 0) {
                    rawStepChildren.push({ stepIndex: Number(m[1]), kind: m[2].toUpperCase(), rawTokens: ch.tokens });
                  }
                }
              }
            }
          });

          nativeBaseOverhead = base;
          const buckets = { system: base.system, mcp: base.mcp, chat: 0, files: 0, tools: 0, pinned: 0, other: base.other };
          if (rawStepChildren.length && chatMsgTotal > 0) {
            const stepApp = apportionCounts(rawStepChildren.map((c) => c.rawTokens), chatMsgTotal);
            stepTokens = rawStepChildren.map((c, idx) => ({
              stepIndex: c.stepIndex,
              kind: c.kind,
              tokens: stepApp[idx],
            }));
            for (const st of stepTokens) {
              if (st.kind === 'SYSTEM_MESSAGE') buckets.system += st.tokens;
              else if (st.kind === 'USER_INPUT' || st.kind === 'PLANNER_RESPONSE') buckets.chat += st.tokens;
              else if (/(?:READ_FILE|VIEW_FILE|FILE_CONTENT|CODE_ITEM)/.test(st.kind)) buckets.files += st.tokens;
              else buckets.tools += st.tokens;
            }
          } else {
            buckets.chat += chatMsgTotal;
          }
          nativeCategories = buckets;
        }
      }
    }

    // Count detected compactions (explicit checkpoints or >28% & >30K drops) + collect timestamps
    const compactionTimestamps = [];
    for (const stepIdx of checkpointSteps) {
      const ts = times.get(stepIdx)?.createdMs ?? times.get(stepIdx)?.completedMs ?? null;
      if (Number.isFinite(ts)) compactionTimestamps.push(ts);
    }
    let dropCompactions = 0;
    const dropTimestamps = [];
    for (let i = 1; i < turnHistory.length; i++) {
      const prev = turnHistory[i - 1].totalTokens;
      const cur = turnHistory[i].totalTokens;
      if (prev > 0 && cur < prev * 0.72 && prev - cur > 30000) {
        dropCompactions++;
        if (Number.isFinite(turnHistory[i].timestampMs)) dropTimestamps.push(turnHistory[i].timestampMs);
      }
    }
    const compactionCount = Math.max(checkpointSteps.length, dropCompactions);
    const effectiveCompactionTs = compactionTimestamps.length >= dropTimestamps.length
      ? compactionTimestamps
      : dropTimestamps;

    const value = {
      source: 'native-db',
      reportedMaxTokens,
      compactionCount,
      compactionTimestamps: effectiveCompactionTs,
      compactedPending,
      preCompactTokens,
      effectiveTotalTokens,
      nativeCategories,
      nativeBaseOverhead,
      stepTokens,
      latestTurn: turnHistory.at(-1) || null,
      turnHistory,
    };

    dbCache.set(dbPath, { stamp, value });
    if (dbCache.size > MAX_CACHE) dbCache.delete(dbCache.keys().next().value);
    return value;
  } catch {
    return null;
  } finally {
    if (db) {
      try { db.close(); } catch {}
    }
  }
}
