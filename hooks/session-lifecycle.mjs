#!/usr/bin/env node
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { getSessionState, recordEvent, pruneArchives, closeDb } from '../core/archive.mjs';
import { loadConfig } from '../core/config.mjs';
import { getDataDir } from '../core/paths.mjs';
import { readTranscriptUsage, analyzeTranscript, queryConversationMeta } from '../core/telemetry.mjs';
import { detectTaskPhase, writeCheckpointMarkdown } from '../core/policy-engine.mjs';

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
    process.stdout.write(eventName === 'Stop' ? '{"decision":"stop"}\n' : '{}\n');
  } finally {
    closeDb();
  }
}

main();
