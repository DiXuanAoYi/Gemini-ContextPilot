// Model physical context window & Antigravity host ceiling guard
import { lookupModelSpec } from './model-registry.mjs';

// Antigravity currently enforces a 512K host context limit (practical cycle ceiling: 500K).
// Automatically expands when runtime telemetry (reportedMaxTokens) or CONTEXT_PILOT_HOST_MAX_TOKENS
// reports a higher limit in future Antigravity releases.
export const DEFAULT_HOST_MAX_TOKENS = 512_000;
export const DEFAULT_HOST_PRACTICAL_CAP = 500_000;

export function getHostMaxTokens() {
  const raw = Number(process.env.CONTEXT_PILOT_HOST_MAX_TOKENS);
  if (Number.isSafeInteger(raw) && raw >= 10_000 && raw <= 10_000_000) return raw;
  return DEFAULT_HOST_MAX_TOKENS;
}

export function toPracticalCycleCap(limit) {
  const v = Number(limit);
  if (!Number.isFinite(v) || v < 10_000) return DEFAULT_HOST_PRACTICAL_CAP;
  if (v > 500_000 && v <= 525_000) return 500_000;     // 512K host limit -> neat 500K practical cap
  if (v > 1_000_000 && v <= 1_060_000) return 1_000_000; // 1 MiB -> neat 1M
  if (v > 2_000_000 && v <= 2_120_000) return 2_000_000; // 2 MiB -> neat 2M
  return Math.round(v);
}

export function estimateModelHardLimit(model = '') {
  const found = lookupModelSpec(model);
  if (found?.spec?.hardLimit) return found.spec.hardLimit;
  const id = String(model || '').trim().toLowerCase().split('::').at(-1).split('/').at(-1);
  if (!id) return null;
  if (/(?:gemini[\s-]*(?:2|3|4)|gpt-6|gpt-5[.-]4|gpt-4[.-]1)/.test(id)) return 1_000_000;
  if (/gpt-5(?=$|[-_.\s])/.test(id)) return 400_000;
  if (/(?:claude|o3|o4|glm-5|qwen3|kimi)/.test(id)) return 200_000;
  if (/(?:gpt-4o|deepseek|glm|qwen\d*|minimax)/.test(id)) return 128_000;
  return null;
}

export function checkCeilingAgainstModel(
  requestedMaxTokens,
  { modelName = '', reportedMaxTokens = null, hostMaxTokens = null } = {}
) {
  const req = Number(requestedMaxTokens) || 200_000;
  const reported = Number.isSafeInteger(reportedMaxTokens) && reportedMaxTokens >= 10_000 ? reportedMaxTokens : null;
  const modelHardLimit = estimateModelHardLimit(modelName);
  const hostLimit = Number.isSafeInteger(hostMaxTokens) && hostMaxTokens >= 10_000 ? hostMaxTokens : getHostMaxTokens();

  let hardLimit;
  let source;
  let hostExpanded = false;

  if (reported !== null) {
    // Trust runtime telemetry directly: when Antigravity raises its host limit in the future
    // (e.g. from 512K to 1M/2M), reportedMaxTokens unlocks higher tiers automatically.
    hardLimit = reported;
    source = 'runtime';
    hostExpanded = reported > DEFAULT_HOST_MAX_TOKENS;
  } else if (modelHardLimit !== null) {
    hardLimit = Math.min(modelHardLimit, hostLimit);
    source = modelHardLimit > hostLimit ? 'host-cap' : 'model-family';
    hostExpanded = hostLimit > DEFAULT_HOST_MAX_TOKENS;
  } else {
    hardLimit = hostLimit;
    source = 'host-default';
    hostExpanded = hostLimit > DEFAULT_HOST_MAX_TOKENS;
  }

  const practicalCycleCap = toPracticalCycleCap(hardLimit);
  const exceedsHardLimit = Boolean(hardLimit && req > hardLimit);
  return {
    hardLimit,
    modelHardLimit,
    hostLimit,
    practicalCycleCap,
    hostExpanded,
    source,
    exceedsHardLimit,
    recommendedCeiling: hardLimit ? Math.min(req, practicalCycleCap) : req,
  };
}
