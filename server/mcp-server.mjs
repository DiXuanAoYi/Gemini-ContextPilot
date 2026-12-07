#!/usr/bin/env node
// Zero-dependency MCP stdio JSON-RPC 2.0 Server for ContextPilot
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import {
  searchArchives,
  getArchiveByRef,
  addMemoryItem,
  listMemoryItems,
  deleteMemoryItem,
  saveTaskState,
  getTaskState,
  getSessionState,
  recordEvent,
  closeDb,
} from '../core/archive.mjs';
import { loadConfig, saveConfig, PHASE_PRESETS } from '../core/config.mjs';
import { PLUGIN_ROOT } from '../core/paths.mjs';
import {
  queryLatestConversationId,
  queryRecentActiveConversations,
  queryConversationMeta,
  readTranscriptUsage,
  analyzeTranscript,
  detectCacheAnomaly,
  formatModelName,
} from '../core/telemetry.mjs';
import { estimateSessionPricing } from '../core/pricing.mjs';
import { checkCeilingAgainstModel } from '../core/model-limits.mjs';
import {
  detectTaskPhase,
  buildDryRunPlan,
  writeCheckpointMarkdown,
  buildGuidedCompactCommand,
  buildHandoffBrief,
} from '../core/policy-engine.mjs';

// Guard stdio JSON-RPC stream against accidental console.log from any module
console.log = (...args) => console.error(...args);

function readPkgVersion() {
  try {
    const pkg = JSON.parse(readFileSync(join(PLUGIN_ROOT, 'package.json'), 'utf-8'));
    return String(pkg?.version || '1.8.0');
  } catch {
    return '1.8.0';
  }
}

const SERVER_INFO = { name: 'context-pilot', version: readPkgVersion() };
const SUPPORTED_PROTOCOLS = new Set(['2024-11-05', '2025-03-26', '2025-06-18']);
const MAX_RESTORE_LINES = 400;
const MAX_RESTORE_BYTES = 32 * 1024;

const TOOLS = [
  {
    name: 'context_pilot_status',
    description: 'Inspect real-time Antigravity context watermark, KV-Cache hit rate, active dynamic phase, 6-category token breakdown, pricing, cache anomaly, and L0-L3 compaction state.',
    inputSchema: {
      type: 'object',
      properties: {
        conversationId: { type: 'string', description: 'Optional conversation ID (defaults to active/latest conversation).' },
      },
    },
  },
  {
    name: 'context_pilot_search_archive',
    description: 'Search the local SQLite FTS5 reversible archive (BM25 full-text search) for logs, diffs, or tool outputs compressed by ContextPilot L0/L1/L2.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Search keywords (empty returns most recent archived entries).' },
        conversationId: { type: 'string', description: 'Optional conversation ID filter.' },
        limit: { type: 'integer', description: 'Maximum results (1-50, default 10).' },
      },
    },
  },
  {
    name: 'context_pilot_restore_ref',
    description: 'Losslessly retrieve exact line ranges (capped at 400 lines / 32KB per call) from a compressed/archived ref# handle stored in SQLite FTS5.',
    inputSchema: {
      type: 'object',
      required: ['ref'],
      properties: {
        ref: { type: 'string', description: 'Archive reference handle, e.g. ref#l0a3f91b' },
        startLine: { type: 'integer', description: '1-based start line (default 1).' },
        endLine: { type: 'integer', description: '1-based inclusive end line (default startLine+199, max +399).' },
        conversationId: { type: 'string', description: 'Optional conversation ID to scope retrieval.' },
      },
    },
  },
  {
    name: 'context_pilot_pin_memory',
    description: 'Pin an architectural decision, constraint, active file, or ruled-out pitfall into structured Working Memory (CHECKPOINT.md) so auto-compaction and L3 handoff always preserve it.',
    inputSchema: {
      type: 'object',
      required: ['content'],
      properties: {
        content: { type: 'string', description: 'Concise invariant or decision to pin.' },
        kind: { type: 'string', description: 'Category: 决策 | 约束 | 修改文件 | 已排除坑点 | 待办 (default: 决策).' },
        tag: { type: 'string', description: 'Short label (default: 架构).' },
        conversationId: { type: 'string', description: 'Optional conversation ID.' },
      },
    },
  },
  {
    name: 'context_pilot_list_memory',
    description: 'List pinned Working Memory invariants stored for the current conversation.',
    inputSchema: {
      type: 'object',
      properties: {
        conversationId: { type: 'string', description: 'Optional conversation ID.' },
        limit: { type: 'integer', description: 'Maximum items to return (1-100, default 50).' },
      },
    },
  },
  {
    name: 'context_pilot_unpin_memory',
    description: 'Remove an obsolete or superseded pinned Working Memory item by its numeric ID.',
    inputSchema: {
      type: 'object',
      required: ['id'],
      properties: {
        id: { type: 'integer', description: 'Numeric ID of the pinned memory item to delete.' },
        conversationId: { type: 'string', description: 'Optional conversation ID.' },
      },
    },
  },
  {
    name: 'context_pilot_compact_handoff',
    description: 'Run a Dry-Run dynamic compaction analysis, switch task phase, write CHECKPOINT.md, or generate a clean 0-token L3 handoff brief & guided /compact command.',
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['dry_run', 'checkpoint', 'handoff_brief', 'set_phase'],
          description: 'Action to execute (default: dry_run).',
        },
        phase: {
          type: 'string',
          enum: ['research', 'coding', 'debugging', 'review'],
          description: 'Required phase preset when action is set_phase.',
        },
        conversationId: { type: 'string', description: 'Optional conversation ID.' },
      },
    },
  },
  {
    name: 'context_pilot_save_task_state',
    description: 'Save structured long-task continuity state (goal, completed items, ordered remaining TODOs, blocker, and verification command/status) into CHECKPOINT.md so Safe-Boundary Handoff or Auto-Relay can resume seamlessly without guessing.',
    inputSchema: {
      type: 'object',
      required: ['remaining'],
      properties: {
        goal: { type: 'string', description: 'High-level task goal.' },
        completed: {
          type: 'array',
          items: { type: 'string' },
          description: 'Completed subtasks so far.',
        },
        remaining: {
          type: 'array',
          items: { type: 'string' },
          description: 'Ordered remaining TODO steps for the next session to execute.',
        },
        currentBlocker: { type: 'string', description: 'Optional active blocker or open question.' },
        verification: { type: 'string', description: 'Verification command and latest pass/fail status.' },
        conversationId: { type: 'string', description: 'Optional conversation ID.' },
      },
    },
  },
];

function resolveCidSource(explicitCid) {
  if (String(explicitCid || '').trim()) return 'argument';
  if (String(process.env.ANTIGRAVITY_CONVERSATION_ID || '').trim()) return 'host-env';
  return 'latest-guess';
}

function resolveCid(explicitCid) {
  return String(explicitCid || process.env.ANTIGRAVITY_CONVERSATION_ID || '').trim() || queryLatestConversationId();
}

function handleToolCall(name, args = {}) {
  if (typeof name !== 'string' || !name.trim()) {
    return { isError: true, content: [{ type: 'text', text: 'Tool name must be a non-empty string.' }] };
  }
  if (!args || typeof args !== 'object' || Array.isArray(args)) {
    return { isError: true, content: [{ type: 'text', text: 'Tool arguments must be an object.' }] };
  }

  const cid = resolveCid(args.conversationId);
  const cidSource = resolveCidSource(args.conversationId);
  const recentCandidates = cidSource === 'latest-guess' ? queryRecentActiveConversations(5) : [];
  const parallelDetected = recentCandidates.length > 1;
  const cidWarning = cidSource === 'latest-guess'
    ? (parallelDetected
        ? `Session was guessed as the most recently active one, but ${recentCandidates.length} parallel sessions were active recently (${recentCandidates.map((c) => `${c.conversationId.slice(0, 8)}:${c.title}`).join(', ')}). Pass conversationId explicitly.`
        : 'Session was guessed as the most recently active one. With several parallel sessions pass conversationId explicitly.')
    : undefined;
  const cfg = loadConfig(cid);

  if (name === 'context_pilot_status') {
    const { usage } = readTranscriptUsage(cid);
    const meta = queryConversationMeta(cid);
    const total = usage?.totalTokens || 0;
    const pct = Math.round((total / cfg.maxTokens) * 1000) / 10;
    const analysis = analyzeTranscript(cid, { totalTokensHint: total });
    const activePhase = cfg.autoDetectPhase ? detectTaskPhase(analysis) : cfg.phase;
    const state = getSessionState(cid || 'global');
    const summary = {
      conversationId: cid,
      conversationResolvedBy: cidSource,
      ...(cidWarning ? { warning: cidWarning } : {}),
      ...(parallelDetected ? { candidateConversations: recentCandidates } : {}),
      title: meta?.title || `Session #${cid.slice(0, 8)}`,
      model: formatModelName(usage?.model),
      totalTokens: total,
      maxTokens: cfg.maxTokens,
      percent: pct,
      cacheRatio: usage?.cacheRatio ?? 0,
      burnRatePerTurn: usage?.burnRatePerTurn ?? 0,
      compactionCount: usage?.compactionCount ?? 0,
      telemetrySource: usage?.telemetrySource || 'transcript',
      pricing: estimateSessionPricing(usage?.turnHistory || [], {
        modelFallback: usage?.model || '',
        currency: cfg.currency || 'CNY',
        cnyRate: cfg.cnyRate,
      }),
      cacheAnomaly: detectCacheAnomaly(usage?.turnHistory || []),
      modelLimit: checkCeilingAgainstModel(cfg.maxTokens, { modelName: usage?.model || '', reportedMaxTokens: usage?.reportedMaxTokens ?? null }),
      activePhase,
      phaseLabel: PHASE_PRESETS[activePhase]?.nameZh || activePhase,
      autoSilent: cfg.autoSilent,
      thresholds: { l1Pct: cfg.l1Pct, l2Pct: cfg.l2Pct, l3Pct: cfg.l3Pct },
      categories: analysis.categories,
      totalSavedTokens: state.total_saved_tokens || 0,
      archivedTokens: state.archived_tokens || 0,
      handoffDone: Boolean(state.handoff_done),
      handoffNewConversationId: state.handoff_new_cid || '',
      relayDepth: state.relay_depth || 0,
      hasTaskState: Boolean(getTaskState(cid || 'global')),
      pinnedMemoryCount: listMemoryItems(cid, 50).length,
      recentArchivesCount: searchArchives('', { conversationId: cid, limit: 50 }).length,
    };
    return {
      content: [{ type: 'text', text: JSON.stringify(summary, null, 2) }],
    };
  }

  if (name === 'context_pilot_search_archive') {
    const rows = searchArchives(args.query || '', {
      conversationId: args.conversationId || String(process.env.ANTIGRAVITY_CONVERSATION_ID || '').trim(),
      limit: Math.max(1, Math.min(50, Number(args.limit) || 10)),
    });
    if (!rows.length) {
      return { content: [{ type: 'text', text: 'No matching archived records found in SQLite FTS5.' }] };
    }
    const text = rows.map((r) =>
      `${r.ref} [${r.tier}/${r.category}] ${r.title} (${r.orig_tokens} -> ${r.kept_tokens} tok)\n  ${r.match_snippet || r.summary}`
    ).join('\n\n');
    return { content: [{ type: 'text', text }] };
  }

  if (name === 'context_pilot_restore_ref') {
    const cleanRef = String(args.ref || '').trim();
    if (!cleanRef) {
      return { isError: true, content: [{ type: 'text', text: 'ref is required and must be non-empty.' }] };
    }
    const scopedCid = args.conversationId || String(process.env.ANTIGRAVITY_CONVERSATION_ID || '').trim();
    const startLine = Math.max(1, Number(args.startLine) || 1);
    const requestedEnd = Number(args.endLine) || (startLine + 199);
    const cappedEnd = Math.min(requestedEnd, startLine + MAX_RESTORE_LINES - 1);
    const rec = getArchiveByRef(cleanRef, { startLine, endLine: cappedEnd, conversationId: scopedCid });
    if (!rec) {
      return { isError: true, content: [{ type: 'text', text: `Archive handle not found${scopedCid ? ' in current session' : ''}: ${cleanRef}` }] };
    }
    let body = rec.content;
    let byteCapped = false;
    if (Buffer.byteLength(body, 'utf-8') > MAX_RESTORE_BYTES) {
      body = Buffer.from(body, 'utf-8').subarray(0, MAX_RESTORE_BYTES).toString('utf-8').replace(/\uFFFD+$/, '');
      byteCapped = true;
    }
    const hasMore = rec.endLine < rec.totalLines || byteCapped;
    const moreHint = hasMore
      ? `\n# [Truncated to protect context; pass startLine=${rec.endLine + 1} to continue]`
      : '';
    const header = `# ${rec.ref} · ${rec.title}\n# Lines ${rec.startLine}-${rec.endLine} of ${rec.totalLines} (orig ${rec.origTokens} tok)${moreHint}\n\n`;
    return { content: [{ type: 'text', text: header + body }] };
  }

  if (name === 'context_pilot_pin_memory') {
    const cleanContent = String(args.content || '').trim();
    if (!cleanContent) {
      return { isError: true, content: [{ type: 'text', text: 'content is required and must be non-empty.' }] };
    }
    const saved = addMemoryItem(cid || 'global', {
      kind: args.kind || '决策',
      tag: args.tag || '架构',
      content: cleanContent,
    });
    if (!saved) {
      return { isError: true, content: [{ type: 'text', text: 'Failed to pin memory item.' }] };
    }
    recordEvent(cid || 'global', 'PIN', `模型写入结构化记忆 [${args.kind || '决策'}]: ${cleanContent.slice(0, 60)}`);
    return {
      content: [{
        type: 'text',
        text: saved.duplicated
          ? 'Memory invariant already exists in CHECKPOINT vault.'
          : `Pinned invariant #${saved.id} into ContextPilot Working Memory (session ${String(cid || 'global').slice(0, 8)}, resolved by ${cidSource}).${cidWarning ? ' ' + cidWarning : ''}`,
      }],
    };
  }

  if (name === 'context_pilot_list_memory') {
    const limit = Math.max(1, Math.min(100, Number(args.limit) || 50));
    const items = listMemoryItems(cid || 'global', limit);
    return {
      content: [{
        type: 'text',
        text: JSON.stringify({
          conversationId: cid || 'global',
          conversationResolvedBy: cidSource,
          count: items.length,
          items,
        }, null, 2),
      }],
    };
  }

  if (name === 'context_pilot_unpin_memory') {
    const idNum = Number(args.id);
    if (!Number.isSafeInteger(idNum) || idNum <= 0) {
      return { isError: true, content: [{ type: 'text', text: 'id must be a positive integer.' }] };
    }
    const ok = deleteMemoryItem(idNum, cid || 'global');
    if (!ok) {
      return { isError: true, content: [{ type: 'text', text: `Memory item #${idNum} not found in session ${String(cid || 'global').slice(0, 8)}.` }] };
    }
    recordEvent(cid || 'global', 'PIN', `模型移除已过时记忆 #${idNum}`);
    return { content: [{ type: 'text', text: `Unpinned memory item #${idNum}.` }] };
  }

  if (name === 'context_pilot_compact_handoff') {
    const action = args.action === undefined ? 'dry_run' : String(args.action);
    const validActions = new Set(['dry_run', 'checkpoint', 'handoff_brief', 'set_phase']);
    if (!validActions.has(action)) {
      return {
        isError: true,
        content: [{ type: 'text', text: `Invalid action "${action}". Expected one of: dry_run, checkpoint, handoff_brief, set_phase.` }],
      };
    }

    if (action === 'set_phase') {
      if (!args.phase || !PHASE_PRESETS[args.phase]) {
        return {
          isError: true,
          content: [{ type: 'text', text: `Invalid or missing phase "${args.phase || ''}". Expected one of: ${Object.keys(PHASE_PRESETS).join(', ')}.` }],
        };
      }
      const updated = saveConfig({ phase: args.phase, autoDetectPhase: false }, { conversationId: cid });
      recordEvent(cid || 'global', 'PHASE', `切换动态阶段至 ${PHASE_PRESETS[args.phase].nameZh} (L1=${updated.l1Pct}% / L2=${updated.l2Pct}% / L3=${updated.l3Pct}%)`);
      return { content: [{ type: 'text', text: `Switched dynamic phase to ${args.phase}. Thresholds: L1=${updated.l1Pct}%, L2=${updated.l2Pct}%, L3=${updated.l3Pct}%.` }] };
    }

    const { usage } = readTranscriptUsage(cid);
    const total = usage?.totalTokens || 0;
    const pct = (total / cfg.maxTokens) * 100;
    const meta = queryConversationMeta(cid);
    const title = meta?.title || `Session #${cid.slice(0, 8)}`;
    const analysis = analyzeTranscript(cid, { totalTokensHint: total });
    const activePhase = cfg.autoDetectPhase ? detectTaskPhase(analysis) : cfg.phase;

    if (action === 'checkpoint') {
      const cp = writeCheckpointMarkdown(cid, title, analysis, activePhase);
      return { content: [{ type: 'text', text: `Checkpoint saved to ${cp.path}\n\n${cp.markdown}` }] };
    }
    if (action === 'handoff_brief') {
      const brief = buildHandoffBrief(cid, title, analysis, activePhase, cfg.lang, cfg.maxTokens);
      const guided = buildGuidedCompactCommand(cid, analysis, cfg, activePhase);
      return { content: [{ type: 'text', text: `=== Guided /compact ===\n${guided}\n\n=== Clean Handoff Brief ===\n${brief}` }] };
    }

    const plan = buildDryRunPlan(analysis.blocks, cfg, pct, activePhase);
    const compactPlan = {
      conversationId: cid,
      usedPercent: Math.round(pct * 10) / 10,
      activePhase,
      recommendedTier: plan.targetTier,
      estimatedSavedTokens: plan.totalSaved,
      actions: plan.items
        .filter((x) => x.action === 'MASK' || x.action === 'FOLD' || x.action === 'PINNED')
        .slice(0, 20)
        .map((x) => ({ id: x.id, action: x.action, score: x.score, saved: x.saved, reason: x.reason, title: x.title })),
    };
    return { content: [{ type: 'text', text: JSON.stringify(compactPlan, null, 2) }] };
  }

  if (name === 'context_pilot_save_task_state') {
    const saved = saveTaskState(cid || 'global', {
      goal: args.goal,
      completed: args.completed,
      remaining: args.remaining,
      currentBlocker: args.currentBlocker,
      verification: args.verification,
    });
    if (!saved) {
      return { isError: true, content: [{ type: 'text', text: 'Failed to save task state.' }] };
    }
    const { usage } = readTranscriptUsage(cid);
    const total = usage?.totalTokens || 0;
    const meta = queryConversationMeta(cid);
    const title = meta?.title || `Session #${cid.slice(0, 8)}`;
    const analysis = analyzeTranscript(cid, { totalTokensHint: total });
    const activePhase = cfg.autoDetectPhase ? detectTaskPhase(analysis) : cfg.phase;
    const cp = writeCheckpointMarkdown(cid || 'global', title, analysis, activePhase);
    recordEvent(cid || 'global', 'STATE', `已保存结构化任务进度（已完成 ${saved.completed.length} 项 / 剩余待办 ${saved.remaining.length} 项）`);
    return {
      content: [{
        type: 'text',
        text: `Saved structured task continuity state (${saved.completed.length} completed, ${saved.remaining.length} remaining) and refreshed ${cp.path}.`,
      }],
    };
  }

  return { isError: true, content: [{ type: 'text', text: `Unknown tool: ${name}` }] };
}

function send(msg) {
  process.stdout.write(JSON.stringify(msg) + '\n');
}

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let req;
  try {
    req = JSON.parse(trimmed);
  } catch {
    send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
    return;
  }
  if (!req || typeof req !== 'object' || Array.isArray(req) || typeof req.method !== 'string') {
    send({ jsonrpc: '2.0', id: req?.id ?? null, error: { code: -32600, message: 'Invalid Request' } });
    return;
  }

  const { id, method, params } = req;
  // JSON-RPC 2.0 Notifications omit "id" (id: null still requires a response)
  if (id === undefined) {
    return;
  }

  try {
    if (method === 'initialize') {
      const requested = String(params?.protocolVersion || '');
      const negotiated = SUPPORTED_PROTOCOLS.has(requested) ? requested : '2024-11-05';
      send({
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: negotiated,
          capabilities: { tools: {} },
          serverInfo: SERVER_INFO,
        },
      });
    } else if (method === 'ping') {
      send({ jsonrpc: '2.0', id, result: {} });
    } else if (method === 'tools/list') {
      send({ jsonrpc: '2.0', id, result: { tools: TOOLS } });
    } else if (method === 'tools/call') {
      if (!params || typeof params !== 'object' || typeof params.name !== 'string') {
        send({ jsonrpc: '2.0', id, error: { code: -32602, message: 'Invalid params: tool name is required' } });
        return;
      }
      const result = handleToolCall(params.name, params.arguments ?? {});
      send({ jsonrpc: '2.0', id, result });
    } else if (method === 'resources/list') {
      send({ jsonrpc: '2.0', id, result: { resources: [] } });
    } else if (method === 'prompts/list') {
      send({ jsonrpc: '2.0', id, result: { prompts: [] } });
    } else {
      send({ jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } });
    }
  } catch (err) {
    send({ jsonrpc: '2.0', id, error: { code: -32603, message: err?.message || 'Internal error' } });
  }
});

const shutdown = () => {
  closeDb();
  process.exit(0);
};
rl.on('close', () => { closeDb(); });
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
