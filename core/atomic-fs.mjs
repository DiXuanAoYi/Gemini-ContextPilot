import { mkdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { randomUUID } from 'node:crypto';

const RETRYABLE_WIN_CODES = new Set(['EPERM', 'EBUSY', 'EACCES']);
const SLEEP_BUF = typeof SharedArrayBuffer === 'function' ? new Int32Array(new SharedArrayBuffer(4)) : null;

function syncWaitMs(ms) {
  if (!(ms > 0)) return;
  if (SLEEP_BUF) {
    try {
      Atomics.wait(SLEEP_BUF, 0, 0, ms);
      return;
    } catch {}
  }
  const end = Date.now() + ms;
  while (Date.now() < end) { /* fallback busy wait */ }
}

/**
 * Crash- and concurrency-safe atomic file write.
 * Writes to a unique sibling temp file with `wx`, then atomically renames over target
 * (retrying transient EPERM/EBUSY/EACCES locks on Windows).
 */
export function atomicWriteFile(filePath, content, encoding = 'utf-8') {
  mkdirSync(dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;
  let renamed = false;
  try {
    writeFileSync(tmpPath, content, { encoding, flag: 'wx' });
    const deadline = Date.now() + 1200;
    for (let attempt = 0; ; attempt++) {
      try {
        renameSync(tmpPath, filePath);
        renamed = true;
        break;
      } catch (err) {
        const remaining = deadline - Date.now();
        if (process.platform !== 'win32' || !RETRYABLE_WIN_CODES.has(err?.code) || remaining <= 0) {
          throw err;
        }
        const waitMs = Math.min(remaining, 12 * (attempt + 1) + Math.floor(Math.random() * 15), 120);
        syncWaitMs(waitMs);
      }
    }
  } finally {
    if (!renamed) {
      try { unlinkSync(tmpPath); } catch {}
    }
  }
}

export function atomicWriteJson(filePath, data) {
  atomicWriteFile(filePath, JSON.stringify(data, null, 2) + '\n', 'utf-8');
}
