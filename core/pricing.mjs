// Reference pricing & KV-Cache savings estimator (USD per 1M tokens, official Antigravity ecosystem rates)
// Includes >200K tiered multiplier awareness and USD/CNY formatting.

export const DEFAULT_CNY_RATE = 7.1;

// Rates in USD per 1,000,000 tokens
const MODEL_RATES = [
  { model: 'gemini-4-neon', input: 3.0, cache: 0.15, output: 15.0, cliff200kMultiplier: 2.0 },
  { model: 'gemini-4-carbon', input: 2.0, cache: 0.10, output: 10.0, cliff200kMultiplier: 2.0 },
  { model: 'gemini-4-argon', input: 2.0, cache: 0.10, output: 10.0, cliff200kMultiplier: 2.0 },
  { model: 'gemini-4-hydrogen', input: 1.5, cache: 0.075, output: 7.5, cliff200kMultiplier: 1.0 },
  { model: 'gemini-3-1-pro', input: 2.0, cache: 0.20, output: 12.0, cliff200kMultiplier: 2.0 },
  { model: 'gemini-3-5-flash', input: 0.30, cache: 0.03, output: 2.50, cliff200kMultiplier: 1.0 },
  { model: 'gemini-3-6-flash', input: 0.30, cache: 0.03, output: 2.50, cliff200kMultiplier: 1.0 },
  { model: 'gemini-3-7-flash', input: 0.30, cache: 0.03, output: 2.50, cliff200kMultiplier: 1.0 },
  { model: 'gemini-3-8-flash', input: 0.30, cache: 0.03, output: 2.50, cliff200kMultiplier: 1.0 },
  { model: 'claude-opus-5-5', input: 4.0, cache: 0.20, output: 20.0, cliff200kMultiplier: 2.0 },
  { model: 'claude-sonnet-5-5', input: 2.0, cache: 0.10, output: 10.0, cliff200kMultiplier: 2.0 },
  { model: 'claude-opus-4-6', input: 5.0, cache: 0.50, output: 25.0, cliff200kMultiplier: 2.0 },
  { model: 'claude-sonnet-4-6', input: 3.0, cache: 0.30, output: 15.0, cliff200kMultiplier: 2.0 },
];

export function normalizePricingKey(rawModel = '', role = '') {
  const raw = String(rawModel || '').trim().toLowerCase();
  if (!raw) return '';
  if (/orchestrator/.test(raw)) {
    if (role === 'execution') return 'gemini-4-hydrogen';
    const claude = raw.match(/claude[\s-]*(opus|sonnet|haiku)[\s-]*(\d+)[.-](\d+)/);
    if (claude) return `claude-${claude[1]}-${claude[2]}-${claude[3]}`;
    if (/neon/.test(raw)) return 'gemini-4-neon';
    if (/argon/.test(raw)) return 'gemini-4-argon';
    if (/hydrogen/.test(raw)) return 'gemini-4-hydrogen';
    return 'gemini-4-carbon';
  }
  return raw
    .replace(/\([^)]*\)/g, '')
    .trim()
    .replace(/[._\s]+/g, '-')
    .replace(/-(?:tiered|xhigh|high|medium|low|preview|thinking)+$/g, '');
}

export function resolveModelRate(rawModel = '', role = '') {
  const key = normalizePricingKey(rawModel, role);
  if (!key) return null;
  let match = MODEL_RATES.find((r) => r.model === key);
  if (!match) {
    for (const r of MODEL_RATES) {
      if (key.startsWith(`${r.model}-`) && (!match || r.model.length > match.model.length)) {
        match = r;
      }
    }
  }
  return match || null;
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
 * Accounts for >200K tiered rate doubling when applicable.
 */
export function estimateSessionPricing(turnHistory = [], { modelFallback = '', currency = 'CNY', cnyRate = DEFAULT_CNY_RATE } = {}) {
  const list = Array.isArray(turnHistory) ? turnHistory : [];
  let totalCostUsd = 0;
  let cacheSavingsUsd = 0;
  let over200kTurns = 0;
  let pricedTurns = 0;
  let matchedModel = '';

  for (const turn of list) {
    const rate = resolveModelRate(turn.model || modelFallback, turn.role || '');
    if (!rate) continue;
    matchedModel = rate.model;
    pricedTurns++;

    const inp = Math.max(0, Number(turn.inputTokens) || 0);
    const cr = Math.max(0, Number(turn.cacheReadTokens) || 0);
    const out = Math.max(0, Number(turn.outputTokens) || 0);
    const totalIn = inp + cr;
    const isOver200k = totalIn > 200000 && rate.cliff200kMultiplier > 1;
    const mult = isOver200k ? rate.cliff200kMultiplier : 1;
    if (isOver200k) over200kTurns++;

    totalCostUsd += ((inp * rate.input + cr * rate.cache + out * rate.output) * mult) / 1e6;
    if (cr > 0 && rate.input > rate.cache) {
      cacheSavingsUsd += (cr * (rate.input - rate.cache) * mult) / 1e6;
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
