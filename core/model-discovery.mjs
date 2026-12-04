// Dynamic local model discovery for Antigravity cross-model handoff
// Scans local conversations/*.db and brain/*/transcript.jsonl (with 60s TTL cache)
// to auto-discover all models actually present/used in this Antigravity installation.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { BRAIN_DIR, CONVERSATIONS_DIR } from './paths.mjs';
import { readNativeConversationDb } from './native-db.mjs';
import { estimateModelHardLimit } from './model-limits.mjs';

const DISCOVERY_TTL_MS = 60_000;
let discoveryCache = { at: 0, models: [] };

const KNOWN_FAMILY_EFFORTS = {
  'gemini-4-neon':     ['medium', 'high', 'xhigh'],
  'gemini-4-carbon':   ['medium', 'high'],
  'gemini-4-argon':    ['low', 'medium', 'high'],
  'gemini-4-hydrogen': ['medium', 'high', 'xhigh'],
  'claude-opus-5-5':   ['medium', 'high'],
  'claude-sonnet-5-5': ['medium', 'high'],
  'claude-opus-4-6':   ['high'],
  'claude-sonnet-4-6': ['high'],
  'gemini-3-1-pro':    ['high'],
  'gemini-3-8-flash':  ['medium'],
};

function formatWindowBadge(baseId) {
  const lim = estimateModelHardLimit(baseId);
  if (!lim) return '';
  if (lim >= 1_000_000) return `${Math.round(lim / 1_000_000)}M`;
  return `${Math.round(lim / 1000)}K`;
}

function detectFamily(baseId) {
  const s = baseId.toLowerCase();
  if (s.startsWith('gemini')) return 'Gemini';
  if (s.startsWith('claude')) return 'Claude';
  if (/^(?:gpt|o1|o3|o4)/.test(s)) return 'OpenAI';
  return 'Other';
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

function parseRawModel(raw) {
  const s = String(raw || '').trim();
  if (!s) return null;
  const lower = s.toLowerCase();
  // Skip internal orchestrator meta-labels
  if (lower.includes('orchestrator')) return null;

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

  const baseId = lower
    .replace(/\([^)]*\)/g, '')
    .trim()
    .replace(/[._\s]+/g, '-')
    .replace(/-(?:tiered|xhigh|high|medium|low|preview|thinking)+$/g, '')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');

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
      family: detectFamily(baseId),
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

function scanTranscriptModels(map, maxFiles = 50) {
  if (!existsSync(BRAIN_DIR)) return;
  let dirs = [];
  try {
    for (const ent of readdirSync(BRAIN_DIR, { withFileTypes: true })) {
      if (!ent.isDirectory() || ent.name === 'tempmediaStorage') continue;
      const tPath = join(BRAIN_DIR, ent.name, '.system_generated', 'logs', 'transcript.jsonl');
      if (!existsSync(tPath)) continue;
      try {
        const st = statSync(tPath);
        dirs.push({ tPath, mtimeMs: st.mtimeMs });
      } catch {}
    }
  } catch {}

  dirs.sort((a, b) => b.mtimeMs - a.mtimeMs);
  dirs = dirs.slice(0, maxFiles);

  const re = /"model"\s*:\s*"([^"]{3,80})"/g;
  for (const { tPath, mtimeMs } of dirs) {
    try {
      const text = readFileSync(tPath, 'utf-8');
      let m;
      re.lastIndex = 0;
      const seenInFile = new Set();
      while ((m = re.exec(text)) !== null) {
        if (!seenInFile.has(m[1])) {
          seenInFile.add(m[1]);
          addObservation(map, m[1], mtimeMs);
        }
      }
    } catch {}
  }
}

function scanNativeDbModels(map, maxFiles = 60) {
  if (!existsSync(CONVERSATIONS_DIR)) return;
  let files = [];
  try {
    for (const name of readdirSync(CONVERSATIONS_DIR)) {
      if (!name.endsWith('.db')) continue;
      const full = join(CONVERSATIONS_DIR, name);
      try {
        const st = statSync(full);
        files.push({ cid: name.slice(0, -3), mtimeMs: st.mtimeMs });
      } catch {}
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
        const known = KNOWN_FAMILY_EFFORTS[r.value];
        const effortSet = new Set(['auto']);
        if (known) {
          for (const e of known) effortSet.add(e);
        }
        for (const e of r.observedEfforts) effortSet.add(e);
        // If neither known nor observed had explicit effort tags, allow standard levels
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

  // Ensure the active conversation's current model is always included even before cache expires
  if (currentModel) {
    const parsed = parseRawModel(currentModel);
    if (parsed && !baseList.some((m) => m.value === parsed.baseId)) {
      const known = KNOWN_FAMILY_EFFORTS[parsed.baseId];
      const efforts = known
        ? ['auto', ...known]
        : ['auto', 'low', 'medium', 'high', 'xhigh'];
      return [
        {
          value: parsed.baseId,
          label: formatBaseLabel(parsed.baseId),
          family: detectFamily(parsed.baseId),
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
