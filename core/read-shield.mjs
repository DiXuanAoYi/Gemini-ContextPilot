import { createHash } from 'node:crypto';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { extname, join } from 'node:path';
import { estimateTokens, getFileReadRecord } from './archive.mjs';
import { getDataDir } from './paths.mjs';

// One-shot per-session notice: the host only tells the model "arguments were changed", so we explain the rule once.
function noticeFiles(cid) {
  const safe = String(cid || '').replace(/[^a-zA-Z0-9_-]/g, '');
  if (!safe) return null;
  const dir = join(getDataDir(), 'read-shield');
  mkdirSync(dir, { recursive: true });
  return { pending: join(dir, `${safe}.pending`), notified: join(dir, `${safe}.notified`) };
}

export function markReadShieldTriggered(cid) {
  const f = noticeFiles(cid);
  if (!f || existsSync(f.notified)) return;
  writeFileSync(f.pending, String(Date.now()));
}

// Returns true exactly once per session after the shield first truncated a read.
export function consumeReadShieldNotice(cid) {
  const f = noticeFiles(cid);
  if (!f || !existsSync(f.pending) || existsSync(f.notified)) return false;
  writeFileSync(f.notified, String(Date.now()));
  try { rmSync(f.pending, { force: true }); } catch {}
  return true;
}

const BINARY_EXT = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.ico', '.pdf', '.zip', '.gz', '.tar', '.7z',
  '.exe', '.dll', '.so', '.dylib', '.wasm', '.mp3', '.mp4', '.mov', '.avi', '.woff', '.woff2', '.ttf', '.db', '.sqlite',
]);
const MAX_FILE_BYTES = 20 * 1024 * 1024;

function looksBinary(path) {
  let fd = null;
  try {
    fd = openSync(path, 'r');
    const buf = Buffer.alloc(4096);
    const n = readSync(fd, buf, 0, 4096, 0);
    for (let i = 0; i < n; i++) if (buf[i] === 0) return true;
    return false;
  } catch {
    return true;
  } finally {
    if (fd !== null) { try { closeSync(fd); } catch {} }
  }
}

function toInt(v) {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

/**
 * Pure planner for the Read Shield. Returns null when the read should pass untouched,
 * otherwise { overwrite, reason, totalLines, shownStart, shownEnd, savedTokens }.
 * Explicit, reasonably sized ranges are never modified.
 */
export function planReadShield(args = {}, { maxLines = 400 } = {}) {
  const path = String(args.Path || args.AbsolutePath || '');
  if (!path || !existsSync(path)) return null;
  if (BINARY_EXT.has(extname(path).toLowerCase())) return null;

  let st;
  try { st = statSync(path); } catch { return null; }
  if (!st.isFile() || st.size === 0 || st.size > MAX_FILE_BYTES) return null;
  if (looksBinary(path)) return null;

  let text;
  try { text = readFileSync(path, 'utf-8'); } catch { return null; }
  const lines = text.split('\n');
  const totalLines = lines.length;

  const start = toInt(args.StartLine) || 1;
  const end = toInt(args.EndLine) || totalLines;
  const effectiveEnd = Math.min(end, totalLines);
  if (effectiveEnd - start + 1 <= maxLines) return null;

  const shownEnd = start + maxLines - 1;
  const cut = lines.slice(shownEnd, effectiveEnd).join('\n');
  const savedTokens = cut.length > 64000 ? Math.max(1, Math.round(Buffer.byteLength(cut) / 3.8)) : estimateTokens(cut);
  const overwrite = { StartLine: start, EndLine: shownEnd };
  const reason =
    `[ContextPilot ReadShield] ${path} has ${totalLines} lines; this read was limited to lines ${start}-${shownEnd}. ` +
    `Use StartLine/EndLine (<=${maxLines} lines per call) to read the rest, or search first (grep) instead of reading whole files.`;
  return { overwrite, reason, totalLines, shownStart: start, shownEnd, savedTokens };
}

/**
 * Pre-context duplicate full-read shield:
 * If the exact same file (matching SHA-256) was already read in this session and the model
 * requests an unranged re-read — or a huge range starting from line 1 (>= 250 lines / full file) —
 * clamp to `maxDupLines` (default 30) BEFORE entering context.
 * Targeted small ranges or mid-file ranges (StartLine > 1) are never touched.
 */
export function planDuplicateReadShield(cid, args = {}, { maxDupLines = 30 } = {}) {
  const path = String(args.Path || args.AbsolutePath || '');
  if (!cid || !path || !existsSync(path)) return null;
  if (BINARY_EXT.has(extname(path).toLowerCase())) return null;

  const reqStart = toInt(args.StartLine);
  const reqEnd = toInt(args.EndLine);
  const hasExplicitRange = reqStart > 0 || reqEnd > 0;
  // Never interfere with mid-file lookups or small targeted ranges
  if (hasExplicitRange) {
    if (reqStart > 1) return null;
    if (reqEnd > 0 && reqEnd - (reqStart || 1) + 1 < 250) return null;
  }

  const prev = getFileReadRecord(cid, path);
  if (!prev || !prev.sha256) return null;

  let st;
  try { st = statSync(path); } catch { return null; }
  if (!st.isFile() || st.size === 0 || st.size > MAX_FILE_BYTES) return null;
  if (prev.bytes > 0 && st.size !== prev.bytes) return null;
  if (looksBinary(path)) return null;

  let buf;
  try { buf = readFileSync(path); } catch { return null; }
  const curSha = createHash('sha256').update(buf).digest('hex');
  if (curSha !== prev.sha256) return null;

  const lines = buf.toString('utf-8').split('\n');
  if (lines.length <= maxDupLines) return null;

  const cut = lines.slice(maxDupLines).join('\n');
  const savedTokens = cut.length > 64000 ? Math.max(1, Math.round(Buffer.byteLength(cut) / 3.8)) : estimateTokens(cut);
  return {
    overwrite: { StartLine: 1, EndLine: maxDupLines },
    totalLines: lines.length,
    shownStart: 1,
    shownEnd: maxDupLines,
    savedTokens,
    readCount: (prev.read_count || 1) + 1,
    reason: `[ContextPilot DedupShield] ${path} is unchanged since read #${prev.read_count || 1} (same SHA-256); limited duplicate full read to lines 1-${maxDupLines}. Pass explicit StartLine/EndLine (<250 lines) to inspect specific sections.`,
  };
}
