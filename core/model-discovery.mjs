// Dynamic local model discovery for Antigravity cross-model handoff
// Scans local conversations/*.db (with -wal awareness) and brain/*/transcript.jsonl (head/tail sampled + mtime cached)
// to auto-discover all models actually present/used in this Antigravity installation.
import { closeSync, existsSync, openSync, readdirSync, readSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { getBrainDir, getConversationsDir } from './paths.mjs';
import { readNativeConversationDb } from './native-db.mjs';
import { estimateModelHardLimit } from './model-limits.mjs';
import {
  detectModelFamily,
  getUiEffortsForModel,
  normalizeModelBaseId,
} from './model-registry.mjs';

const DISCOVERY_TTL_MS = 60_000;
const TRANSCRIPT_SAMPLE_BYTES = 64 * 1024;
let discoveryCache = { at: 0, models: [] };
const transcriptModelCache = new Map(); // tPath -> { sig, models: string[] }

function formatWindowBadge(baseId) {
  const lim = estimateModelHardLimit(baseId);
  if (!lim) return '';
  if (lim >= 1_000_000) return `${Math.round(lim / 1_000_000)}M`;
  return `${Math.round(lim / 1000)}K`;
}

function formatBaseLabel(baseId) {
  return baseId
    .split('-')
    .filter(Boolean)
    .map((p) => {
      if (/^\d+$/.test(p)) return p;
      if (p === 'gpt') return 'GPT';
      if (p === 'oss') return 'OSS';
      return p[0].toUpperCase() + p.slice(1);
    })
    .join(' ')
    .replace(/(\d+)\s+(\d+)(?=\s|$)/g, '$1.$2');
}

export function parseRawModel(raw) {
  const s = String(raw || '').trim();
  if (!s || s.length > 80) return null;
  const lower = s.toLowerCase();
  // Skip internal orchestrator meta-labels
  if (lower.includes('orchestrator')) return null;

  // Reject any string containing HTML/script metacharacters
  if (/[<>"'`\\]/.test(s)) return null;

  // Extract effort from "(High)" / "(Medium)" / "(XHigh)" / "(Low)" / "(Thinking)" or "-high" suffix
  let effort = '';
  const parenMatch = lower.match(/\((xhigh|high|medium|low|thinking)\)/);
  if (parenMatch) {
    effort = parenMatch[1] === 'thinking' ? 'high' : parenMatch[1];
  } else {
    const suffixMatch = lower.match(/-(xhigh|high|medium|low|thinking)$/);
    if (suffixMatch) {
      effort = suffixMatch[1] === 'thinking' ? 'high' : suffixMatch[1];
    }
  }

  const baseId = normalizeModelBaseId(lower);
  if (!baseId || baseId.length < 3 || /^(pro|flash|flash-lite|same|unknown)$/.test(baseId)) {
    return null;
  }

  return { baseId, effort };
}

function addObservation(map, rawModel, mtimeMs = 0) {
  const parsed = parseRawModel(rawModel);
  if (!parsed) return;
  const { baseId, effort } = parsed;
  let rec = map.get(baseId);
  if (!rec) {
    rec = {
      value: baseId,
      label: formatBaseLabel(baseId),
      family: detectModelFamily(baseId),
      badge: formatWindowBadge(baseId),
      observedEfforts: new Set(),
      lastUsedMs: mtimeMs,
      useCount: 0,
    };
    map.set(baseId, rec);
  }
  if (effort) rec.observedEfforts.add(effort);
  if (mtimeMs > rec.lastUsedMs) rec.lastUsedMs = mtimeMs;
  rec.useCount++;
}

function readHeadAndTailSample(filePath, fileSize) {
  const fd = openSync(filePath, 'r');
  try {
    if (fileSize <= TRANSCRIPT_SAMPLE_BYTES * 2) {
      const buf = Buffer.allocUnsafe(fileSize);
      const n = readSync(fd, buf, 0, fileSize, 0);
      return buf.subarray(0, n).toString('utf-8');
    }
    const headBuf = Buffer.allocUnsafe(TRANSCRIPT_SAMPLE_BYTES);
    const tailBuf = Buffer.allocUnsafe(TRANSCRIPT_SAMPLE_BYTES);
    const hn = readSync(fd, headBuf, 0, TRANSCRIPT_SAMPLE_BYTES, 0);
    const tn = readSync(fd, tailBuf, 0, TRANSCRIPT_SAMPLE_BYTES, fileSize - TRANSCRIPT_SAMPLE_BYTES);
    return headBuf.subarray(0, hn).toString('utf-8') + '\n' + tailBuf.subarray(0, tn).toString('utf-8');
  } finally {
    closeSync(fd);
  }
}

function scanTranscriptModels(map, maxFiles = 50) {
  const brainDir = getBrainDir();
  if (!existsSync(brainDir)) return;
  let dirs = [];
  try {
    for (const ent of readdirSync(brainDir, { withFileTypes: true })) {
      if (!ent.isDirectory() || ent.name === 'tempmediaStorage') continue;
      const tPath = join(brainDir, ent.name, '.system_generated', 'logs', 'transcript.jsonl');
      if (!existsSync(tPath)) continue;
      try {
        const st = statSync(tPath);
        dirs.push({ tPath, mtimeMs: st.mtimeMs, size: st.size });
      } catch {}
    }
  } catch {}

  dirs.sort((a, b) => b.mtimeMs - a.mtimeMs);
  dirs = dirs.slice(0, maxFiles);

  const re = /"model"\s*:\s*"([^"]{3,80})"/g;
  for (const { tPath, mtimeMs, size } of dirs) {
    try {
      const sig = `${Math.floor(mtimeMs)}:${size}`;
      const cached = transcriptModelCache.get(tPath);
      if (cached && cached.sig === sig) {
        for (const raw of cached.models) addObservation(map, raw, mtimeMs);
        continue;
      }
      const text = readHeadAndTailSample(tPath, size);
      let m;
      re.lastIndex = 0;
      const seenInFile = new Set();
      while ((m = re.exec(text)) !== null) {
        if (!seenInFile.has(m[1])) {
          seenInFile.add(m[1]);
          addObservation(map, m[1], mtimeMs);
        }
      }
      if (transcriptModelCache.size > 120) transcriptModelCache.clear();
      transcriptModelCache.set(tPath, { sig, models: [...seenInFile] });
    } catch {}
  }
}

function getDbEffectiveMtime(fullPath) {
  let mtimeMs = 0;
  try {
    mtimeMs = Math.max(mtimeMs, statSync(fullPath).mtimeMs);
  } catch {}
  try {
    const walPath = `${fullPath}-wal`;
    if (existsSync(walPath)) {
      mtimeMs = Math.max(mtimeMs, statSync(walPath).mtimeMs);
    }
  } catch {}
  return mtimeMs;
}

function scanNativeDbModels(map, maxFiles = 60) {
  const convDir = getConversationsDir();
  if (!existsSync(convDir)) return;
  let files = [];
  try {
    for (const name of readdirSync(convDir)) {
      if (!name.endsWith('.db')) continue;
      const full = join(convDir, name);
      const mtimeMs = getDbEffectiveMtime(full);
      if (mtimeMs > 0) {
        files.push({ cid: name.slice(0, -3), mtimeMs });
      }
    }
  } catch {}

  files.sort((a, b) => b.mtimeMs - a.mtimeMs);
  files = files.slice(0, maxFiles);

  for (const { cid, mtimeMs } of files) {
    try {
      const native = readNativeConversationDb(cid);
      if (!native) continue;
      if (native.latestTurn?.model) {
        addObservation(map, native.latestTurn.model, mtimeMs);
      }
      if (Array.isArray(native.turnHistory)) {
        for (const t of native.turnHistory) {
          if (t?.model) addObservation(map, t.model, t.timestampMs || mtimeMs);
        }
      }
    } catch {}
  }
}

export function clearModelDiscoveryCache() {
  discoveryCache = { at: 0, models: [] };
  transcriptModelCache.clear();
}

export function discoverLocalModels({ currentModel = '', force = false } = {}) {
  const now = Date.now();
  let baseList = discoveryCache.models;

  if (force || !baseList.length || (now - discoveryCache.at) > DISCOVERY_TTL_MS) {
    const map = new Map();
    scanNativeDbModels(map, 60);
    scanTranscriptModels(map, 50);

    const familyOrder = { Gemini: 0, Claude: 1, OpenAI: 2, Other: 3 };
    const effortOrder = ['low', 'medium', 'high', 'xhigh'];

    baseList = [...map.values()]
      .map((r) => {
        const known = getUiEffortsForModel(r.value);
        const effortSet = new Set(['auto']);
        if (known) {
          for (const e of known) effortSet.add(e);
        }
        for (const e of r.observedEfforts) effortSet.add(e);
        if (effortSet.size === 1) {
          for (const e of effortOrder) effortSet.add(e);
        }
        const sortedEfforts = ['auto', ...effortOrder.filter((e) => effortSet.has(e))];
        return {
          value: r.value,
          label: r.label,
          family: r.family,
          badge: r.badge,
          efforts: sortedEfforts,
          lastUsedMs: r.lastUsedMs,
          useCount: r.useCount,
        };
      })
      .sort((a, b) => {
        const fa = familyOrder[a.family] ?? 9;
        const fb = familyOrder[b.family] ?? 9;
        if (fa !== fb) return fa - fb;
        if (b.lastUsedMs !== a.lastUsedMs) return b.lastUsedMs - a.lastUsedMs;
        return b.useCount - a.useCount;
      });

    discoveryCache = { at: now, models: baseList };
  }

  if (currentModel) {
    const parsed = parseRawModel(currentModel);
    if (parsed && !baseList.some((m) => m.value === parsed.baseId)) {
      const known = getUiEffortsForModel(parsed.baseId);
      const efforts = known
        ? ['auto', ...known]
        : ['auto', 'low', 'medium', 'high', 'xhigh'];
      return [
        {
          value: parsed.baseId,
          label: formatBaseLabel(parsed.baseId),
          family: detectModelFamily(parsed.baseId),
          badge: formatWindowBadge(parsed.baseId),
          efforts,
          lastUsedMs: now,
          useCount: 1,
        },
        ...baseList,
      ];
    }
  }

  return baseList;
}
