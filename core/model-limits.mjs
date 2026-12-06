// Model physical context window detection & ceiling guard
import { lookupModelSpec } from './model-registry.mjs';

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

export function checkCeilingAgainstModel(requestedMaxTokens, { modelName = '', reportedMaxTokens = null } = {}) {
  const req = Number(requestedMaxTokens) || 200000;
  const reported = Number.isSafeInteger(reportedMaxTokens) && reportedMaxTokens >= 10000 ? reportedMaxTokens : null;
  const estimated = estimateModelHardLimit(modelName);
  const hardLimit = reported ?? estimated;
  const source = reported ? 'runtime' : (estimated ? 'model-family' : 'unknown');
  const exceedsHardLimit = Boolean(hardLimit && req > hardLimit);
  return {
    hardLimit,
    source,
    exceedsHardLimit,
    recommendedCeiling: hardLimit ? Math.min(req, hardLimit) : req,
  };
}
