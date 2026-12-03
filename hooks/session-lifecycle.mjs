#!/usr/bin/env node
import { getSessionState, recordEvent, pruneArchives, closeDb } from '../core/archive.mjs';
import { loadConfig } from '../core/config.mjs';
import { readTranscriptUsage, analyzeTranscript, queryConversationMeta } from '../core/telemetry.mjs';
import { detectTaskPhase, writeCheckpointMarkdown } from '../core/policy-engine.mjs';

async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString('utf-8').trim();
}

async function main() {
  try {
    const raw = await readStdin();
    if (!raw) {
      process.stdout.write('{}\n');
      return;
    }
    const payload = JSON.parse(raw);
    const eventName = String(payload.hookEventName || '');
    const cid = String(payload.conversationId || '');
    const transcriptPath = String(payload.transcriptPath || '');

    if (eventName === 'SessionStart' && cid) {
      const cfg = loadConfig(cid);
      if (cfg.benchmarkRole === 'baseline') {
        process.stdout.write('{}\n');
        return;
      }
      getSessionState(cid);
      try { pruneArchives(); } catch { /* retention is best-effort */ }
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
      const { usage } = readTranscriptUsage(cid, transcriptPath);
      if (usage && usage.totalTokens > (cfg.maxTokens * 0.35)) {
        const analysis = analyzeTranscript(cid, { explicitTranscriptPath: transcriptPath, totalTokensHint: usage.totalTokens });
        const phase = cfg.autoDetectPhase ? detectTaskPhase(analysis) : cfg.phase;
        const meta = queryConversationMeta(cid);
        const title = (meta?.title || '').trim() || `Session #${cid.slice(0, 8)}`;
        writeCheckpointMarkdown(cid, title, analysis, phase);
      }
      process.stdout.write('{"decision":"stop"}\n');
      return;
    }

    process.stdout.write('{}\n');
  } catch {
    process.stdout.write('{}\n');
  } finally {
    closeDb();
  }
}

main();
