// Unified model metadata registry (Single Source of Truth)
// Consolidates normalization, effort specs, context window hard limits, and reference pricing.

export const MODEL_EFFORT_SUFFIX_RE = /(?:-(?:tiered|xhigh|high|medium|low|preview|thinking))+$/g;
export const SAFE_MODEL_BASE_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export const MODEL_REGISTRY = {
  'gemini-4-neon': {
    family: 'Gemini',
    efforts: ['medium', 'high', 'xhigh'],
    defaultEffort: 'high',
    tier: 'pro',
    hardLimit: 1_000_000,
    pricing: { input: 3.0, cache: 0.15, output: 15.0, cliffInputMult: 2.0, cliffOutputMult: 1.5, cliff200kMultiplier: 2.0 },
  },
  'gemini-4-carbon': {
    family: 'Gemini',
    efforts: ['medium', 'high'],
    defaultEffort: 'high',
    tier: 'pro',
    hardLimit: 1_000_000,
    pricing: { input: 2.0, cache: 0.10, output: 10.0, cliffInputMult: 2.0, cliffOutputMult: 1.5, cliff200kMultiplier: 2.0 },
  },
  'gemini-4-argon': {
    family: 'Gemini',
    efforts: ['low', 'medium', 'high'],
    defaultEffort: 'high',
    tier: 'pro',
    hardLimit: 1_000_000,
    pricing: { input: 2.0, cache: 0.10, output: 10.0, cliffInputMult: 2.0, cliffOutputMult: 1.5, cliff200kMultiplier: 2.0 },
  },
  'gemini-4-hydrogen': {
    family: 'Gemini',
    efforts: ['medium', 'high', 'xhigh'],
    defaultEffort: 'high',
    tier: 'flash',
    hardLimit: 1_000_000,
    pricing: { input: 1.5, cache: 0.075, output: 7.5, cliffInputMult: 1.0, cliffOutputMult: 1.0, cliff200kMultiplier: 1.0 },
  },
  'gemini-3-1-pro': {
    family: 'Gemini',
    efforts: ['high'],
    defaultEffort: 'high',
    tier: 'pro',
    hardLimit: 1_000_000,
    pricing: { input: 2.0, cache: 0.20, output: 12.0, cliffInputMult: 2.0, cliffOutputMult: 1.5, cliff200kMultiplier: 2.0 },
  },
  'gemini-3-5-flash': {
    family: 'Gemini',
    efforts: ['medium'],
    defaultEffort: '',
    tier: 'flash',
    hardLimit: 1_000_000,
    pricing: { input: 0.30, cache: 0.03, output: 2.50, cliffInputMult: 1.0, cliffOutputMult: 1.0, cliff200kMultiplier: 1.0 },
  },
  'gemini-3-6-flash': {
    family: 'Gemini',
    efforts: ['medium'],
    defaultEffort: '',
    tier: 'flash',
    hardLimit: 1_000_000,
    pricing: { input: 0.30, cache: 0.03, output: 2.50, cliffInputMult: 1.0, cliffOutputMult: 1.0, cliff200kMultiplier: 1.0 },
  },
  'gemini-3-7-flash': {
    family: 'Gemini',
    efforts: ['medium'],
    defaultEffort: '',
    tier: 'flash',
    hardLimit: 1_000_000,
    pricing: { input: 0.30, cache: 0.03, output: 2.50, cliffInputMult: 1.0, cliffOutputMult: 1.0, cliff200kMultiplier: 1.0 },
  },
  'gemini-3-8-flash': {
    family: 'Gemini',
    efforts: ['medium'],
    defaultEffort: '',
    tier: 'flash',
    hardLimit: 1_000_000,
    pricing: { input: 0.30, cache: 0.03, output: 2.50, cliffInputMult: 1.0, cliffOutputMult: 1.0, cliff200kMultiplier: 1.0 },
  },
  'claude-opus-5-5': {
    family: 'Claude',
    efforts: ['medium', 'high'],
    defaultEffort: 'medium',
    tier: 'pro',
    hardLimit: 200_000,
    pricing: { input: 4.0, cache: 0.20, output: 20.0, cliffInputMult: 2.0, cliffOutputMult: 1.5, cliff200kMultiplier: 2.0 },
  },
  'claude-sonnet-5-5': {
    family: 'Claude',
    efforts: ['medium', 'high'],
    defaultEffort: 'medium',
    tier: 'pro',
    hardLimit: 200_000,
    pricing: { input: 2.0, cache: 0.10, output: 10.0, cliffInputMult: 2.0, cliffOutputMult: 1.5, cliff200kMultiplier: 2.0 },
  },
  'claude-opus-4-6': {
    family: 'Claude',
    efforts: ['thinking'],
    defaultEffort: 'thinking',
    tier: 'pro',
    hardLimit: 200_000,
    pricing: { input: 5.0, cache: 0.50, output: 25.0, cliffInputMult: 2.0, cliffOutputMult: 1.5, cliff200kMultiplier: 2.0 },
  },
  'claude-sonnet-4-6': {
    family: 'Claude',
    efforts: ['thinking'],
    defaultEffort: 'thinking',
    tier: 'pro',
    hardLimit: 200_000,
    pricing: { input: 3.0, cache: 0.30, output: 15.0, cliffInputMult: 2.0, cliffOutputMult: 1.5, cliff200kMultiplier: 2.0 },
  },
  'gpt-5-4': {
    family: 'OpenAI',
    efforts: ['low', 'medium', 'high', 'xhigh'],
    defaultEffort: 'medium',
    tier: 'pro',
    hardLimit: 1_000_000,
    pricing: { input: 2.5, cache: 0.25, output: 15.0, cliffInputMult: 2.0, cliffOutputMult: 1.5, cliff200kMultiplier: 2.0 },
  },
  'gpt-5': {
    family: 'OpenAI',
    efforts: ['low', 'medium', 'high'],
    defaultEffort: 'medium',
    tier: 'pro',
    hardLimit: 400_000,
    pricing: { input: 1.25, cache: 0.125, output: 10.0, cliffInputMult: 1.0, cliffOutputMult: 1.0, cliff200kMultiplier: 1.0 },
  },
  'gpt-4-1': {
    family: 'OpenAI',
    efforts: ['medium'],
    defaultEffort: '',
    tier: 'pro',
    hardLimit: 1_000_000,
    pricing: { input: 2.0, cache: 0.50, output: 8.0, cliffInputMult: 1.0, cliffOutputMult: 1.0, cliff200kMultiplier: 1.0 },
  },
  'gpt-4o': {
    family: 'OpenAI',
    efforts: ['medium'],
    defaultEffort: '',
    tier: 'pro',
    hardLimit: 128_000,
    pricing: { input: 2.5, cache: 1.25, output: 10.0, cliffInputMult: 1.0, cliffOutputMult: 1.0, cliff200kMultiplier: 1.0 },
  },
  'gpt-oss-120b': {
    family: 'OpenAI',
    efforts: ['low', 'medium', 'high'],
    defaultEffort: 'medium',
    tier: 'flash',
    hardLimit: 128_000,
    pricing: { input: 0.25, cache: 0.05, output: 1.0, cliffInputMult: 1.0, cliffOutputMult: 1.0, cliff200kMultiplier: 1.0 },
  },
  'deepseek-r1': {
    family: 'Other',
    efforts: ['high'],
    defaultEffort: '',
    tier: 'pro',
    hardLimit: 128_000,
    pricing: { input: 0.55, cache: 0.14, output: 2.19, cliffInputMult: 1.0, cliffOutputMult: 1.0, cliff200kMultiplier: 1.0 },
  },
  'deepseek-v3': {
    family: 'Other',
    efforts: ['medium'],
    defaultEffort: '',
    tier: 'flash',
    hardLimit: 128_000,
    pricing: { input: 0.27, cache: 0.07, output: 1.10, cliffInputMult: 1.0, cliffOutputMult: 1.0, cliff200kMultiplier: 1.0 },
  },
};

export function stripModelEffortSuffixes(str = '') {
  return String(str || '').replace(MODEL_EFFORT_SUFFIX_RE, '');
}

export function normalizeModelBaseId(rawModel = '', role = '') {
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
  const stripped = raw
    .split('::').at(-1)
    .split('/').at(-1)
    .replace(/\([^)]*\)/g, '')
    .trim()
    .replace(/[._\s]+/g, '-');

  // Strict whitelist: reject strings with HTML/script characters or weird symbols
  if (!/^[a-z0-9-]+$/.test(stripped)) return '';

  const baseId = stripModelEffortSuffixes(stripped)
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');

  return SAFE_MODEL_BASE_RE.test(baseId) ? baseId : '';
}

export function lookupModelSpec(rawModel = '', role = '') {
  const baseId = normalizeModelBaseId(rawModel, role);
  if (!baseId) return null;
  if (MODEL_REGISTRY[baseId]) return { baseId, spec: MODEL_REGISTRY[baseId] };
  let bestKey = '';
  for (const key of Object.keys(MODEL_REGISTRY)) {
    if (baseId.startsWith(`${key}-`) && key.length > bestKey.length) {
      bestKey = key;
    }
  }
  return bestKey ? { baseId: bestKey, spec: MODEL_REGISTRY[bestKey] } : null;
}

export function detectModelFamily(baseId = '') {
  const s = String(baseId || '').toLowerCase();
  if (MODEL_REGISTRY[s]?.family) return MODEL_REGISTRY[s].family;
  if (s.startsWith('gemini')) return 'Gemini';
  if (s.startsWith('claude')) return 'Claude';
  if (/^(?:gpt|o1|o3|o4)/.test(s)) return 'OpenAI';
  return 'Other';
}

export function getUiEffortsForModel(baseId = '') {
  const spec = MODEL_REGISTRY[baseId];
  if (!spec) return null;
  // Map internal 'thinking' effort to UI 'high' while keeping handoff mapping consistent
  return [...new Set(spec.efforts.map((e) => (e === 'thinking' ? 'high' : e)))];
}
