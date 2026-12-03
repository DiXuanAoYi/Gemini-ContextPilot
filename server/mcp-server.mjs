#!/usr/bin/env node
// Zero-dependency MCP stdio JSON-RPC 2.0 Server for ContextPilot
import { createInterface } from 'node:readline';
import {
  searchArchives,
  getArchiveByRef,
  addMemoryItem,
  listMemoryItems,
  getSessionState,
  recordEvent,
  closeDb,
} from '../core/archive.mjs';
import { loadConfig, saveConfig, PHASE_PRESETS } from '../core/config.mjs';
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

const SERVER_INFO = { name: 'context-pilot', version: '1.0.0' };

const TOOLS = [
  {
    name: 'context_pilot_status',
    description: 'Inspect real-time Antigravity context watermark, KV-Cache hit rate, active dynamic phase, 6-category token breakdown, and L0-L3 compaction state.',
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
    description: 'Losslessly retrieve exact line ranges from a compressed/archived ref# handle stored in SQLite FTS5.',
    inputSchema: {
      type: 'object',
      required: ['ref'],
      properties: {
        ref: { type: 'string', description: 'Archive reference handle, e.g. ref#l0a3f91b' },
        startLine: { type: 'integer', description: '1-based start line (default 1).' },
        endLine: { type: 'integer', description: '1-based inclusive end line (default 200).' },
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
          description: 'Optional phase preset when action is set_phase.',
        },
        conversationId: { type: 'string', description: 'Optional conversation ID.' },
      },
    },
  },
];

// Where the session id came from: 'argument' and 'host-env' are exact; 'latest-guess' is a heuristic and unsafe with parallel sessions.
function resolveCidSource(explicitCid) {
  if (String(explicitCid || '').trim()) return 'argument';
  if (String(process.env.ANTIGRAVITY_CONVERSATION_ID || '').trim()) return 'host-env';
  return 'latest-guess';
}

function resolveCid(explicitCid) {
  return String(explicitCid || process.env.ANTIGRAVITY_CONVERSATION_ID || '').trim() || queryLatestConversationId();
}

function handleToolCall(name, args = {}) {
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
      pricing: estimateSessionPricing(usage?.turnHistory || [], { modelFallback: usage?.model || '', currency: cfg.currency || 'CNY' }),
      cacheAnomaly: detectCacheAnomaly(usage?.turnHistory || []),
      modelLimit: checkCeilingAgainstModel(cfg.maxTokens, { modelName: usage?.model || '', reportedMaxTokens: usage?.reportedMaxTokens ?? null }),
      activePhase,
      phaseLabel: PHASE_PRESETS[activePhase]?.nameZh || activePhase,
      autoSilent: cfg.autoSilent,
      thresholds: { l1Pct: cfg.l1Pct, l2Pct: cfg.l2Pct, l3Pct: cfg.l3Pct },
      categories: analysis.categories,
      totalSavedTokens: state.total_saved_tokens || 0,
      handoffDone: Boolean(state.handoff_done),
      handoffNewConversationId: state.handoff_new_cid || '',
      pinnedMemoryCount: listMemoryItems(cid, 50).length,
      recentArchivesCount: searchArchives('', { conversationId: cid, limit: 50 }).length,
    };
    return {
      content: [{ type: 'text', text: JSON.stringify(summary, null, 2) }],
    };
  }

  if (name === 'context_pilot_search_archive') {
    const rows = searchArchives(args.query || '', {
      // Scope to the current session only when the host told us which one it is; a guessed "latest" session is unreliable.
      conversationId: args.conversationId || String(process.env.ANTIGRAVITY_CONVERSATION_ID || '').trim(),
      limit: args.limit || 10,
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
    const scopedCid = args.conversationId || String(process.env.ANTIGRAVITY_CONVERSATION_ID || '').trim();
    const rec = getArchiveByRef(args.ref, { startLine: args.startLine, endLine: args.endLine, conversationId: scopedCid });
    if (!rec) {
      return { isError: true, content: [{ type: 'text', text: `Archive handle not found${scopedCid ? ' in current session' : ''}: ${args.ref}` }] };
    }
    const header = `# ${rec.ref} · ${rec.title}\n# Lines ${rec.startLine}-${rec.endLine} of ${rec.totalLines} (orig ${rec.origTokens} tok)\n\n`;
    return { content: [{ type: 'text', text: header + rec.content }] };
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

  if (name === 'context_pilot_compact_handoff') {
    const action = args.action || 'dry_run';
    if (action === 'set_phase' && args.phase && PHASE_PRESETS[args.phase]) {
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
  if (!req || typeof req !== 'object' || Array.isArray(req)) {
    send({ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request' } });
    return;
  }

  const { id, method, params } = req;
  // Notifications have no id
  if (id === undefined || id === null) {
    return;
  }

  try {
    if (method === 'initialize') {
      send({
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: params?.protocolVersion || '2024-11-05',
          capabilities: { tools: {} },
          serverInfo: SERVER_INFO,
        },
      });
    } else if (method === 'ping') {
      send({ jsonrpc: '2.0', id, result: {} });
    } else if (method === 'tools/list') {
      send({ jsonrpc: '2.0', id, result: { tools: TOOLS } });
    } else if (method === 'tools/call') {
      const result = handleToolCall(params?.name, params?.arguments || {});
      send({ jsonrpc: '2.0', id, result });
    } else if (method === 'resources/list') {
      send({ jsonrpc: '2.0', id, result: { resources: [] } });
    } else if (method === 'prompts/list') {
      send({ jsonrpc: '2.0', id, result: { prompts: [] } });
    } else {
      send({ jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } });
    }
  } catch (err) {
    send({ jsonrpc: '2.0', id, error: { code: -32000, message: err?.message || 'Internal error' } });
  }
});

rl.on('close', () => {
  closeDb();
});
