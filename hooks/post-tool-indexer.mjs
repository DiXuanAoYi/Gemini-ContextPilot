#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { platform } from 'node:os';
import { resolve } from 'node:path';
import { loadConfig } from '../core/config.mjs';
import { recordFileRead, recordEvent, closeDb } from '../core/archive.mjs';

async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString('utf-8').trim();
}

function normalizePathKey(p) {
  const abs = resolve(p);
  return platform() === 'win32' ? abs.toLowerCase() : abs;
}

async function main() {
  try {
    const raw = await readStdin();
    if (!raw) {
      process.stdout.write('{}\n');
      return;
    }
    const payload = JSON.parse(raw);
    const cid = String(payload.conversationId || 'global');
    const cfg = loadConfig(cid);
    if (cfg.benchmarkRole === 'baseline') {
      process.stdout.write('{}\n');
      return;
    }
    const stepIdx = Number(payload.stepIdx || 0);
    const toolName = String(payload.toolCall?.name || '').toLowerCase();
    const args = payload.toolCall?.args || {};

    if (toolName === 'read_file' || toolName === 'view_file' || toolName === 'write_file' || toolName === 'edit_file') {
      const filePath = String(args.Path || args.AbsolutePath || args.TargetFile || '');
      const isRead = toolName === 'read_file' || toolName === 'view_file';
      const isRangedRead = isRead && Boolean(args.StartLine || args.EndLine || args.ByteOffset);

      if (filePath && existsSync(filePath) && !isRangedRead) {
        const st = statSync(filePath);
        if (st.isFile() && st.size <= 2 * 1024 * 1024) {
          const sha = createHash('sha256').update(readFileSync(filePath)).digest('hex');
          const keyPath = normalizePathKey(filePath);
          const rec = recordFileRead(cid, keyPath, sha, st.size, stepIdx);
          if (!isRead && !payload.error) {
            recordEvent(cid, 'FILE', `已更新活跃文件指纹: ${filePath.split(/[\\/]/).pop()}`);
          } else if (isRead && !payload.error && cfg.l0Enabled && cfg.l0DedupReads && rec.unchanged && rec.readCount >= 2) {
            recordEvent(cid, 'DEDUP', `重复全量读取未变文件 (${rec.readCount}x): ${filePath.split(/[\\/]/).pop()}`);
          }
        }
      }
    }

    process.stdout.write('{}\n');
  } catch {
    process.stdout.write('{}\n');
  } finally {
    closeDb();
  }
}

main();
