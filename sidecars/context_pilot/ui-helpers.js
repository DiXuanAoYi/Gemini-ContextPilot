// Pure UI state & formatting helpers shared by Sidecar app.js (browser) and Node behavior tests.
(function (root) {
  const MAX_TIERS = [200000, 500000, 1000000];
  const DEFAULT_PRACTICAL_CYCLE_CAP = 500000; // Antigravity 512K host limit -> practical 500K cap
  const VALID_PHASES = new Set(['research', 'coding', 'debugging', 'review']);

  function parseCustomCeiling(raw) {
    const s = String(raw || '').trim().toLowerCase().replace(/[,_\s]/g, '');
    if (!s) return null;
    const m = s.match(/^(\d+(?:\.\d+)?)([km])?$/);
    if (!m) return null;
    const num = Number(m[1]);
    if (!Number.isFinite(num) || num <= 0) return null;
    let val = num;
    if (m[2] === 'm') val = num * 1000000;
    else if (m[2] === 'k') val = num * 1000;
    else if (num < 1000) val = num * 1000;
    return Math.max(10000, Math.min(10000000, Math.round(val)));
  }

  function fmtCap(n) {
    const v = Number(n) || 200000;
    if (v >= 1000000) {
      const m = v / 1000000;
      return `${Number.isInteger(m) ? m : Number(m.toFixed(2))}M`;
    }
    const k = v / 1000;
    return `${Number.isInteger(k) ? k : Number(k.toFixed(1))}K`;
  }

  function buildCycleTiers({ presetTiers = MAX_TIERS, modelLimit = null } = {}) {
    const base = Array.isArray(presetTiers) && presetTiers.length
      ? presetTiers.map(Number).filter((n) => Number.isFinite(n) && n >= 10000)
      : MAX_TIERS;
    const rawCap = Number(modelLimit?.practicalCycleCap || modelLimit?.hardLimit || DEFAULT_PRACTICAL_CYCLE_CAP);
    const topCap = Number.isFinite(rawCap) && rawCap >= 10000 ? Math.round(rawCap) : DEFAULT_PRACTICAL_CYCLE_CAP;

    // Include presets within topCap, and append topCap itself if not already covered
    // (auto-expands to 1M / 2M once Antigravity raises its host limit in runtime telemetry).
    const set = new Set(base.filter((t) => t <= topCap));
    if (topCap > 0) set.add(topCap);
    const sorted = Array.from(set).sort((a, b) => a - b);
    return sorted.length ? sorted : [DEFAULT_PRACTICAL_CYCLE_CAP];
  }

  function nextMaxTier(cur, options = {}) {
    const current = Number(cur) || 0;
    const tiers = buildCycleTiers(options);
    // Ascending priority: jump to the smallest tier strictly greater than current;
    // once at or above the effective top cap, wrap back to the smallest tier.
    const higher = tiers.find((t) => t > current);
    return higher !== undefined ? higher : tiers[0];
  }

  function computeStatusPill(data, dict) {
    const level = data?.level || 'green';
    const lvText = dict?.levels?.[level] || dict?.levels?.green || '安全';
    return {
      text: data && data.running ? `${lvText} · ${dict?.running || '运行中'}` : lvText,
      className: `pill ${level}`,
    };
  }

  function computePhaseBadge(data, lang = 'zh') {
    const rawPhase = String(data?.activePhase || 'coding');
    const phase = VALID_PHASES.has(rawPhase) ? rawPhase : 'coding';
    const preset = data?.phasePresets?.[phase];
    const text = preset ? (lang === 'en' ? preset.nameEn : preset.nameZh) : rawPhase;
    return {
      text,
      className: `phase-badge phase-${phase}`,
      phase,
    };
  }

  function filterSurgeonBlocks(blocks, { filter = 'all', category = 'all', query = '' } = {}) {
    const q = String(query || '').trim().toLowerCase();
    return (Array.isArray(blocks) ? blocks : []).filter((b) => {
      if (filter === 'active' && b.status !== 'active') return false;
      if (filter === 'pinned' && !b.pinned) return false;
      if (filter === 'masked' && b.status !== 'masked') return false;
      if (category && category !== 'all' && b.category !== category) return false;
      if (q) {
        const hay = `${b.title || ''} ${b.snippet || ''} ${b.category || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }

  function sortSurgeonBlocks(blocks, sortBy = 'tokens') {
    const list = Array.isArray(blocks) ? blocks.slice() : [];
    if (sortBy === 'score') {
      return list.sort((a, b) => (Number(a.score) || 0) - (Number(b.score) || 0) || (Number(b.tokens) || 0) - (Number(a.tokens) || 0));
    }
    if (sortBy === 'recent') {
      return list.sort((a, b) => (Number(b.stepIndex) || 0) - (Number(a.stepIndex) || 0));
    }
    // Default: 'tokens' descending (largest Token Hogs first)
    return list.sort((a, b) => (Number(b.tokens) || 0) - (Number(a.tokens) || 0));
  }

  function buildSparklineSvg(turnHistory, maxTokens = 200000, { width = 260, height = 42 } = {}) {
    const pts = Array.isArray(turnHistory) ? turnHistory.filter((t) => Number(t?.totalTokens) > 0) : [];
    if (pts.length < 2) return '';
    const cap = Math.max(Number(maxTokens) || 200000, 1);
    const maxVal = Math.max(cap * 1.05, ...pts.map((p) => Number(p.totalTokens) || 0));
    const padX = 3;
    const padY = 4;
    const innerW = width - padX * 2;
    const innerH = height - padY * 2;
    const xAt = (i) => padX + (pts.length === 1 ? innerW : (i / (pts.length - 1)) * innerW);
    const yAt = (v) => padY + innerH - Math.min(1, Math.max(0, v / maxVal)) * innerH;

    const totalCoords = pts.map((p, i) => `${xAt(i).toFixed(1)},${yAt(p.totalTokens).toFixed(1)}`).join(' ');
    const cacheArea = [
      `${xAt(0).toFixed(1)},${(padY + innerH).toFixed(1)}`,
      ...pts.map((p, i) => `${xAt(i).toFixed(1)},${yAt(p.cacheReadTokens || 0).toFixed(1)}`),
      `${xAt(pts.length - 1).toFixed(1)},${(padY + innerH).toFixed(1)}`,
    ].join(' ');
    const capY = yAt(cap).toFixed(1);
    const last = pts[pts.length - 1];
    const lastX = xAt(pts.length - 1).toFixed(1);
    const lastY = yAt(last.totalTokens).toFixed(1);
    const strokeColor = last.totalTokens >= cap * 0.9 ? '#ef4444' : (last.totalTokens >= cap * 0.75 ? '#f97316' : '#3b82f6');

    return `<svg class="spark-svg" viewBox="0 0 ${width} ${height}" preserveAspectRatio="none" aria-label="Token trend">` +
      `<line x1="${padX}" y1="${capY}" x2="${width - padX}" y2="${capY}" stroke="#f97316" stroke-opacity="0.55" stroke-width="1" stroke-dasharray="3 3" />` +
      `<polygon points="${cacheArea}" fill="#10b981" fill-opacity="0.16" />` +
      `<polyline points="${totalCoords}" fill="none" stroke="${strokeColor}" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" />` +
      `<circle cx="${lastX}" cy="${lastY}" r="2.6" fill="${strokeColor}" />` +
      `</svg>`;
  }

  function shouldShowHandoffBanner(data) {
    if (!data) return false;
    if (data.config?.l3Mode === 'in-session') return false;
    if (!data.handoffNewCid) return false;
    if (data.handoffTargetExists === false) return false;
    return true;
  }

  function computeOverLimitNotice(data, lang = 'zh') {
    if (!data || data.empty || !(data.totalTokens > 0)) return null;
    const cfg = data.config || {};
    const l3Pct = Number(cfg.l3Pct || 80);
    const pct = Number(data.percent || 0);
    if (pct < l3Pct) return null;
    // If auto-handoff is eligible and about to run on its own, don't nag
    if (data.autoHandoffPending) return null;

    const pctInt = Math.round(pct);
    const cap = fmtCap(data.maxTokens || cfg.maxTokens || 200000);
    if (cfg.l3Mode === 'in-session') {
      return {
        reason: 'in-session',
        text: lang === 'en'
          ? `At ${pctInt}% (ceiling ${cap}). "Guided /compact" mode cannot auto-reset history — paste /compact or start a manual handoff.`
          : `水位已达 ${pctInt}%（上限 ${cap}），当前为「引导 /compact」模式，宿主不允许插件自动改写历史，请发送 /compact 或手动无损交接。`,
        cta: lang === 'en' ? 'Copy /compact' : '复制 /compact',
        action: 'copy-compact',
      };
    }
    if (data.handoffDone) {
      return {
        reason: 'locked',
        text: lang === 'en'
          ? `At ${pctInt}% (ceiling ${cap}). Single-shot auto-handoff was already used in this session — trigger manually if needed.`
          : `水位已达 ${pctInt}%（上限 ${cap}），本会话已触发过单次自动交接锁，不会重复自动开新会话，可点右侧手动交接。`,
        cta: lang === 'en' ? 'Manual Handoff' : '手动无损交接',
        action: 'handoff',
      };
    }
    if (!cfg.autoSilent || !cfg.l3Enabled) {
      return {
        reason: 'disabled',
        text: lang === 'en'
          ? `At ${pctInt}% (ceiling ${cap}). Auto L3 handoff is off — click Handoff or send /compact.`
          : `水位已达 ${pctInt}%（上限 ${cap}），自动 L3 交接未开启，可手动无损交接或发送 /compact。`,
        cta: lang === 'en' ? 'Manual Handoff' : '手动无损交接',
        action: 'handoff',
      };
    }
    return null;
  }

  function niceAxisMax(rawMax, minFloor = 4) {
    const v = Math.max(minFloor, Number(rawMax) || 0);
    const stepRaw = v / 4;
    const pow = Math.pow(10, Math.floor(Math.log10(stepRaw)));
    const norm = stepRaw / pow;
    let niceStep;
    if (norm <= 1) niceStep = 1 * pow;
    else if (norm <= 1.5) niceStep = 1.5 * pow;
    else if (norm <= 2) niceStep = 2 * pow;
    else if (norm <= 2.5) niceStep = 2.5 * pow;
    else if (norm <= 5) niceStep = 5 * pow;
    else niceStep = 10 * pow;
    return Math.ceil((v * 1.12) / niceStep) * niceStep;
  }

  function buildUsageChartSvg(days, { mode = 'cost', lang = 'zh', currency = 'CNY', warnThreshold = 160000, cnyRate = 7.1 } = {}) {
    if (!Array.isArray(days) || !days.length) return null;
    const isEn = lang === 'en';
    const fx = currency === 'USD' ? 1 : (Number(cnyRate) || 7.1);
    const sym = currency === 'USD' ? '$' : '¥';
    const warnK = Math.round((Number(warnThreshold) || 160000) / 1000);

    const SESSION_COLORS = ['#facc15', '#34d399', '#a78bfa', '#64748b'];
    const MIX_COLORS = { cache: '#34d399', input: '#60a5fa', output: '#facc15' };

    let lineVals, barVals, fmtLeft, fmtRight, fmtDot, fmtBar, legendBar, legendLine, legendItems;
    let barColor = '#facc15';
    let lineColor = '#60a5fa';

    if (mode === 'cost') {
      lineVals = days.map((d) => Math.round((Number(d.totalCostUsd || 0) * fx) * 100) / 100);
      barVals = days.map((d) => Number(d.turns || 0));
      fmtLeft = (v) => `${sym}${v >= 10 ? Math.round(v) : v.toFixed(1)}`;
      fmtRight = (v) => (isEn ? `${Math.round(v)}` : `${Math.round(v)}次`);
      fmtDot = (v) => (v > 0 ? `${sym}${v >= 10 ? v.toFixed(0) : v.toFixed(1)}` : '0');
      fmtBar = (v) => String(Math.round(v));
      legendBar = isEn ? 'Top 3 Chats + Other' : 'Top3 会话+其他';
      legendLine = isEn ? `Daily Cost (${sym})` : `每日总额度 (${sym})`;
      legendItems = [
        { color: SESSION_COLORS[0], label: isEn ? 'Top 1' : 'Top1 会话', type: 'bar' },
        { color: SESSION_COLORS[1], label: isEn ? 'Top 2' : 'Top2', type: 'bar' },
        { color: SESSION_COLORS[2], label: isEn ? 'Top 3' : 'Top3', type: 'bar' },
        { color: SESSION_COLORS[3], label: isEn ? 'Other' : '其他', type: 'bar' },
        { color: lineColor, label: legendLine, type: 'line' },
      ];
    } else if (mode === 'watermark') {
      barColor = MIX_COLORS.cache;
      lineColor = '#fb923c';
      lineVals = days.map((d) => Number(d.avgContextK || 0));
      barVals = days.map((d) => Number(d.energyPerTurnK || 0));
      fmtLeft = (v) => `${Math.round(v)}K`;
      fmtRight = (v) => `${Math.round(v)}K`;
      fmtDot = (v) => (v > 0 ? `${Math.round(v)}K` : '0');
      fmtBar = (v) => (v > 0 ? v.toFixed(0) : '0');
      legendBar = isEn ? 'Billing Mix (K/call)' : '计费构成 (K/次)';
      legendLine = isEn ? 'Avg Context (K)' : '日均水位 (K)';
      legendItems = [
        { color: MIX_COLORS.cache, label: isEn ? 'Cache 0.1x' : '缓存(0.1x)', type: 'bar' },
        { color: MIX_COLORS.input, label: isEn ? 'Input 1x' : '新输入(1x)', type: 'bar' },
        { color: MIX_COLORS.output, label: isEn ? 'Output 5x' : '输出(5x)', type: 'bar' },
        { color: lineColor, label: legendLine, type: 'line' },
      ];
    } else {
      lineVals = days.map((d) => Number(d.energyPerTurnK || 0));
      barVals = days.map((d) => Number(d.compactions || 0));
      fmtLeft = (v) => `${Math.round(v)}K`;
      fmtRight = (v) => (isEn ? `${Math.round(v)}` : `${Math.round(v)}次`);
      fmtDot = (v) => (v > 0 ? v.toFixed(1) : '0');
      fmtBar = (v) => String(Math.round(v));
      legendBar = isEn ? '/compact Count' : '主动 /compact (次)';
      legendLine = isEn ? 'Energy / Turn (K)' : '单次等效能耗 (K/次)';
      legendItems = [
        { color: barColor, label: legendBar, type: 'bar' },
        { color: lineColor, label: legendLine, type: 'line' },
      ];
    }

    const W = 360;
    const H = 166;
    const padL = 34;
    const padR = 34;
    const padT = 18;
    const padB = 22;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;
    const n = days.length;
    const colW = plotW / n;
    const barW = Math.min(22, Math.max(10, colW * 0.48));

    const maxLineRaw = Math.max(...lineVals, mode === 'watermark' ? warnK : 0);
    const maxLine = niceAxisMax(maxLineRaw, mode === 'cost' ? 4 : 20);
    const maxBar = niceAxisMax(Math.max(...barVals), 4);

    const yLine = (v) => padT + plotH - (Math.max(0, v) / maxLine) * plotH;
    const yBar = (v) => padT + plotH - (Math.max(0, v) / maxBar) * plotH;
    const xCol = (i) => padL + colW * (i + 0.5);

    const parts = [];
    // Gridlines + Left & Right Y-axis ticks (5 ticks: 0..4)
    for (let t = 0; t <= 4; t++) {
      const ratio = t / 4;
      const y = (padT + plotH * (1 - ratio)).toFixed(1);
      const lv = maxLine * ratio;
      const rv = maxBar * ratio;
      parts.push(
        `<line x1="${padL}" y1="${y}" x2="${W - padR}" y2="${y}" stroke="currentColor" stroke-opacity="${t === 0 ? '0.28' : '0.14'}" stroke-dasharray="${t === 0 ? '' : '2,3'}" />`
      );
      parts.push(
        `<text x="${padL - 4}" y="${(Number(y) + 3).toFixed(1)}" text-anchor="end" font-size="8.5" fill="currentColor" fill-opacity="0.78">${fmtLeft(lv)}</text>`
      );
      parts.push(
        `<text x="${W - padR + 4}" y="${(Number(y) + 3).toFixed(1)}" text-anchor="start" font-size="8.5" fill="currentColor" fill-opacity="0.78">${fmtRight(rv)}</text>`
      );
    }

    // Optional dashed warning line in watermark mode
    if (mode === 'watermark' && warnK <= maxLine) {
      const wy = yLine(warnK).toFixed(1);
      parts.push(
        `<line x1="${padL}" y1="${wy}" x2="${W - padR}" y2="${wy}" stroke="#ef4444" stroke-opacity="0.7" stroke-width="1.2" stroke-dasharray="3,3" />`
      );
    }

    // Compute line points first so bar labels can avoid colliding with dots
    const pts = [];
    for (let i = 0; i < n; i++) {
      pts.push({ x: xCol(i), y: yLine(lineVals[i]), v: lineVals[i], active: days[i].turns > 0 });
    }

    // Bars (stacked for Scheme B in 'cost' and Scheme A in 'watermark') + labels
    const barTopYs = [];
    const baseY = padT + plotH;
    for (let i = 0; i < n; i++) {
      const cx = xCol(i);
      const bx = (cx - barW / 2).toFixed(1);
      const bv = barVals[i];
      const by = yBar(bv);
      const bh = Math.max(bv > 0 ? 2 : 1.5, baseY - by);
      const topY = baseY - bh;
      barTopYs.push(topY);

      let drewStacked = false;
      if (bv > 0 && mode === 'cost' && Array.isArray(days[i].sessionBreakdown) && days[i].sessionBreakdown.length) {
        const segs = days[i].sessionBreakdown;
        let curBottom = baseY;
        const totalSegTurns = segs.reduce((s, x) => s + Number(x.turns || 0), 0) || bv;
        for (let si = 0; si < segs.length; si++) {
          const sh = si === segs.length - 1
            ? Math.max(0.8, curBottom - topY)
            : Math.max(0.8, (Number(segs[si].turns || 0) / totalSegTurns) * bh);
          const sy = curBottom - sh;
          const color = segs[si].isOther ? SESSION_COLORS[3] : SESSION_COLORS[Math.min(si, 2)];
          parts.push(
            `<rect x="${bx}" y="${sy.toFixed(1)}" width="${barW.toFixed(1)}" height="${sh.toFixed(1)}" rx="${si === segs.length - 1 ? '2' : '0'}" fill="${color}" fill-opacity="0.95" />`
          );
          curBottom = sy;
        }
        drewStacked = true;
      } else if (bv > 0 && mode === 'watermark' && days[i].tokenMix) {
        const mix = days[i].tokenMix;
        const segs = [
          { pct: Number(mix.cacheEqPct || 0), color: MIX_COLORS.cache },
          { pct: Number(mix.inputEqPct || 0), color: MIX_COLORS.input },
          { pct: Number(mix.outputEqPct || 0), color: MIX_COLORS.output },
        ].filter((s) => s.pct > 0);
        if (segs.length) {
          const sumPct = segs.reduce((s, x) => s + x.pct, 0) || 100;
          let curBottom = baseY;
          for (let si = 0; si < segs.length; si++) {
            const sh = si === segs.length - 1
              ? Math.max(0.8, curBottom - topY)
              : Math.max(0.8, (segs[si].pct / sumPct) * bh);
            const sy = curBottom - sh;
            parts.push(
              `<rect x="${bx}" y="${sy.toFixed(1)}" width="${barW.toFixed(1)}" height="${sh.toFixed(1)}" rx="${si === segs.length - 1 ? '2' : '0'}" fill="${segs[si].color}" fill-opacity="0.95" />`
            );
            curBottom = sy;
          }
          drewStacked = true;
        }
      }

      if (!drewStacked) {
        parts.push(
          `<rect x="${bx}" y="${topY.toFixed(1)}" width="${barW.toFixed(1)}" height="${bh.toFixed(1)}" rx="2.5" fill="${barColor}" fill-opacity="${bv > 0 ? '0.96' : '0.42'}" />`
        );
      }

      const dotY = pts[i].y;
      const defaultBarLblY = topY - 3.5;
      const collidesDot = Math.abs(defaultBarLblY - dotY) < 11;
      if (bv > 0 && collidesDot && bh >= 16) {
        parts.push(
          `<text x="${cx.toFixed(1)}" y="${(topY + 11).toFixed(1)}" text-anchor="middle" font-size="8.5" font-weight="700" fill="#0f172a">${fmtBar(bv)}</text>`
        );
      } else {
        parts.push(
          `<text x="${cx.toFixed(1)}" y="${defaultBarLblY.toFixed(1)}" text-anchor="middle" font-size="8.5" font-weight="${bv > 0 ? '600' : '400'}" fill="currentColor" fill-opacity="${bv > 0 ? '0.92' : '0.62'}">${fmtBar(bv)}</text>`
        );
      }
      const safeDayLbl = String(days[i].label || '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
      parts.push(
        `<text x="${cx.toFixed(1)}" y="${H - 6}" text-anchor="middle" font-size="8.5" fill="currentColor" fill-opacity="0.86">${safeDayLbl}</text>`
      );
    }

    const linePts = pts.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
    parts.push(
      `<polyline fill="none" stroke="${lineColor}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round" points="${linePts}" />`
    );

    // Outlined markers + value labels (collision-aware against bar label)
    for (let i = 0; i < n; i++) {
      const p = pts[i];
      parts.push(
        `<circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="3.4" fill="var(--card-bg, #13161f)" stroke="${lineColor}" stroke-width="1.8" />`
      );
      if (p.v > 0 || p.active) {
        let lblY = p.y - 7;
        const barTopLblY = barTopYs[i] - 3.5;
        if (Math.abs(lblY - barTopLblY) < 11 && Math.abs(barTopLblY - p.y) >= 11) {
          lblY = p.y + 13;
        }
        lblY = Math.max(10, Math.min(padT + plotH - 4, lblY));
        parts.push(
          `<text x="${p.x.toFixed(1)}" y="${lblY.toFixed(1)}" text-anchor="middle" font-size="8.5" font-weight="600" fill="${lineColor}">${fmtDot(p.v)}</text>`
        );
      }
    }

    // Transparent hover hit columns
    for (let i = 0; i < n; i++) {
      const hx = (padL + i * colW).toFixed(1);
      parts.push(
        `<rect class="uc-hit" data-day-idx="${i}" x="${hx}" y="${padT}" width="${colW.toFixed(1)}" height="${plotH}" fill="transparent" />`
      );
    }

    const svg = `<svg class="uc-svg" viewBox="0 0 ${W} ${H}" width="100%" height="auto" preserveAspectRatio="xMidYMid meet">${parts.join('')}</svg>`;
    return { svg, legendBar, legendLine, barColor, lineColor, legendItems };
  }

  function buildAbComparisonSvg(baseline, shielded, { lang = 'zh' } = {}) {
    const isEn = lang === 'en';
    const CAT_SPEC = [
      { key: 'system', color: '#60a5fa', label: isEn ? 'System/MCP' : '系统/MCP' },
      { key: 'chat', color: '#34d399', label: isEn ? 'Chat' : '对话' },
      { key: 'files', color: '#facc15', label: isEn ? 'Files' : '文件' },
      { key: 'tools', color: '#fb923c', label: isEn ? 'Tools' : '工具输出' },
    ];

    const W = 360;
    const H = 152;
    const padL = 36;
    const padR = 16;
    const padT = 20;
    const padB = 26;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;
    const baseY = padT + plotH;

    const bVal = Number(baseline?.avgContextK || 0);
    const sVal = Number(shielded?.avgContextK || 0);
    const maxY = niceAxisMax(Math.max(bVal, sVal, 20), 20);
    const yAt = (v) => baseY - (Math.max(0, v) / maxY) * plotH;

    const parts = [];
    for (let t = 0; t <= 4; t++) {
      const ratio = t / 4;
      const y = (padT + plotH * (1 - ratio)).toFixed(1);
      parts.push(
        `<line x1="${padL}" y1="${y}" x2="${W - padR}" y2="${y}" stroke="currentColor" stroke-opacity="${t === 0 ? '0.28' : '0.14'}" stroke-dasharray="${t === 0 ? '' : '2,3'}" />`
      );
      parts.push(
        `<text x="${padL - 5}" y="${(Number(y) + 3).toFixed(1)}" text-anchor="end" font-size="8.5" fill="currentColor" fill-opacity="0.78">${Math.round(maxY * ratio)}K</text>`
      );
    }

    const groups = [
      {
        data: baseline,
        val: bVal,
        cx: padL + plotW * 0.28,
        title: isEn ? 'Baseline (Shield OFF)' : '对照组 (无护盾)',
      },
      {
        data: shielded,
        val: sVal,
        cx: padL + plotW * 0.72,
        title: isEn ? 'ContextPilot (ON)' : '实验组 (护盾全开)',
      },
    ];

    const barW = 58;
    for (const g of groups) {
      const bx = (g.cx - barW / 2).toFixed(1);
      const bh = Math.max(g.val > 0 ? 4 : 2, baseY - yAt(g.val));
      const topY = baseY - bh;
      const pcts = g.data?.categories?.pcts || { system: 25, chat: 25, files: 25, tools: 25 };
      const sumPct = CAT_SPEC.reduce((s, c) => s + Number(pcts[c.key] || 0), 0) || 100;

      if (g.val > 0) {
        let curBottom = baseY;
        const activeCats = CAT_SPEC.filter((c) => Number(pcts[c.key] || 0) > 0);
        for (let ci = 0; ci < activeCats.length; ci++) {
          const c = activeCats[ci];
          const p = Number(pcts[c.key] || 0);
          const sh = ci === activeCats.length - 1
            ? Math.max(1, curBottom - topY)
            : Math.max(1, (p / sumPct) * bh);
          const sy = curBottom - sh;
          parts.push(
            `<rect x="${bx}" y="${sy.toFixed(1)}" width="${barW}" height="${sh.toFixed(1)}" rx="${ci === activeCats.length - 1 ? '3' : '0'}" fill="${c.color}" fill-opacity="0.95" />`
          );
          if (sh >= 13 && p >= 8) {
            parts.push(
              `<text x="${g.cx.toFixed(1)}" y="${(sy + sh / 2 + 3).toFixed(1)}" text-anchor="middle" font-size="8.5" font-weight="700" fill="#0f172a">${Math.round(p)}%</text>`
            );
          }
          curBottom = sy;
        }
      } else {
        parts.push(
          `<rect x="${bx}" y="${topY.toFixed(1)}" width="${barW}" height="${bh.toFixed(1)}" rx="2.5" fill="#64748b" fill-opacity="0.4" />`
        );
      }

      const topLabel = g.val > 0 ? `${Math.round(g.val)}K` : (isEn ? 'No data' : '暂无');
      parts.push(
        `<text x="${g.cx.toFixed(1)}" y="${(topY - 5).toFixed(1)}" text-anchor="middle" font-size="9.5" font-weight="700" fill="currentColor" fill-opacity="0.95">${topLabel}</text>`
      );
      parts.push(
        `<text x="${g.cx.toFixed(1)}" y="${H - 8}" text-anchor="middle" font-size="9" font-weight="600" fill="currentColor" fill-opacity="0.88">${g.title}</text>`
      );
    }

    const calcDelta = (a, b) => (a > 0 && b > 0 ? Math.round(((b - a) / a) * 100) : null);
    const bNoise = Number(baseline?.categories?.pcts?.tools || 0) + Number(baseline?.categories?.pcts?.files || 0);
    const sNoise = Number(shielded?.categories?.pcts?.tools || 0) + Number(shielded?.categories?.pcts?.files || 0);

    const deltas = {
      energyPct: calcDelta(Number(baseline?.energyPerTurnK || 0), Number(shielded?.energyPerTurnK || 0)),
      ctxPct: calcDelta(bVal, sVal),
      costPct: calcDelta(Number(baseline?.costPerTurnUsd || 0), Number(shielded?.costPerTurnUsd || 0)),
      noiseDiffPts: (bVal > 0 && sVal > 0) ? Math.round((sNoise - bNoise) * 10) / 10 : null,
      bNoise: Math.round(bNoise * 10) / 10,
      sNoise: Math.round(sNoise * 10) / 10,
    };

    const svg = `<svg class="uc-svg" viewBox="0 0 ${W} ${H}" width="100%" height="auto" preserveAspectRatio="xMidYMid meet">${parts.join('')}</svg>`;
    return {
      svg,
      legendItems: CAT_SPEC.map((c) => ({ color: c.color, label: c.label, type: 'bar' })),
      deltas,
    };
  }

  const api = {
    MAX_TIERS,
    DEFAULT_PRACTICAL_CYCLE_CAP,
    parseCustomCeiling,
    fmtCap,
    buildCycleTiers,
    nextMaxTier,
    computeStatusPill,
    computePhaseBadge,
    filterSurgeonBlocks,
    sortSurgeonBlocks,
    buildSparklineSvg,
    buildUsageChartSvg,
    buildAbComparisonSvg,
    shouldShowHandoffBanner,
    computeOverLimitNotice,
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  root.ContextPilotUI = api;
})(typeof globalThis !== 'undefined' ? globalThis : window);
