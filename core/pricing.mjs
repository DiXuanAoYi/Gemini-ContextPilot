// Reference pricing & KV-Cache savings estimator (USD per 1M tokens)
// Includes separate >200K input/output tiered multipliers, custom overrides, and USD/CNY formatting.
import { lookupModelSpec, normalizeModelBaseId } from './model-registry.mjs';

export const DEFAULT_CNY_RATE = 7.1;

export function normalizePricingKey(rawModel = '', role = '') {
  return normalizeModelBaseId(rawModel, role);
}

export function resolveModelRate(rawModel = '', role = '', customRates = null) {
  const key = normalizePricingKey(rawModel, role);
  if (!key) return null;
  if (customRates && typeof customRates === 'object' && customRates[key]) {
    const cr = customRates[key];
    const mult = Number(cr.cliff200kMultiplier) || 1;
    return {
      model: key,
      input: Number(cr.input) || 0,
      cache: Number(cr.cache) || 0,
      output: Number(cr.output) || 0,
      cliffInputMult: Number(cr.cliffInputMult) || mult,
      cliffOutputMult: Number(cr.cliffOutputMult) || mult,
      cliff200kMultiplier: mult,
    };
  }
  const found = lookupModelSpec(rawModel, role);
  if (!found?.spec?.pricing) return null;
  const p = found.spec.pricing;
  return {
    model: found.baseId,
    input: p.input,
    cache: p.cache,
    output: p.output,
    cliffInputMult: p.cliffInputMult ?? p.cliff200kMultiplier ?? 1,
    cliffOutputMult: p.cliffOutputMult ?? p.cliff200kMultiplier ?? 1,
    cliff200kMultiplier: p.cliff200kMultiplier ?? p.cliffInputMult ?? 1,
  };
}

export function formatMoney(usd, currency = 'CNY', cnyRate = DEFAULT_CNY_RATE) {
  const val = Math.max(0, Number(usd) || 0);
  const isCny = currency === 'CNY';
  const converted = isCny ? val * cnyRate : val;
  const sym = isCny ? '¥' : '$';
  if (converted === 0) return `${sym}0.00`;
  if (converted < 0.01) return `${sym}${converted.toFixed(4)}`;
  return `${sym}${converted.toFixed(2)}`;
}

/**
 * Estimates cumulative session cost and KV-Cache dollar savings across turnHistory.
 * Accounts for >200K tiered input/output rate multipliers when applicable.
 */
export function estimateSessionPricing(
  turnHistory = [],
  { modelFallback = '', currency = 'CNY', cnyRate = DEFAULT_CNY_RATE, customRates = null } = {}
) {
  const list = Array.isArray(turnHistory) ? turnHistory : [];
  let totalCostUsd = 0;
  let cacheSavingsUsd = 0;
  let over200kTurns = 0;
  let pricedTurns = 0;
  let matchedModel = '';

  for (const turn of list) {
    const rate = resolveModelRate(turn.model || modelFallback, turn.role || '', customRates);
    if (!rate) continue;
    matchedModel = rate.model;
    pricedTurns++;

    const inp = Math.max(0, Number(turn.inputTokens) || 0);
    const cr = Math.max(0, Number(turn.cacheReadTokens) || 0);
    const out = Math.max(0, Number(turn.outputTokens) || 0);
    const totalIn = inp + cr;
    const isOver200k = totalIn > 200000 && (rate.cliffInputMult > 1 || rate.cliffOutputMult > 1);
    const inMult = isOver200k ? rate.cliffInputMult : 1;
    const outMult = isOver200k ? rate.cliffOutputMult : 1;
    if (isOver200k) over200kTurns++;

    totalCostUsd += ((inp * rate.input + cr * rate.cache) * inMult + (out * rate.output) * outMult) / 1e6;
    if (cr > 0 && rate.input > rate.cache) {
      cacheSavingsUsd += (cr * (rate.input - rate.cache) * inMult) / 1e6;
    }
  }

  return {
    pricedTurns,
    modelKey: matchedModel,
    over200kTurns,
    totalCostUsd: Math.round(totalCostUsd * 10000) / 10000,
    cacheSavingsUsd: Math.round(cacheSavingsUsd * 10000) / 10000,
    totalCostText: formatMoney(totalCostUsd, currency, cnyRate),
    cacheSavingsText: formatMoney(cacheSavingsUsd, currency, cnyRate),
    currency,
  };
}
