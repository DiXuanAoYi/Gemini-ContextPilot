import { existsSync, readFileSync, rmSync } from 'node:fs';
import { atomicWriteJson } from './atomic-fs.mjs';
import { getConfigPath, getSessionConfigPath } from './paths.mjs';

export const PRESET_MAX_TOKENS = [200000, 500000, 1000000];
export const DEFAULT_GLOBAL_MAX_TOKENS = 256000;          // 256K global default baseline
export const DEFAULT_INITIAL_SESSION_MAX_TOKENS = 200000; // 200K initial per-session golden ceiling
export const MIN_MAX_TOKENS = 10000;      // 10K
export const MAX_MAX_TOKENS = 10000000;   // 10M

export function parseTokenCeiling(input) {
  if (typeof input === 'number') {
    if (!Number.isFinite(input) || input <= 0) return null;
    const val = input < 1000 ? Math.round(input * 1000) : Math.round(input);
    return Math.max(MIN_MAX_TOKENS, Math.min(MAX_MAX_TOKENS, val));
  }
  const s = String(input || '').trim().toLowerCase().replace(/[,_\s]/g, '');
  if (!s) return null;
  const m = s.match(/^(\d+(?:\.\d+)?)([km])?$/);
  if (!m) return null;
  const num = Number(m[1]);
  if (!Number.isFinite(num) || num <= 0) return null;
  let val = num;
  if (m[2] === 'm') val = num * 1000000;
  else if (m[2] === 'k') val = num * 1000;
  else if (num < 1000) val = num * 1000; // e.g. user typed "300" meaning 300K
  return Math.max(MIN_MAX_TOKENS, Math.min(MAX_MAX_TOKENS, Math.round(val)));
}

export function formatTokenCap(n) {
  const val = Number(n) || 200000;
  if (val >= 1000000) {
    const m = val / 1000000;
    return `${Number.isInteger(m) ? m : Number(m.toFixed(2))}M`;
  }
  const k = val / 1000;
  return `${Number.isInteger(k) ? k : Number(k.toFixed(1))}K`;
}

export const PHASE_PRESETS = {
  research: {
    id: 'research',
    nameZh: '深度探索',
    nameEn: 'Research',
    descZh: '保留搜索结论与架构图谱，激进折叠大段源码原文',
    descEn: 'Preserve findings & architecture maps; fold large raw files aggressively.',
    l1Pct: 42,
    l2Pct: 66,
    l3Pct: 88,
    keepRecentTurns: 2,
    weights: { system: 80, mcp: 65, chat: 78, files: 46, tools: 40, pinned: 100 },
  },
  coding: {
    id: 'coding',
    nameZh: '核心编码',
    nameEn: 'Coding',
    descZh: '高权保护在编源码与接口契约，强力压缩旧终端测试日志',
    descEn: 'Protect active source edits & contracts; aggressively compress stale logs.',
    l1Pct: 50,
    l2Pct: 72,
    l3Pct: 90,
    keepRecentTurns: 3,
    weights: { system: 85, mcp: 60, chat: 74, files: 82, tools: 36, pinned: 100 },
  },
  debugging: {
    id: 'debugging',
    nameZh: '故障排查',
    nameEn: 'Debugging',
    descZh: '高权保护报错堆栈、失败用例与已排除假设，防止重复踩坑',
    descEn: 'Protect stack traces, failing tests & ruled-out hypotheses.',
    l1Pct: 55,
    l2Pct: 75,
    l3Pct: 92,
    keepRecentTurns: 4,
    weights: { system: 80, mcp: 55, chat: 76, files: 72, tools: 80, pinned: 100 },
  },
  review: {
    id: 'review',
    nameZh: '架构评审',
    nameEn: 'Review',
    descZh: '优先保留 Git Diff 变更、安全边界与规范清单',
    descEn: 'Prioritize diffs, security boundaries & checklist invariants.',
    l1Pct: 46,
    l2Pct: 68,
    l3Pct: 90,
    keepRecentTurns: 3,
    weights: { system: 88, mcp: 60, chat: 78, files: 76, tools: 48, pinned: 100 },
  },
};

export const DEFAULT_CONFIG = {
  lang: 'zh',
  darkTheme: 'obsidian',   // Dark palette when host is dark: 'obsidian' (default carbon black) | 'slate' (classic blue-gray)
  currency: 'CNY',         // Display currency for session cost & cache savings ('CNY' | 'USD')
  scopeToSession: true,    // Default ON: edits apply ONLY to the current conversation (isolated context env)
  maxTokens: DEFAULT_GLOBAL_MAX_TOKENS, // Default 256K global baseline; initial per-session ceiling starts at 200K
  useInitialSessionCap: true, // On first use (until global maxTokens is customized), untouched sessions start at 200K
  warnPercent: 90,
  autoSilent: true,        // User preference #2: full-auto silent L1/L2/L3 execution
  phase: 'coding',
  autoDetectPhase: true,
  l0Enabled: true,         // User preference #3: default ON for verbose dev commands
  l0MinBytes: 2500,        // Archive & compress outputs >= 2.5 KB
  readShield: true,        // Truncate oversized read_file calls BEFORE they enter the context (true compression)
  readShieldMaxLines: 400, // Max lines returned per read_file call when the model asks for more
  l0DedupReads: true,      // Track SHA-256 of read files to warn/dedup unchanged re-reads
  l1Enabled: true,
  l1Pct: 50,
  keepRecentTurns: 3,
  l2Enabled: true,
  l2Pct: 72,
  hysteresisStepPct: 12,   // Avoid KV-Cache thrashing: wait before re-triggering
  cacheAlign: true,
  l3Enabled: true,
  l3Pct: 90,               // L3 auto-handoff trigger percent of active ceiling
  l3Mode: 'in-session',    // 'in-session' (guided /compact, default) | 'handoff' (fresh 0-token chat)
  safeBoundaryHandoff: true, // Two-stage graceful wrap-up at l3Pct -> atomic handoff at Stop hook; hard breaker at l3Pct + hardBufferPct
  hardBufferPct: 8,        // Emergency circuit-breaker buffer above l3Pct (3-15%)
  autoRelay: false,        // Long-task Auto-Relay: fresh 0-token session resumes remaining TODOs automatically
  maxRelayDepth: 5,        // Max consecutive auto-relay hops before pausing for user confirmation (1-10)
  autoSwitchOnHandoff: true,
  benchmarkRole: 'off',    // 'off' | 'baseline' (pure-observation bypass) | 'shielded' (A/B experimental)
  checkUpdates: true,      // Auto-check GitHub Releases (24h cached, read-only)
  cnyRate: 7.1,            // Custom USD->CNY display rate
};

const GLOBAL_ONLY_KEYS = new Set(['lang', 'darkTheme', 'currency', 'scopeToSession', 'useInitialSessionCap', 'checkUpdates', 'cnyRate']);
const ALLOWED_CONFIG_KEYS = new Set(Object.keys(DEFAULT_CONFIG));

function clamp(v, min, max, fallback) {
  const n = Number(v);
  const safeFallback = Math.max(min, Math.min(max, Number(fallback) || min));
  if (!Number.isFinite(n)) return safeFallback;
  return Math.max(min, Math.min(max, n));
}

function pickAllowedKeys(obj) {
  const out = {};
  if (!obj || typeof obj !== 'object') return out;
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined || !ALLOWED_CONFIG_KEYS.has(k)) continue;
    out[k] = v;
  }
  return out;
}

function readJsonSafe(filePath) {
  if (!filePath || !existsSync(filePath)) return {};
  try {
    const parsed = JSON.parse(readFileSync(filePath, 'utf-8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function normalizeConfig(raw) {
  const merged = { ...DEFAULT_CONFIG, ...raw };
  const parsedMax = parseTokenCeiling(merged.maxTokens);
  merged.maxTokens = parsedMax ?? DEFAULT_CONFIG.maxTokens;
  if (!PHASE_PRESETS[merged.phase]) merged.phase = 'coding';
  if (merged.lang !== 'zh' && merged.lang !== 'en') merged.lang = 'zh';
  merged.darkTheme = merged.darkTheme === 'slate' ? 'slate' : 'obsidian';
  merged.currency = merged.currency === 'USD' ? 'USD' : 'CNY';
  merged.scopeToSession = merged.scopeToSession !== false;
  merged.useInitialSessionCap = merged.useInitialSessionCap !== false;
  merged.autoSilent = merged.autoSilent !== false;
  merged.autoDetectPhase = merged.autoDetectPhase !== false;
  merged.l0Enabled = merged.l0Enabled !== false;
  merged.l0MinBytes = clamp(merged.l0MinBytes, 500, 65536, DEFAULT_CONFIG.l0MinBytes);
  merged.readShield = merged.readShield !== false;
  merged.readShieldMaxLines = Math.round(clamp(merged.readShieldMaxLines, 50, 5000, DEFAULT_CONFIG.readShieldMaxLines));
  merged.l0DedupReads = merged.l0DedupReads !== false;
  merged.l1Enabled = merged.l1Enabled !== false;
  merged.l1Pct = clamp(merged.l1Pct, 25, 75, DEFAULT_CONFIG.l1Pct);
  merged.l2Enabled = merged.l2Enabled !== false;
  merged.l2Pct = clamp(merged.l2Pct, Math.min(85, merged.l1Pct + 5), 90, DEFAULT_CONFIG.l2Pct);
  merged.l3Enabled = merged.l3Enabled !== false;
  merged.l3Pct = clamp(merged.l3Pct, Math.min(95, merged.l2Pct + 4), 96, DEFAULT_CONFIG.l3Pct);
  merged.safeBoundaryHandoff = merged.safeBoundaryHandoff !== false;
  merged.hardBufferPct = Math.round(clamp(merged.hardBufferPct, 3, 15, DEFAULT_CONFIG.hardBufferPct));
  merged.l3Mode = merged.l3Mode === 'handoff' ? 'handoff' : 'in-session';
  merged.autoRelay = raw?.autoRelay !== undefined ? raw.autoRelay === true : merged.l3Mode === 'handoff';
  merged.maxRelayDepth = Math.round(clamp(merged.maxRelayDepth, 1, 10, DEFAULT_CONFIG.maxRelayDepth));
  merged.cacheAlign = merged.cacheAlign !== false;
  merged.autoSwitchOnHandoff = merged.autoSwitchOnHandoff !== false;
  merged.checkUpdates = merged.checkUpdates !== false;
  merged.cnyRate = clamp(merged.cnyRate, 1, 50, DEFAULT_CONFIG.cnyRate);
  merged.warnPercent = clamp(merged.warnPercent, 30, 95, DEFAULT_CONFIG.warnPercent);
  merged.hysteresisStepPct = clamp(merged.hysteresisStepPct, 2, 30, DEFAULT_CONFIG.hysteresisStepPct);
  merged.keepRecentTurns = clamp(merged.keepRecentTurns, 1, 10, DEFAULT_CONFIG.keepRecentTurns);
  merged.benchmarkRole = (merged.benchmarkRole === 'baseline' || merged.benchmarkRole === 'shielded')
    ? merged.benchmarkRole
    : 'off';
  return merged;
}

function readSessionOverrideRaw(conversationId = '') {
  const p = getSessionConfigPath(conversationId);
  if (!p) return {};
  return readJsonSafe(p);
}

export function loadGlobalConfig() {
  return normalizeConfig(readJsonSafe(getConfigPath()));
}

function pickSessionVisible(raw) {
  const out = pickAllowedKeys(raw);
  for (const k of GLOBAL_ONLY_KEYS) delete out[k];
  return out;
}

export function loadSessionOverride(conversationId = '') {
  return pickSessionVisible(readSessionOverrideRaw(conversationId));
}

function shouldUseInitialSessionCap(globalCfg, sessionRaw) {
  return (
    globalCfg.scopeToSession !== false &&
    globalCfg.useInitialSessionCap !== false &&
    sessionRaw.maxTokens === undefined &&
    sessionRaw.followGlobalMaxTokens !== true &&
    DEFAULT_INITIAL_SESSION_MAX_TOKENS !== globalCfg.maxTokens
  );
}

export function getSessionOverrideKeys(conversationId = '', globalCfgOpt = null) {
  if (!conversationId) return [];
  const globalCfg = globalCfgOpt || loadGlobalConfig();
  const raw = readSessionOverrideRaw(conversationId);
  const visible = pickSessionVisible(raw);
  const keys = new Set(Object.keys(visible));
  if (shouldUseInitialSessionCap(globalCfg, raw)) {
    keys.add('maxTokens');
  }
  return [...keys];
}

export function hasSessionOverride(conversationId = '', globalCfgOpt = null) {
  return getSessionOverrideKeys(conversationId, globalCfgOpt).length > 0;
}

export function hasSessionCapOverride(conversationId = '', globalCfgOpt = null) {
  if (!conversationId) return false;
  const globalCfg = globalCfgOpt || loadGlobalConfig();
  const effCfg = loadConfig(conversationId, globalCfg);
  return effCfg.maxTokens !== globalCfg.maxTokens;
}

export function loadConfig(conversationId = '', globalCfgOpt = null) {
  const globalCfg = globalCfgOpt || loadGlobalConfig();
  if (!conversationId) return globalCfg;
  const raw = readSessionOverrideRaw(conversationId);
  const sessionVisible = pickSessionVisible(raw);
  const merged = { ...globalCfg, ...sessionVisible };
  if (shouldUseInitialSessionCap(globalCfg, raw)) {
    merged.maxTokens = DEFAULT_INITIAL_SESSION_MAX_TOKENS;
  }
  return normalizeConfig(merged);
}

function applyPatchFields(target, patch, fallbackMaxTokens) {
  const next = { ...target, ...patch };
  // Selecting 'handoff' (无损开新会话) defaults Long-Task Auto-Relay ON unless explicitly set in the same patch
  if (patch.l3Mode === 'handoff' && patch.autoRelay === undefined && target.l3Mode !== 'handoff') {
    next.autoRelay = true;
  }
  if (patch.maxTokens !== undefined) {
    const parsed = parseTokenCeiling(patch.maxTokens);
    if (parsed !== null) next.maxTokens = parsed;
    else if (fallbackMaxTokens !== undefined) next.maxTokens = fallbackMaxTokens;
    else delete next.maxTokens;
  }
  // If phase changed and explicit thresholds weren't sent in patch, apply phase preset thresholds
  if (patch.phase && PHASE_PRESETS[patch.phase] && patch.l1Pct === undefined && patch.l2Pct === undefined && patch.l3Pct === undefined) {
    const preset = PHASE_PRESETS[patch.phase];
    next.l1Pct = preset.l1Pct;
    next.l2Pct = preset.l2Pct;
    next.l3Pct = preset.l3Pct;
    if (patch.keepRecentTurns === undefined) {
      next.keepRecentTurns = preset.keepRecentTurns;
    }
  }
  return next;
}

export function saveConfig(patch = {}, { conversationId = '', scope = '' } = {}) {
  const globalPatch = {};
  const policyPatch = {};
  for (const [k, v] of Object.entries(patch || {})) {
    if (v === undefined || !ALLOWED_CONFIG_KEYS.has(k)) continue;
    if (GLOBAL_ONLY_KEYS.has(k)) globalPatch[k] = v;
    else policyPatch[k] = v;
  }

  const globalPath = getConfigPath();
  let globalCur = normalizeConfig(readJsonSafe(globalPath));

  if (Object.keys(globalPatch).length > 0) {
    globalCur = normalizeConfig({ ...globalCur, ...globalPatch });
    atomicWriteJson(globalPath, globalCur);
  }

  if (Object.keys(policyPatch).length > 0) {
    const sessionPath = getSessionConfigPath(conversationId);
    const effectiveScope =
      scope === 'global' || scope === 'session'
        ? scope
        : (sessionPath && globalCur.scopeToSession ? 'session' : 'global');

    if (effectiveScope === 'session' && sessionPath) {
      const rawOverride = readSessionOverrideRaw(conversationId);
      const curOverride = loadSessionOverride(conversationId);
      const nextOverride = applyPatchFields(curOverride, policyPatch, loadConfig(conversationId).maxTokens);
      for (const k of GLOBAL_ONLY_KEYS) delete nextOverride[k];
      if (rawOverride.followGlobalMaxTokens === true && policyPatch.maxTokens === undefined) {
        nextOverride.followGlobalMaxTokens = true;
      }
      if (policyPatch.maxTokens !== undefined) {
        if (nextOverride.maxTokens === globalCur.maxTokens) {
          delete nextOverride.maxTokens;
          if (globalCur.useInitialSessionCap !== false) {
            nextOverride.followGlobalMaxTokens = true;
          }
        } else {
          delete nextOverride.followGlobalMaxTokens;
        }
      }
      if (Object.keys(nextOverride).length === 0) {
        try { rmSync(sessionPath, { force: true }); } catch {}
      } else {
        atomicWriteJson(sessionPath, nextOverride);
      }
    } else {
      const globalPolicyPatch = { ...policyPatch };
      if (policyPatch.maxTokens !== undefined) {
        globalPolicyPatch.useInitialSessionCap = false;
      }
      const nextGlobal = normalizeConfig(applyPatchFields(globalCur, globalPolicyPatch, globalCur.maxTokens));
      atomicWriteJson(globalPath, nextGlobal);

      // When saving globally from a session that had overrides on these same keys, clear those keys so global change takes effect immediately
      if (sessionPath && existsSync(sessionPath)) {
        const rawOverride = readSessionOverrideRaw(conversationId);
        const curOverride = loadSessionOverride(conversationId);
        const clearKeys = new Set(Object.keys(policyPatch));
        if (policyPatch.phase && PHASE_PRESETS[policyPatch.phase]) {
          clearKeys.add('l1Pct');
          clearKeys.add('l2Pct');
          clearKeys.add('l3Pct');
          clearKeys.add('keepRecentTurns');
        }
        for (const k of clearKeys) delete curOverride[k];
        if (rawOverride.followGlobalMaxTokens === true && nextGlobal.useInitialSessionCap !== false) {
          curOverride.followGlobalMaxTokens = true;
        }
        if (Object.keys(curOverride).length === 0) {
          try { rmSync(sessionPath, { force: true }); } catch {}
        } else {
          atomicWriteJson(sessionPath, curOverride);
        }
      }
    }
  }

  return loadConfig(conversationId);
}

export function resetSessionCap(conversationId = '') {
  const sessionPath = getSessionConfigPath(conversationId);
  if (!sessionPath) return loadConfig(conversationId);
  const globalCfg = loadGlobalConfig();
  const curOverride = loadSessionOverride(conversationId);
  delete curOverride.maxTokens;
  if (globalCfg.useInitialSessionCap !== false && globalCfg.scopeToSession !== false) {
    curOverride.followGlobalMaxTokens = true;
  }
  if (Object.keys(curOverride).length === 0) {
    try { rmSync(sessionPath, { force: true }); } catch {}
  } else {
    atomicWriteJson(sessionPath, curOverride);
  }
  return loadConfig(conversationId);
}

export function resetSessionConfig(conversationId = '') {
  const sessionPath = getSessionConfigPath(conversationId);
  if (sessionPath) {
    const globalCfg = loadGlobalConfig();
    if (globalCfg.useInitialSessionCap !== false && globalCfg.scopeToSession !== false) {
      atomicWriteJson(sessionPath, { followGlobalMaxTokens: true });
    } else if (existsSync(sessionPath)) {
      try { rmSync(sessionPath, { force: true }); } catch {}
    }
  }
  return loadConfig(conversationId);
}

export function inheritSessionConfig(fromCid = '', toCid = '') {
  const srcPath = getSessionConfigPath(fromCid);
  const dstPath = getSessionConfigPath(toCid);
  if (!srcPath || !dstPath || srcPath === dstPath) return false;
  const rawOverride = readSessionOverrideRaw(fromCid);
  const srcOverride = loadSessionOverride(fromCid);
  if (rawOverride.followGlobalMaxTokens === true) {
    srcOverride.followGlobalMaxTokens = true;
  }
  if (Object.keys(srcOverride).length === 0) return false;
  atomicWriteJson(dstPath, srcOverride);
  return true;
}
