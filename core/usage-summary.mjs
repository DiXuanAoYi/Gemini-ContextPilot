// Lightweight local multi-session usage aggregator (Last 7 Days + Daily 7D Series + A/B Comparison)
// Scans recent native conversations/*.db files (read-only, cached for 45s) + pricing, cache savings & Scheme A/B/C breakdowns.
import { existsSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { getConversationsDir } from './paths.mjs';
import { readNativeConversationDb } from './native-db.mjs';
import { estimateSessionPricing, formatMoney } from './pricing.mjs';
import { getDb } from './archive.mjs';
import { loadConfig, loadGlobalConfig } from './config.mjs';
import { queryConversationMetaBatch } from './telemetry.mjs';

let cachedSummary = null;
let cachedAt = 0;
let cachedKey = '';

export function invalidateUsageSummaryCache() {
  cachedSummary = null;
  cachedAt = 0;
  cachedKey = '';
}

function localDateKey(ms) {
  const d = new Date(ms);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function emptyBucket(currency) {
  return {
    sessions: 0,
    turns: 0,
    compactions: 0,
    overWarnTurns: 0,
    totalInputTokens: 0,
    totalCacheReadTokens: 0,
    totalOutputTokens: 0,
    equivTokens: 0,
    energyPerTurnK: 0,
    sumContextTokens: 0,
    avgContextK: 0,
    peakContextK: 0,
    avgCacheRatio: 0,
    totalCostUsd: 0,
    cacheSavingsUsd: 0,
    totalCostText: formatMoney(0, currency),
    cacheSavingsText: formatMoney(0, currency),
    topModel: '',
  };
}

function turnEquivTokens(t) {
  const inp = Number(t?.inputTokens || 0);
  const cache = Number(t?.cacheReadTokens || 0);
  const out = Number(t?.outputTokens || 0);
  return inp + cache * 0.1 + out * 5;
}

function normalizeSchemeC(nativeCats, fallbackTotal = 0) {
  const raw = {
    tools: Math.max(0, Number(nativeCats?.tools || 0)),
    files: Math.max(0, Number(nativeCats?.files || 0)),
    chat: Math.max(0, Number(nativeCats?.chat || 0)),
    system: Math.max(
      0,
      Number(nativeCats?.system || 0) +
      Number(nativeCats?.mcp || 0) +
      Number(nativeCats?.pinned || 0) +
      Number(nativeCats?.other || 0)
    ),
  };
  let sum = raw.tools + raw.files + raw.chat + raw.system;
  if (sum <= 0 && fallbackTotal > 0) {
    raw.chat = Math.round(fallbackTotal * 0.45);
    raw.tools = Math.round(fallbackTotal * 0.25);
    raw.files = Math.round(fallbackTotal * 0.15);
    raw.system = Math.max(0, fallbackTotal - raw.chat - raw.tools - raw.files);
    sum = fallbackTotal;
  }
  const pct = (v) => (sum > 0 ? Math.round((v / sum) * 1000) / 10 : 0);
  return {
    tokens: raw,
    total: sum,
    pcts: {
      tools: pct(raw.tools),
      files: pct(raw.files),
      chat: pct(raw.chat),
      system: pct(raw.system),
    },
  };
}

function aggregateAbGroup(list, currency) {
  if (!list.length) {
    return {
      sessions: 0,
      turns: 0,
      compactions: 0,
      energyPerTurnK: 0,
      avgContextK: 0,
      costPerTurnUsd: 0,
      costPerTurnText: formatMoney(0, currency),
      totalCostUsd: 0,
      totalCostText: formatMoney(0, currency),
      avgCacheRatio: 0,
      shieldSavedTokens: 0,
      categories: normalizeSchemeC(null, 0),
    };
  }
  let turns = 0;
  let compactions = 0;
  let equiv = 0;
  let sumCtx = 0;
  let costUsd = 0;
  let inpSum = 0;
  let cacheSum = 0;
  let shieldSaved = 0;
  const catSum = { tools: 0, files: 0, chat: 0, system: 0 };

  for (const s of list) {
    turns += s.turns;
    compactions += s.compactions;
    equiv += s.equivTokens;
    sumCtx += s.avgContextK * 1000 * s.turns;
    costUsd += s.totalCostUsd;
    inpSum += s.totalInputTokens;
    cacheSum += s.totalCacheReadTokens;
    shieldSaved += s.shieldSavedTokens;
    catSum.tools += s.categories.tokens.tools;
    catSum.files += s.categories.tokens.files;
    catSum.chat += s.categories.tokens.chat;
    catSum.system += s.categories.tokens.system;
  }

  const n = list.length;
  const avgCats = {
    tools: Math.round(catSum.tools / n),
    files: Math.round(catSum.files / n),
    chat: Math.round(catSum.chat / n),
    system: Math.round(catSum.system / n),
  };
  const denom = inpSum + cacheSum;
  const costPerTurnUsd = turns > 0 ? Math.round((costUsd / turns) * 10000) / 10000 : 0;
  return {
    sessions: n,
    turns,
    compactions,
    energyPerTurnK: turns > 0 ? Math.round((equiv / turns / 1000) * 10) / 10 : 0,
    avgContextK: turns > 0 ? Math.round((sumCtx / turns / 1000) * 10) / 10 : 0,
    costPerTurnUsd,
    costPerTurnText: formatMoney(costPerTurnUsd, currency),
    totalCostUsd: Math.round(costUsd * 10000) / 10000,
    totalCostText: formatMoney(costUsd, currency),
    avgCacheRatio: denom > 0 ? Math.round((cacheSum / denom) * 1000) / 10 : 0,
    shieldSavedTokens: shieldSaved,
    categories: normalizeSchemeC(avgCats, 0),
  };
}

export function getLocalUsageSummary({ currency = 'CNY', maxFiles = 80, cacheTtlMs = 45000, warnThreshold = 160000 } = {}) {
  const dir = getConversationsDir();
  const safeWarn = Math.max(10000, Number(warnThreshold) || 160000);
  const safeMaxFiles = Math.max(1, Number(maxFiles) || 80);
  const now = Date.now();
  const todayDateKey = localDateKey(now);
  const key = `${dir}:${currency}:${safeWarn}:${safeMaxFiles}:${todayDateKey}`;
  if (cachedSummary && cachedKey === key && now - cachedAt < cacheTtlMs) {
    return cachedSummary;
  }

  const nowDate = new Date(now);
  const baseY = nowDate.getFullYear();
  const baseM = nowDate.getMonth();
  const baseD = nowDate.getDate();
  const todayMs = new Date(baseY, baseM, baseD).getTime();
  const start7dMs = new Date(baseY, baseM, baseD - 6).getTime();

  // Pull per-session saved tokens from archive.db in a single fast query
  const savedByCid = new Map();
  let totalShieldSavedTokens = 0;
  try {
    const rows = getDb().prepare('SELECT conversation_id, COALESCE(total_saved_tokens, 0) AS s FROM session_state').all();
    for (const r of rows) {
      const s = Number(r?.s || 0);
      totalShieldSavedTokens += s;
      if (r?.conversation_id) savedByCid.set(String(r.conversation_id), s);
    }
  } catch {}

  // Build 7 consecutive local calendar day buckets (DST-safe)
  const days = [];
  const dayMap = new Map();
  const daySessions = new Map();
  const dayTurnsList = new Map();
  const daySessionStats = new Map(); // dateKey -> Map<cid, { cid, title, turns, turnsList }>
  for (let i = 6; i >= 0; i--) {
    const dMs = new Date(baseY, baseM, baseD - i).getTime();
    const dateKey = localDateKey(dMs);
    const label = dateKey.slice(5); // MM-DD
    const bucket = { date: dateKey, label, ...emptyBucket(currency) };
    days.push(bucket);
    dayMap.set(dateKey, bucket);
    daySessions.set(dateKey, new Set());
    dayTurnsList.set(dateKey, []);
    daySessionStats.set(dateKey, new Map());
  }

  const today = emptyBucket(currency);
  const week = emptyBucket(currency);
  const todayModels = new Map();
  const weekModels = new Map();
  const abSessions = [];

  if (existsSync(dir)) {
    let entries = [];
    try {
      for (const name of readdirSync(dir)) {
        if (!name.endsWith('.db')) continue;
        const full = join(dir, name);
        try {
          let mtimeMs = statSync(full).mtimeMs;
          const wal = `${full}-wal`;
          if (existsSync(wal)) {
            try { mtimeMs = Math.max(mtimeMs, statSync(wal).mtimeMs); } catch {}
          }
          if (mtimeMs >= start7dMs) {
            entries.push({ cid: name.slice(0, -3), mtimeMs });
          }
        } catch {}
      }
    } catch {}

    entries.sort((a, b) => b.mtimeMs - a.mtimeMs);
    entries = entries.slice(0, safeMaxFiles);

    const globalCfg = loadGlobalConfig();
    const metaMap = queryConversationMetaBatch(entries.map((e) => e.cid));

    for (const entry of entries) {
      const native = readNativeConversationDb(entry.cid);
      if (!native || !Array.isArray(native.turnHistory) || !native.turnHistory.length) continue;

      const meta = metaMap.get(entry.cid);
      const title = String(meta?.title || '').trim() || entry.cid.slice(0, 8);
      const sessCfg = loadConfig(entry.cid, globalCfg);
      const benchmarkRole = sessCfg.benchmarkRole || 'off';
      const shieldSaved = savedByCid.get(entry.cid) || 0;

      let hadToday = false;
      let hadWeek = false;
      const todayTurns = [];
      const weekTurns = [];
      let sessEquiv = 0;
      let sessCtxSum = 0;
      let sessPeakCtx = 0;
      let sessInp = 0;
      let sessCache = 0;
      let sessCompactions = 0;

      for (const t of native.turnHistory) {
        const ts = Number.isFinite(t.timestampMs) ? t.timestampMs : entry.mtimeMs;
        if (ts < start7dMs) continue;

        const eq = turnEquivTokens(t);
        const ctxTok = Number(t.totalTokens || ((t.inputTokens || 0) + (t.cacheReadTokens || 0)));
        const isOverWarn = ctxTok >= safeWarn;

        hadWeek = true;
        weekTurns.push(t);
        week.turns++;
        week.totalInputTokens += t.inputTokens || 0;
        week.totalCacheReadTokens += t.cacheReadTokens || 0;
        week.totalOutputTokens += t.outputTokens || 0;
        week.equivTokens += eq;
        week.sumContextTokens += ctxTok;
        if (ctxTok > week.peakContextK) week.peakContextK = ctxTok;
        if (isOverWarn) week.overWarnTurns++;
        if (t.model) weekModels.set(t.model, (weekModels.get(t.model) || 0) + 1);

        sessEquiv += eq;
        sessCtxSum += ctxTok;
        if (ctxTok > sessPeakCtx) sessPeakCtx = ctxTok;
        sessInp += t.inputTokens || 0;
        sessCache += t.cacheReadTokens || 0;

        const dKey = localDateKey(ts);
        const dBucket = dayMap.get(dKey);
        if (dBucket) {
          daySessions.get(dKey).add(entry.cid);
          dayTurnsList.get(dKey).push(t);
          dBucket.turns++;
          dBucket.totalInputTokens += t.inputTokens || 0;
          dBucket.totalCacheReadTokens += t.cacheReadTokens || 0;
          dBucket.totalOutputTokens += t.outputTokens || 0;
          dBucket.equivTokens += eq;
          dBucket.sumContextTokens += ctxTok;
          if (ctxTok > dBucket.peakContextK) dBucket.peakContextK = ctxTok;
          if (isOverWarn) dBucket.overWarnTurns++;

          const sMap = daySessionStats.get(dKey);
          let sRec = sMap.get(entry.cid);
          if (!sRec) {
            sRec = { cid: entry.cid, title, turns: 0, turnsList: [] };
            sMap.set(entry.cid, sRec);
          }
          sRec.turns++;
          sRec.turnsList.push(t);
        }

        if (ts >= todayMs) {
          hadToday = true;
          todayTurns.push(t);
          today.turns++;
          today.totalInputTokens += t.inputTokens || 0;
          today.totalCacheReadTokens += t.cacheReadTokens || 0;
          today.totalOutputTokens += t.outputTokens || 0;
          today.equivTokens += eq;
          today.sumContextTokens += ctxTok;
          if (ctxTok > today.peakContextK) today.peakContextK = ctxTok;
          if (isOverWarn) today.overWarnTurns++;
          if (t.model) todayModels.set(t.model, (todayModels.get(t.model) || 0) + 1);
        }
      }

      // Attribute detected compactions to their exact calendar day
      const cpTsList = Array.isArray(native.compactionTimestamps) ? native.compactionTimestamps : [];
      for (const cpTs of cpTsList) {
        if (!Number.isFinite(cpTs) || cpTs < start7dMs) continue;
        week.compactions++;
        sessCompactions++;
        if (cpTs >= todayMs) today.compactions++;
        const dBucket = dayMap.get(localDateKey(cpTs));
        if (dBucket) dBucket.compactions++;
      }

      if (hadWeek) {
        week.sessions++;
        const pr = estimateSessionPricing(weekTurns, { currency });
        week.totalCostUsd += pr.totalCostUsd;
        week.cacheSavingsUsd += pr.cacheSavingsUsd;

        if (abSessions.length < 30 || benchmarkRole === 'baseline' || benchmarkRole === 'shielded') {
          const sTurns = weekTurns.length;
          const denom = sessInp + sessCache;
          const costPerTurnUsd = sTurns > 0 ? Math.round((pr.totalCostUsd / sTurns) * 10000) / 10000 : 0;
          const group = benchmarkRole === 'baseline'
            ? 'baseline'
            : (benchmarkRole === 'shielded' || shieldSaved > 0 ? 'shielded' : 'baseline');
          abSessions.push({
            cid: entry.cid,
            title,
            mtimeMs: entry.mtimeMs,
            benchmarkRole,
            group,
            turns: sTurns,
            compactions: sessCompactions,
            equivTokens: sessEquiv,
            energyPerTurnK: sTurns > 0 ? Math.round((sessEquiv / sTurns / 1000) * 10) / 10 : 0,
            avgContextK: sTurns > 0 ? Math.round((sessCtxSum / sTurns / 1000) * 10) / 10 : 0,
            peakContextK: Math.round((sessPeakCtx / 1000) * 10) / 10,
            totalInputTokens: sessInp,
            totalCacheReadTokens: sessCache,
            avgCacheRatio: denom > 0 ? Math.round((sessCache / denom) * 1000) / 10 : 0,
            totalCostUsd: Math.round(pr.totalCostUsd * 10000) / 10000,
            totalCostText: formatMoney(pr.totalCostUsd, currency),
            costPerTurnUsd,
            costPerTurnText: formatMoney(costPerTurnUsd, currency),
            shieldSavedTokens: shieldSaved,
            categories: normalizeSchemeC(native.nativeCategories, native.effectiveTotalTokens || Math.round(sessCtxSum / Math.max(1, sTurns))),
          });
        }
      }
      if (hadToday) {
        today.sessions++;
        const pr = estimateSessionPricing(todayTurns, { currency });
        today.totalCostUsd += pr.totalCostUsd;
        today.cacheSavingsUsd += pr.cacheSavingsUsd;
      }
    }
  }

  const finalize = (b, modelCounts = null) => {
    const denom = b.totalInputTokens + b.totalCacheReadTokens;
    b.avgCacheRatio = denom > 0 ? Math.round((b.totalCacheReadTokens / denom) * 1000) / 10 : 0;
    b.energyPerTurnK = b.turns > 0 ? Math.round((b.equivTokens / b.turns / 1000) * 10) / 10 : 0;
    b.avgContextK = b.turns > 0 ? Math.round((b.sumContextTokens / b.turns / 1000) * 10) / 10 : 0;
    b.peakContextK = Math.round((b.peakContextK / 1000) * 10) / 10;
    b.totalCostUsd = Math.round(b.totalCostUsd * 10000) / 10000;
    b.cacheSavingsUsd = Math.round(b.cacheSavingsUsd * 10000) / 10000;
    b.totalCostText = formatMoney(b.totalCostUsd, currency);
    b.cacheSavingsText = formatMoney(b.cacheSavingsUsd, currency);
    delete b.sumContextTokens;

    // Scheme A: Billing-weighted token mix (cache 0.1x / new-input 1x / output 5x)
    const cacheEq = b.totalCacheReadTokens * 0.1;
    const inputEq = b.totalInputTokens;
    const outputEq = b.totalOutputTokens * 5;
    const eqTotal = cacheEq + inputEq + outputEq;
    b.tokenMix = {
      cacheEqPct: eqTotal > 0 ? Math.round((cacheEq / eqTotal) * 1000) / 10 : 0,
      inputEqPct: eqTotal > 0 ? Math.round((inputEq / eqTotal) * 1000) / 10 : 0,
      outputEqPct: eqTotal > 0 ? Math.round((outputEq / eqTotal) * 1000) / 10 : 0,
      cacheRawPct: b.avgCacheRatio,
    };

    if (modelCounts) {
      let top = '';
      let maxC = 0;
      for (const [m, c] of modelCounts.entries()) {
        if (c > maxC) { maxC = c; top = m; }
      }
      b.topModel = top;
    }
  };

  for (const d of days) {
    d.sessions = daySessions.get(d.date)?.size || 0;
    const tList = dayTurnsList.get(d.date) || [];
    if (tList.length) {
      const pr = estimateSessionPricing(tList, { currency });
      d.totalCostUsd = pr.totalCostUsd;
      d.cacheSavingsUsd = pr.cacheSavingsUsd;
    }

    // Scheme B: Top 3 sessions + Other breakdown per day
    const sMap = daySessionStats.get(d.date);
    const sList = sMap ? Array.from(sMap.values()) : [];
    const enriched = sList.map((s) => {
      const pr = estimateSessionPricing(s.turnsList, { currency });
      return {
        cid: s.cid,
        title: s.title,
        turns: s.turns,
        costUsd: Math.round(pr.totalCostUsd * 10000) / 10000,
        costText: formatMoney(pr.totalCostUsd, currency),
      };
    }).sort((a, b) => b.turns - a.turns || b.costUsd - a.costUsd);

    const top3 = enriched.slice(0, 3);
    const rest = enriched.slice(3);
    const breakdown = top3.map((s) => ({
      ...s,
      pct: d.turns > 0 ? Math.round((s.turns / d.turns) * 1000) / 10 : 0,
      isOther: false,
    }));
    if (rest.length) {
      const otherTurns = rest.reduce((acc, s) => acc + s.turns, 0);
      const otherCost = rest.reduce((acc, s) => acc + s.costUsd, 0);
      breakdown.push({
        cid: 'other',
        title: `Other (${rest.length})`,
        turns: otherTurns,
        costUsd: Math.round(otherCost * 10000) / 10000,
        costText: formatMoney(otherCost, currency),
        pct: d.turns > 0 ? Math.round((otherTurns / d.turns) * 1000) / 10 : 0,
        isOther: true,
        otherCount: rest.length,
      });
    }
    d.sessionBreakdown = breakdown;

    finalize(d);
  }
  finalize(today, todayModels);
  finalize(week, weekModels);

  // Compute Prev 6D baseline (days[0..5]) for dynamic comparison against Today (days[6])
  const prev6Days = days.slice(0, 6);
  const prev6Turns = prev6Days.reduce((s, d) => s + d.turns, 0);
  const prev6Equiv = prev6Days.reduce((s, d) => s + d.equivTokens, 0);
  const prev6Compacts = prev6Days.reduce((s, d) => s + d.compactions, 0);
  const prev6ActiveDays = prev6Days.filter((d) => d.turns > 0).length || 1;
  const prev6WeightedCtx = prev6Days.reduce((s, d) => s + d.avgContextK * d.turns, 0);
  const prev6 = {
    dateRange: `${prev6Days[0].label.replace('-', '/')}–${prev6Days[5].label.replace('-', '/')}`,
    turns: prev6Turns,
    energyPerTurnK: prev6Turns > 0 ? Math.round((prev6Equiv / prev6Turns / 1000) * 10) / 10 : 0,
    avgDailyCompactions: Math.round((prev6Compacts / prev6ActiveDays) * 10) / 10,
    avgContextK: prev6Turns > 0 ? Math.round((prev6WeightedCtx / prev6Turns) * 10) / 10 : 0,
  };
  today.dateLabel = days[6].label.replace('-', '/');
  today.energyDeltaPct = prev6.energyPerTurnK > 0 && today.turns > 0
    ? Math.round(((today.energyPerTurnK - prev6.energyPerTurnK) / prev6.energyPerTurnK) * 100)
    : null;
  week.dateRange = `${days[0].date} ~ ${days[6].date}`;

  // Tab 1 A/B Comparison Summary (Scheme C + explicit/auto pairs)
  const baselineSessions = abSessions.filter((s) => s.group === 'baseline');
  const shieldedSessions = abSessions.filter((s) => s.group === 'shielded');
  const explicitBaseline = abSessions.find((s) => s.benchmarkRole === 'baseline');
  const explicitShielded = abSessions.find((s) => s.benchmarkRole === 'shielded');
  const abSummary = {
    sessions: abSessions,
    autoGroups: {
      baseline: aggregateAbGroup(baselineSessions, currency),
      shielded: aggregateAbGroup(shieldedSessions, currency),
    },
    recommendedPair: (explicitBaseline && explicitShielded)
      ? { baselineCid: explicitBaseline.cid, shieldedCid: explicitShielded.cid }
      : null,
  };

  cachedSummary = {
    currency,
    warnThreshold: safeWarn,
    today,
    prev6,
    week,
    days,
    abSummary,
    totalShieldSavedTokens,
    updatedAt: now,
  };
  cachedAt = now;
  cachedKey = key;
  return cachedSummary;
}
