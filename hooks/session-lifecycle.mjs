#!/usr/bin/env node
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  getSessionState,
  updateSessionState,
  claimAutoHandoff,
  inheritSessionMemory,
  inheritRelayState,
  recordEvent,
  recordCompactionHistory,
  pruneArchives,
  closeDb,
} from '../core/archive.mjs';
import { loadConfig, inheritSessionConfig } from '../core/config.mjs';
import { createCleanHandoffConversation, hasLsRpcEnv } from '../core/handoff-rpc.mjs';
import { getDataDir } from '../core/paths.mjs';
import { readTranscriptUsage, analyzeTranscript, queryConversationMeta } from '../core/telemetry.mjs';
import {
  detectTaskPhase,
  writeCheckpointMarkdown,
  buildHandoffBrief,
  resolveHandoffTargetModel,
} from '../core/policy-engine.mjs';

const PRUNE_INTERVAL_MS = 24 * 60 * 60 * 1000;

async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString('utf-8').trim();
}

function maybePruneArchives() {
  try {
    const dir = getDataDir();
    mkdirSync(dir, { recursive: true });
    const stampPath = join(dir, '.last-prune');
    const now = Date.now();
    if (existsSync(stampPath)) {
      const last = Number(readFileSync(stampPath, 'utf-8').trim()) || 0;
      if (now - last < PRUNE_INTERVAL_MS) return;
    }
    writeFileSync(stampPath, String(now));
    pruneArchives();
  } catch {
    // Retention is best-effort
  }
}

async function main() {
  let eventName = '';
  try {
    const raw = await readStdin();
    if (!raw) {
      process.stdout.write('{}\n');
      return;
    }
    const payload = JSON.parse(raw);
    eventName = String(payload.hookEventName || '');
    const cid = String(payload.conversationId || '');
    const transcriptPath = String(payload.transcriptPath || '');

    if (eventName === 'SessionStart' && cid) {
      const cfg = loadConfig(cid);
      if (cfg.benchmarkRole === 'baseline') {
        process.stdout.write('{}\n');
        return;
      }
      getSessionState(cid);
      maybePruneArchives();
      recordEvent(cid, 'INIT', 'ContextPilot 动态上下文引擎已就绪（L0 护盾 + L1/L2/L3 全自动静默保护开启）');
      process.stdout.write('{}\n');
      return;
    }

    if (eventName === 'Stop' && cid) {
      const cfg = loadConfig(cid);
      if (cfg.benchmarkRole === 'baseline') {
        process.stdout.write('{"decision":"stop"}\n');
        return;
      }
      const hookCwd = String(payload.cwd || '').trim();
      const { usage } = readTranscriptUsage(cid, transcriptPath);
      const state = getSessionState(cid);
      const maxTokens = cfg.maxTokens || 200000;
      const totalTokens = usage?.totalTokens || 0;
      const usedPct = maxTokens > 0 ? (totalTokens / maxTokens) * 100 : 0;

      if (usage && (totalTokens > (maxTokens * 0.35) || state.l3_wrap_up_at > 0)) {
        const analysis = analyzeTranscript(cid, { explicitTranscriptPath: transcriptPath, totalTokensHint: totalTokens });
        const phase = cfg.autoDetectPhase ? detectTaskPhase(analysis) : cfg.phase;
        const meta = queryConversationMeta(cid);
        const title = (meta?.title || '').trim() || `Session #${cid.slice(0, 8)}`;
        writeCheckpointMarkdown(cid, title, analysis, phase, { cwd: hookCwd });

        // Safe-Boundary Atomic Handoff: executes cleanly only after the old turn has fully stopped!
        const shouldStopHandoff = Boolean(
          cfg.autoSilent &&
          cfg.l3Enabled &&
          cfg.l3Mode === 'handoff' &&
          !state.handoff_done &&
          !usage.compactedPending &&
          (usage.stepIndex || 0) >= 6 &&
          (state.l3_wrap_up_at > 0 || usedPct >= cfg.l3Pct)
        );
        const retryBlocked = state.l3_rpc_backoff_until && Date.now() < state.l3_rpc_backoff_until;

        if (shouldStopHandoff && hasLsRpcEnv() && !retryBlocked && claimAutoHandoff(cid)) {
          const brief = buildHandoffBrief(cid, title, analysis, phase, cfg.lang, maxTokens, {
            autoRelay: cfg.autoRelay,
            relayDepth: state.relay_depth || 0,
            maxRelayDepth: cfg.maxRelayDepth || 5,
            cwd: hookCwd,
          });
          const projectId = process.env.ANTIGRAVITY_PROJECT_ID || meta?.project_id || '';
          const handoffModel = resolveHandoffTargetModel('same', 'auto', usage.model);
          const created = await createCleanHandoffConversation(brief, { title, projectId, model: handoffModel });

          if (created.ok && created.newConversationId) {
            inheritSessionConfig(cid, created.newConversationId);
            const migratedMem = inheritSessionMemory(cid, created.newConversationId);
            const relayMeta = inheritRelayState(cid, created.newConversationId);
            updateSessionState(cid, {
              handoff_done: 1,
              handoff_new_cid: created.newConversationId,
              handoff_at: Date.now(),
              l3_wrap_up_at: 0,
              l3_rpc_backoff_until: 0,
            });
            const afterTok = Math.round(totalTokens * 0.05);
            const relayNote = cfg.autoRelay ? ` · 自动接力第 ${relayMeta.relayDepth} 棒` : '';
            recordCompactionHistory({
              conversationId: cid,
              tier: 'L3 Safe-Boundary',
              beforeTokens: totalTokens,
              afterTokens: afterTok,
              savedTokens: Math.max(0, totalTokens - afterTok),
              detail: `在 Stop 安全边界原子完成 L3 无损交接（水位 ${Math.round(usedPct)}%${migratedMem > 0 ? `，继承 ${migratedMem} 条锁定记忆` : ''}）${relayNote}`,
              newConversationId: created.newConversationId,
            });
            recordEvent(
              cid,
              'L3',
              `Stop 安全边界已原子完成 L3 无损交接 (${Math.round(usedPct)}%) → 新会话 ${created.newConversationId.slice(0, 8)}${relayNote}`
            );
          } else {
            const backoffUntil = Date.now() + 5 * 60 * 1000;
            if (created.error && created.error !== 'Timeout' && created.error !== 'Invalid JSON response' && created.error !== 'Empty conversation id') {
              updateSessionState(cid, { handoff_done: 0, l3_rpc_backoff_until: backoffUntil });
            } else {
              updateSessionState(cid, { l3_rpc_backoff_until: backoffUntil });
            }
            recordEvent(cid, 'L3', `Stop 安全边界 RPC 异常 (${created.error})，将交由侧边栏空闲兜底交接`);
          }
        }
      }
      process.stdout.write('{"decision":"stop"}\n');
      return;
    }

    process.stdout.write('{}\n');
  } catch {
    process.stdout.write(eventName === 'Stop' ? '{"decision":"stop"}\n' : '{}\n');
  } finally {
    closeDb();
  }
}

main();
