const el = (id) => document.getElementById(id);
const sidecar = window.sidecar || null;
const urlCid = new URLSearchParams(window.location.search).get('conversationId') || '';
function getBoundCid() {
  return window.sidecar?.conversationId || sidecar?.conversationId || urlCid || '';
}

const MAX_TIERS = [200000, 500000, 1000000];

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
const CAT_META = {
  system:  { zh: '系统指令 & 规则', en: 'System & Rules', color: 'var(--c-system)' },
  mcp:     { zh: 'MCP & Skills 定义', en: 'MCP & Skills', color: 'var(--c-mcp)' },
  summary: { zh: '压缩摘要 / Checkpoint', en: 'Compact Summary', color: 'var(--c-summary)' },
  chat:    { zh: '用户与助手对话', en: 'Chat Dialogue', color: 'var(--c-chat)' },
  files:   { zh: '已读源码文件', en: 'Files Read', color: 'var(--c-files)' },
  tools:   { zh: '工具与终端输出', en: 'Tool Outputs', color: 'var(--c-tools)' },
  pinned:  { zh: '已 Pin 核心记忆', en: 'Pinned Memory', color: 'var(--c-pinned)' },
  other:   { zh: '其他', en: 'Other', color: 'var(--c-other)' },
};

const I18N = {
  zh: {
    waiting: '等待对话开始…',
    running: '运行中',
    levels: { green: '安全', yellow: 'L1 预警', orange: 'L3 临界', red: '近强压上限' },
    handoffBtn: '⚡ 无损交接开新对话',
    copyBtn: '复制 /compact',
    copiedBtn: '✓ 已复制',
    labels: {
      tNavMeter: '仪表盘',
      tNavPolicy: '动态策略',
      tNavSurgeon: '手术台',
      tNavVault: '归档记忆',
      tMatrixLabel: '100 格上下文点阵',
      tKpiCache: 'KV 缓存',
      tKpiSaved: '预计省额',
      tKpiBurn: '燃烧率',
      tKpiSteps: '步数',
      tCatTitle: '分类构成拆解',
      tEventTitle: '实时拦截与交接日志',
      tTipsTitle: '💡 200K 量价双杀与动态压缩说明',
      tAutoSilentTitle: '全自动静默归档与交接',
      tAutoSilentDesc: '触及 L1/L2 自动归档与写检查点，触及 L3 自动创建 0-Token 纯净交接会话',
      tCapTitle: '上下文窗口上限基准',
      tPhaseTitle: '任务阶段动态策略',
      tAutoPhase: '自动识别',
      tScopeSession: '仅对当前会话生效',
    },
    scopeIsolated: '独立配置',
    scopeGlobal: '跟随全局',
    resetSessionBtn: '恢复全局',
    scopeConfirmTitle: '⚠️ 切换为全局生效模式？',
    scopeConfirmBody: '取消「仅对当前会话生效」后，后续对上下文上限、阶段与 L0–L3 阈值的修改将写入<strong>全局默认配置</strong>：<ul><li>所有未单独覆写的其他会话都会同步生效；</li><li>若调低上限或收紧阈值，其他高水位会话可能会因此触发自动压缩或新建交接会话。</li></ul>',
    scopeConfirmCancel: '保持仅当前会话',
    scopeConfirmOk: '知晓后果，切换全局',
    tips: [
      '<strong>200K 费率翻倍红线</strong>：Pro 模型越过 200K 触发长上下文阶梯计费（最高 2x），逼近 256K 还会被强制压缩击穿 KV-Cache。',
      '<strong>L0 事前真压缩（默认开启）</strong>：命令护盾 + 读文件护盾在工具执行前截断大输出与超长文件，源头减少进入上下文的 Token 并归档 FTS5。',
      '<strong>L1/L2 归档层 + L3 真清零</strong>：L1/L2 负责无损归档、维护 CHECKPOINT.md 与提醒模型（不改写已发送历史）；L3 触及红线自动开 0-Token 纯净交接会话。',
    ],
    langBtn: 'EN',
  },
  en: {
    waiting: 'Waiting for conversation…',
    running: 'Active',
    levels: { green: 'Safe', yellow: 'L1 Watch', orange: 'L3 Cliff', red: 'Near Cap' },
    handoffBtn: '⚡ Clean Handoff Chat',
    copyBtn: 'Copy /compact',
    copiedBtn: '✓ Copied',
    labels: {
      tNavMeter: 'Meter',
      tNavPolicy: 'Policy',
      tNavSurgeon: 'Surgeon',
      tNavVault: 'Archive',
      tMatrixLabel: '100-Cell Context Matrix',
      tKpiCache: 'KV Cache',
      tKpiSaved: 'Est. saved',
      tKpiBurn: 'Burn Rate',
      tKpiSteps: 'Steps',
      tCatTitle: 'Category Breakdown',
      tEventTitle: 'Live Intercept & Handoff Log',
      tTipsTitle: '💡 200K Cliff & Dynamic Compaction Guide',
      tAutoSilentTitle: 'Silent Auto-Archive & Handoff',
      tAutoSilentDesc: 'Auto-archives & writes CHECKPOINT at L1/L2; spins up a 0-token clean handoff chat at L3',
      tCapTitle: 'Context Window Ceiling',
      tPhaseTitle: 'Phase-Aware Dynamic Strategy',
      tAutoPhase: 'Auto-detect',
      tScopeSession: 'Current session only',
    },
    scopeIsolated: 'Isolated',
    scopeGlobal: 'Global',
    resetSessionBtn: 'Reset All',
    scopeConfirmTitle: '⚠️ Switch to Global Mode?',
    scopeConfirmBody: 'Turning off "Current session only" writes subsequent ceiling, phase, and L0–L3 edits to <strong>global defaults</strong>:<ul><li>All other sessions without isolated overrides will update immediately;</li><li>Lowering the ceiling or tightening thresholds may trigger auto-compaction or handoff chats in other high-usage sessions.</li></ul>',
    scopeConfirmCancel: 'Keep Session Only',
    scopeConfirmOk: 'Switch to Global',
    tips: [
      '<strong>200K Pricing Cliff</strong>: Crossing 200K doubles Pro input/cache rates; hitting ~256K forces compaction and shatters KV-Cache.',
      '<strong>L0 Pre-Context True Compression</strong>: Command Shield + Read Shield truncate noisy output & oversized files before they enter context, archiving raw logs to SQLite FTS5.',
      '<strong>L1/L2 Archive Layer + L3 True Reset</strong>: L1/L2 archive stale blocks & maintain CHECKPOINT.md (cannot rewrite already-sent history); L3 creates a fresh 0-token handoff chat.',
    ],
    langBtn: '中',
  },
};

let currentLang = 'zh';
let activeTab = 'meter';
let highlightCat = null;
let surgeonFilter = 'all';
let surgeonSort = 'tokens';
let surgeonQuery = '';
let dismissedGuardKey = '';

function switchTab(tabName) {
  if (!tabName) return;
  activeTab = tabName;
  document.querySelectorAll('.tab-btn').forEach((b) => b.classList.toggle('active', b.dataset.tab === activeTab));
  document.querySelectorAll('.tab-pane').forEach((p) => p.classList.toggle('hidden', p.id !== `tab-${activeTab}`));
  if (currentState && !currentState.empty) {
    if (activeTab === 'policy') renderPolicy(currentState);
    else if (activeTab === 'surgeon') renderSurgeon(currentState);
    else if (activeTab === 'vault') renderVault(currentState);
  }
}
let currentState = null;
let polling = false;
let pendingRepoll = false;
let mutationSeq = 0;
let pollTimer = null;
let pollFailCount = 0;
let hintTimer = null;
const autoSwitchedCids = new Set();
let lastRenderedCid = '';
let lastFtsItems = null;
let lastHandoffBannerSig = '';
let lastUsageSummary = null;
let usageChartMode = 'ab';
let abBaselineSelection = 'auto';
let abShieldedSelection = 'auto';
let abManualSelected = false;
let abCreating = false;
let dotCells = [];
let dotCellMeta = [];

const MEM_KIND_EN = {
  '决策': 'Decision',
  '约束': 'Constraint',
  '修改文件': 'Files',
  '已排除坑点': 'Pitfall',
  '待办': 'TODO',
};
function localizeMemKind(kind) {
  return currentLang === 'en' ? (MEM_KIND_EN[kind] || kind) : kind;
}

function t() { return I18N[currentLang] || I18N.zh; }
function tr(zh, en) { return currentLang === 'en' ? en : zh; }

const I18N_DOM = {
  zh: {
    loadingChat: '正在读取当前对话…',
    scopeTip: '开启后，上限、阶段与压缩阈值调整仅隔离作用于当前会话，不影响其他会话',
    maxCycleTip: '点击循环切换 200K / 500K / 1M',
    maxCustomTip: '自定义上下文上限（支持如 300k、1.5m、128000）',
    customMaxPh: '自定义，如 300k / 1.5M / 128000',
    policyCustomMaxPh: '自定义，如 300k / 1.5M',
    applyBtn: '应用',
    applySessionBtn: '仅当前',
    applyGlobalBtn: '设为全局',
    globalDefaultLbl: '全局默认:',
    curShortLbl: '当前',
    globalShortLbl: '全局',
    policyCapIsoHint: '当前会话使用独立上限',
    fitModelLimit: '适配模型上限',
    markL1Tip: 'L1 观测归档',
    markL2Tip: 'L2 滚动归档',
    markL3Tip: 'L3 红线 / 自动交接',
    dotEachPct: '每格 = 1%',
    sparkTitle: '近期 Token 趋势（虚线为上限 · 绿区为缓存命中）',
    currencyTip: '点击切换人民币 / 美元',
    costLbl: '费用',
    cacheSaveTip: 'KV-Cache 命中相对未命中节省的费用',
    cacheSaveLbl: '缓存省',
    compactLbl: '宿主压缩',
    branchBtn: '分支',
    branchTip: '指定分支聚焦目标开新会话',
    branchGoalPh: '输入新会话聚焦目标（如：只聚焦修登录超时），再点无损交接…',
    handoffModelLbl: '跨模型交接',
    handoffModelTip: '换模型时直接通过无损交接开 0-Token 新会话，避免旧对话重算全量历史',
    cacheGuardCta: '⚡ 无损交接',
    dismissTip: '暂时忽略',
    updateApplyBtn: '一键更新',
    updateNotesBtn: '日志',
    updateDismissTip: '忽略此版本',
    maintTitle: '更新与诊断',
    checkUpdatesLbl: '自动检测 GitHub 新版本（每 24h 只读检查）',
    btnCheckUpdateNow: '检查更新',
    btnExportReport: '导出诊断报告',
    catAll: '全类',
    catFiles: '文件',
    catTools: '工具',
    catChat: '对话',
    btnBatchMaskLow: '一键归档低分块',
    btnBatchRestoreAll: '批量恢复已压块',
    modalLoadMore: '+400行',
    modalCopyBtn: '复制',
    clearHighlight: '取消高亮',
    usageSummaryTitle: '📊 本地多会话用量总览（近 7 天）',
    usageSummaryHint: '正在加载本机近 7 天会话用量…',
    l0Title: 'L0 事前真压缩护盾（命令 + 读文件）',
    l0Desc: '工具执行前拦截大输出与超长文件，源头减少进入上下文的 Token 并归档 FTS5',
    readShieldLbl: '大文件读取护盾（默认单次限 400 行）',
    dedupLbl: '拦截未变更文件重复读取',
    l1Title: 'L1 观测归档阈值',
    keepTurnsLbl: '工作尾保护',
    l2Title: 'L2 滚动归档与检查点',
    cacheAlignLbl: '滞回批处理保护 KV-Cache 前缀',
    l3Title: 'L3 高水位自动交接',
    l3Handoff: '无损开新会话',
    l3InSession: '引导 /compact',
    autoSwitchLbl: 'L3 创建后自动切换到新对话',
    safeBoundaryLbl: '安全边界优雅收尾（防长任务双写冲突）',
    autoRelayLbl: '长任务自动接力（新会话直接续跑待办）',
    maxRelayLbl: '最大连续接力棒数',
    dryRunTitle: 'Dry-Run 归档差异预览',
    btnRunL1: '立即执行 L1 归档',
    btnRunL2: '立即执行 L2 归档',
    surgeonTitle: '上下文手术台',
    sfAll: '全部',
    sfActive: '活跃',
    sfPinned: '已锁',
    sfMasked: '已压',
    surgeonSearchPh: '过滤块标题、文件路径、内容…',
    sortLbl: '排序',
    sortTokens: 'Token ↓',
    sortScore: '保留分 ↑',
    sortRecent: '最新 ↓',
    guidedTitle: '压缩聚焦摘要（可选）',
    copyGuidedBtn: '复制摘要',
    archTitle: 'SQLite FTS5 可逆归档检索',
    ftsPh: 'BM25 全文检索（如 error, diff, test）…',
    searchBtn: '搜索',
    memTitle: '结构化工作记忆 (CHECKPOINT)',
    viewMdBtn: '预览 MD',
    copyMdBtn: '复制 MD',
    memOptDecision: '决策',
    memOptConstraint: '约束',
    memOptFile: '文件',
    memOptPitfall: '避坑',
    memOptTodo: '待办',
    memInputPh: '输入需跨压缩保留的核心不变量…',
    histTitle: '压缩与交接审计历史',
    modalDefaultTitle: '归档原文',
    closeBtn: '关闭',
  },
  en: {
    loadingChat: 'Loading active conversation…',
    scopeTip: 'When enabled, cap, phase & threshold edits apply only to this session',
    maxCycleTip: 'Click to cycle 200K / 500K / 1M',
    maxCustomTip: 'Custom context ceiling (e.g. 300k, 1.5m, 128000)',
    customMaxPh: 'Custom, e.g. 300k / 1.5M / 128000',
    policyCustomMaxPh: 'Custom, e.g. 300k / 1.5M',
    applyBtn: 'Apply',
    applySessionBtn: 'This Chat',
    applyGlobalBtn: 'Set Global',
    globalDefaultLbl: 'Global:',
    curShortLbl: 'Current',
    globalShortLbl: 'Global',
    policyCapIsoHint: 'This chat uses an isolated cap',
    fitModelLimit: 'Fit Model Limit',
    markL1Tip: 'L1 Archive Watch',
    markL2Tip: 'L2 Rolling Archive',
    markL3Tip: 'L3 Ceiling / Auto-Handoff',
    dotEachPct: '1 cell = 1%',
    sparkTitle: 'Recent Token Trend (dashed = cap · green = cache hit)',
    currencyTip: 'Click to switch CNY / USD',
    costLbl: 'Cost',
    cacheSaveTip: 'Estimated savings from KV-Cache hits',
    cacheSaveLbl: 'Cache Saved',
    compactLbl: 'Compacts',
    branchBtn: 'Branch',
    branchTip: 'Start a fresh branched chat with a focus goal',
    branchGoalPh: 'Enter focus goal for the new branch chat, then click Handoff…',
    handoffModelLbl: 'Target Model',
    handoffModelTip: 'Switch models via a fresh 0-token handoff to avoid recomputing full history',
    cacheGuardCta: '⚡ Handoff',
    dismissTip: 'Dismiss',
    updateApplyBtn: 'Update',
    updateNotesBtn: 'Notes',
    updateDismissTip: 'Skip this version',
    maintTitle: 'Updates & Diagnostics',
    checkUpdatesLbl: 'Auto-check GitHub Releases (read-only every 24h)',
    btnCheckUpdateNow: 'Check Updates',
    btnExportReport: 'Export Report',
    catAll: 'All',
    catFiles: 'Files',
    catTools: 'Tools',
    catChat: 'Chat',
    btnBatchMaskLow: 'Archive Low-Score',
    btnBatchRestoreAll: 'Restore Archived',
    modalLoadMore: '+400 lines',
    modalCopyBtn: 'Copy',
    clearHighlight: 'Clear',
    usageSummaryTitle: '📊 Local Multi-Session Usage (7D)',
    usageSummaryHint: 'Loading local 7-day session usage…',
    l0Title: 'L0 Pre-Context Shield (Commands + File Reads)',
    l0Desc: 'Truncates huge command outputs & long files before entering context, archiving raw to FTS5',
    readShieldLbl: 'Large File Read Shield (default 400 lines/call)',
    dedupLbl: 'Block duplicate full reads of unchanged files',
    l1Title: 'L1 Archive Threshold',
    keepTurnsLbl: 'Recent Tail Protection',
    l2Title: 'L2 Rolling Archive & Checkpoint',
    cacheAlignLbl: 'Hysteresis batching to protect KV-Cache prefix',
    l3Title: 'L3 High-Watermark Auto-Handoff',
    l3Handoff: 'Clean New Chat',
    l3InSession: 'Guide /compact',
    autoSwitchLbl: 'Auto-switch to new chat after L3 handoff',
    safeBoundaryLbl: 'Safe-boundary wrap-up (prevents mid-turn dual writes)',
    autoRelayLbl: 'Long-task Auto-Relay (resume remaining TODOs automatically)',
    maxRelayLbl: 'Max consecutive auto-relay hops',
    dryRunTitle: 'Dry-Run Archive Preview',
    btnRunL1: 'Run L1 Archive',
    btnRunL2: 'Run L2 Archive',
    surgeonTitle: 'Context Surgeon',
    sfAll: 'All',
    sfActive: 'Active',
    sfPinned: 'Pinned',
    sfMasked: 'Archived',
    surgeonSearchPh: 'Filter block title, file path, snippet…',
    sortLbl: 'Sort',
    sortTokens: 'Tokens ↓',
    sortScore: 'Score ↑',
    sortRecent: 'Recent ↓',
    guidedTitle: 'Compact Focus Summary (Optional)',
    copyGuidedBtn: 'Copy Summary',
    archTitle: 'SQLite FTS5 Reversible Archive',
    ftsPh: 'BM25 full-text search (e.g. error, diff, test)…',
    searchBtn: 'Search',
    memTitle: 'Structured Memory (CHECKPOINT)',
    viewMdBtn: 'Preview MD',
    copyMdBtn: 'Copy MD',
    memOptDecision: 'Decision',
    memOptConstraint: 'Constraint',
    memOptFile: 'File',
    memOptPitfall: 'Pitfall',
    memOptTodo: 'Todo',
    memInputPh: 'Add an invariant to preserve across handoffs…',
    histTitle: 'Archive & Handoff Audit History',
    modalDefaultTitle: 'Archived Content',
    closeBtn: 'Close',
  },
};

function fmtK(n) {
  if (!n) return '0K';
  if (n >= 1000000) return `${(n / 1000000).toFixed(2)}M`;
  if (n >= 1000) return `${(n / 1000).toFixed(1)}K`;
  return String(n);
}

function fmtCap(n) {
  if (!n) return '200K';
  if (n >= 1000000) {
    const m = n / 1000000;
    return `${Number.isInteger(m) ? m : Number(m.toFixed(2))}M`;
  }
  const k = n / 1000;
  return `${Number.isInteger(k) ? k : Number(k.toFixed(1))}K`;
}

function fmtTime(ms) {
  try { return new Date(ms).toTimeString().slice(0, 8); } catch { return ''; }
}

function esc(s) {
  return String(s || '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function parseRgb(str) {
  if (!str) return null;
  const s = String(str).trim();
  const m = s.match(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i);
  if (m) return [Number(m[1]), Number(m[2]), Number(m[3])];
  const hex = s.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
  if (hex) {
    let h = hex[1];
    if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
    return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
  }
  return null;
}

const DARK_THEME_STORAGE_KEY = 'context_pilot_dark_theme_v1';
let currentDarkTheme = (() => {
  try {
    const saved = localStorage.getItem(DARK_THEME_STORAGE_KEY);
    if (saved === 'slate' || saved === 'obsidian') return saved;
  } catch {}
  return 'obsidian';
})();
let hostIsDark = true;

function updateThemeButtonUi() {
  const btn = el('themeToggleBtn');
  if (!btn) return;
  btn.classList.toggle('hidden', !hostIsDark);
  btn.textContent = currentLang === 'en' ? 'Theme' : '主题';
  const curName = currentDarkTheme === 'slate'
    ? (currentLang === 'en' ? 'Classic Slate' : '深蓝灰')
    : (currentLang === 'en' ? 'Obsidian' : '纯黑曜石');
  btn.title = currentLang === 'en'
    ? `Switch dark theme (current: ${curName})`
    : `切换暗黑风格（当前：${curName}）`;
}

function syncTheme() {
  const hostBg = getComputedStyle(document.documentElement).getPropertyValue('--background').trim();
  const rgb = parseRgb(hostBg);
  if (rgb) {
    const lum = 0.299 * rgb[0] + 0.587 * rgb[1] + 0.114 * rgb[2];
    hostIsDark = lum < 128;
  } else {
    const isLight = window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches;
    hostIsDark = !isLight;
  }
  const attr = hostIsDark ? (currentDarkTheme === 'slate' ? 'dark' : 'obsidian') : 'light';
  document.documentElement.setAttribute('data-theme', attr);
  updateThemeButtonUi();
}

window.addEventListener('message', (e) => {
  if (e.data?.type === 'theme-change') setTimeout(syncTheme, 20);
});
syncTheme();

async function apiFetch(path, opts) {
  if (sidecar?.fetch) return sidecar.fetch(path, opts);
  return fetch(path, opts);
}

function setHint(text, tone = '', ms = 3500) {
  const box = el('actionHint');
  box.textContent = text;
  box.className = tone ? `status-hint ${tone}` : 'status-hint';
  clearTimeout(hintTimer);
  if (ms > 0) {
    hintTimer = setTimeout(() => { box.textContent = ''; box.className = 'status-hint'; }, ms);
  }
}

function applyLangTexts() {
  const dict = t();
  const domDict = I18N_DOM[currentLang] || I18N_DOM.zh;
  document.documentElement.lang = currentLang === 'en' ? 'en' : 'zh-CN';
  el('langBtn').textContent = dict.langBtn;
  el('handoffBtn').textContent = dict.handoffBtn;
  if (!el('copyBtn').classList.contains('copied')) el('copyBtn').textContent = dict.copyBtn;
  el('tipsList').innerHTML = dict.tips.map((x) => `<li>${x}</li>`).join('');
  for (const [id, text] of Object.entries(dict.labels || {})) {
    const node = el(id);
    if (node) node.textContent = text;
  }
  document.querySelectorAll('[data-i18n]').forEach((node) => {
    const key = node.dataset.i18n;
    if (domDict[key] !== undefined) node.textContent = domDict[key];
  });
  document.querySelectorAll('[data-i18n-ph]').forEach((node) => {
    const key = node.dataset.i18nPh;
    if (domDict[key] !== undefined) node.placeholder = domDict[key];
  });
  document.querySelectorAll('[data-i18n-title]').forEach((node) => {
    const key = node.dataset.i18nTitle;
    if (domDict[key] !== undefined) node.title = domDict[key];
  });
  if (el('resetSessionBtn')) el('resetSessionBtn').textContent = dict.resetSessionBtn;
  if (el('scopeConfirmTitle')) el('scopeConfirmTitle').textContent = dict.scopeConfirmTitle;
  if (el('scopeConfirmBody')) el('scopeConfirmBody').innerHTML = dict.scopeConfirmBody;
  if (el('scopeConfirmCancel')) el('scopeConfirmCancel').textContent = dict.scopeConfirmCancel;
  if (el('scopeConfirmOk')) el('scopeConfirmOk').textContent = dict.scopeConfirmOk;
  renderHandoffPickers();
  renderGuideDrawer();
  updateThemeButtonUi();
}

// ---------- Usage Guide Drawer (Scheme A) ----------
const GUIDE_SEEN_KEY = 'context_pilot_guide_seen_v1';
let guideOpen = false;
let guideSection = 'basics';

function syncGuideNewDot() {
  const dot = el('helpNewDot');
  if (!dot) return;
  let seen = false;
  try { seen = localStorage.getItem(GUIDE_SEEN_KEY) === '1'; } catch {}
  dot.classList.toggle('hidden', seen);
}

function setGuideOpen(open) {
  guideOpen = Boolean(open);
  const drawer = el('guideDrawer');
  const btn = el('helpGuideBtn');
  const shell = document.querySelector('.shell');
  if (drawer) drawer.classList.toggle('hidden', !guideOpen);
  if (btn) btn.classList.toggle('active', guideOpen);
  if (shell) shell.classList.toggle('guide-open', guideOpen);
  if (guideOpen) {
    try { localStorage.setItem(GUIDE_SEEN_KEY, '1'); } catch {}
    syncGuideNewDot();
    renderGuideDrawer();
  }
}

function renderGuideDrawer() {
  const isEn = currentLang === 'en';
  if (el('helpGuideLabel')) el('helpGuideLabel').textContent = isEn ? 'Guide' : '指南';
  if (el('helpGuideBtn')) el('helpGuideBtn').title = isEn ? 'Open Quick-Start Usage Guide' : '查看 ContextPilot 使用方法速查';
  if (el('guideTitle')) el('guideTitle').textContent = isEn ? 'ContextPilot Quick Guide' : 'ContextPilot 使用方法速查';
  if (el('closeGuideBtn')) el('closeGuideBtn').textContent = isEn ? 'Close ✕' : '关闭 ✕';

  const tabLabels = isEn
    ? { basics: 'Basics & Cap', actions: '3 Actions', l3: 'L3 & Relay' }
    : { basics: '基础与上限', actions: '三大按钮', l3: 'L3 与接力' };
  document.querySelectorAll('.guide-tab-btn').forEach((b) => {
    const k = b.dataset.gsec;
    if (tabLabels[k]) b.textContent = tabLabels[k];
    b.classList.toggle('active', k === guideSection);
  });

  const body = el('guideBody');
  if (!body) return;

  if (guideSection === 'basics') {
    body.innerHTML = isEn
      ? `
        <div class="guide-card">
          <div class="guide-card-head">
            <span>🔒 Only apply to this chat</span>
            <span class="guide-pill">Default ON</span>
          </div>
          <p class="guide-text">Each conversation has an isolated context config. When checked, ceiling, phase, and L1/L2/L3 changes affect <strong>only the current chat</strong> without triggering handoffs in other chats. Click <strong>Reset Global</strong> anytime to revert.</p>
        </div>
        <div class="guide-card">
          <div class="guide-card-head"><span>📏 Context Ceiling (200K / 500K / Custom)</span></div>
          <ul class="guide-list">
            <li><strong>Click the cap chip (e.g. 200K)</strong>: steps upward first (<span class="guide-code">200K → 500K → 200K</span> under Antigravity's 512K host limit; auto-unlocks <span class="guide-code">1M</span> when the host raises its limit).</li>
            <li><strong>Click ✎ beside it</strong>: enter any custom cap (e.g. <span class="guide-code">300k</span>, <span class="guide-code">128000</span>) and choose <em>This Chat</em> or <em>Set Global</em>.</li>
            <li><strong>Why 200K by default?</strong> Most frontier models charge 2x above 200K and suffer attention decay; 200K is the cost/quality sweet spot.</li>
          </ul>
        </div>
        <div class="guide-card">
          <div class="guide-card-head"><span>🧭 4 Tabs at a Glance (Click to Jump)</span></div>
          <div class="guide-grid">
            <button type="button" class="guide-jump-card" data-jump-tab="meter"><strong>Meter</strong><span>Watermark, cost & handoff</span></button>
            <button type="button" class="guide-jump-card" data-jump-tab="policy"><strong>Policy</strong><span>Thresholds & L3 auto-relay</span></button>
            <button type="button" class="guide-jump-card" data-jump-tab="surgeon"><strong>Surgeon</strong><span>Pin or fold token hogs</span></button>
            <button type="button" class="guide-jump-card" data-jump-tab="vault"><strong>Vault</strong><span>Search archives & memory</span></button>
          </div>
        </div>`
      : `
        <div class="guide-card">
          <div class="guide-card-head">
            <span>🔒 仅对当前会话生效</span>
            <span class="guide-pill">默认开启</span>
          </div>
          <p class="guide-text">每个对话拥有独立隔离环境。勾选时，修改上下文上限、阶段或 L1/L2/L3 阈值<strong>只作用于当前会话</strong>，绝不会误触发其他并发对话新建会话。点右侧「恢复全局」可一键还原默认。</p>
        </div>
        <div class="guide-card">
          <div class="guide-card-head"><span>📏 上下文上限设置（200K / 500K / 自定义）</span></div>
          <ul class="guide-list">
            <li><strong>点击数字芯片（如 200K）</strong>：优先向上切大档位（当前 512K 宿主上限下按 <span class="guide-code">200K → 500K → 200K</span> 循环；未来宿主放宽自动解锁 <span class="guide-code">1M</span>）。</li>
            <li><strong>点击右侧 ✎</strong>：输入任意自定义值（如 <span class="guide-code">300k</span>、<span class="guide-code">128000</span>），点「仅当前」隔离生效或「设为全局」同步为新会话默认值。</li>
            <li><strong>为什么默认 200K？</strong>多数模型超 200K 会触发 2 倍计费且注意力衰减，200K 是性价比与质量黄金线。</li>
          </ul>
        </div>
        <div class="guide-card">
          <div class="guide-card-head"><span>🧭 四大页面速查（点击直达）</span></div>
          <div class="guide-grid">
            <button type="button" class="guide-jump-card" data-jump-tab="meter"><strong>仪表盘</strong><span>看水位、成本与交接</span></button>
            <button type="button" class="guide-jump-card" data-jump-tab="policy"><strong>动态策略</strong><span>调阈值与 L3 自动接力</span></button>
            <button type="button" class="guide-jump-card" data-jump-tab="surgeon"><strong>手术台</strong><span>置顶/折叠 Token 大户</span></button>
            <button type="button" class="guide-jump-card" data-jump-tab="vault"><strong>归档记忆</strong><span>搜归档原文与记忆</span></button>
          </div>
        </div>`;
  } else if (guideSection === 'actions') {
    body.innerHTML = isEn
      ? `
        <div class="guide-card highlight">
          <div class="guide-card-head"><span>⚡ Clean Handoff (New Chat)</span><span class="guide-pill accent">Recommended</span></div>
          <p class="guide-text">Packages your goal, modified files, Git status, and pinned memory into a structured brief, then opens a <strong>fresh 0-Token chat</strong> to continue seamlessly. You can also switch model/thinking effort right below.</p>
        </div>
        <div class="guide-card">
          <div class="guide-card-head"><span>🌿 Branch</span></div>
          <p class="guide-text">Opens a focus-goal input (e.g. <span class="guide-code">Focus only on login timeout</span>), then click Clean Handoff to fork a dedicated sub-task chat without polluting your main thread.</p>
        </div>
        <div class="guide-card">
          <div class="guide-card-head"><span>📋 Copy /compact</span></div>
          <p class="guide-text">Want to stay inside the <strong>same chat thread</strong>? Click to copy a phase-tailored <span class="guide-code">/compact</span> command, then paste and send it in chat to compress history in place.</p>
        </div>`
      : `
        <div class="guide-card highlight">
          <div class="guide-card-head"><span>⚡ 无损交接开新对话</span><span class="guide-pill accent">主力推荐</span></div>
          <p class="guide-text">一键把当前目标、已改文件、Git 状态和置顶记忆打包为结构化交接单，<strong>开一个 0-Token 全新对话无缝续聊</strong>。旧对话冗余上下文彻底清零，还能在下方顺手切换目标模型与思考强度。</p>
        </div>
        <div class="guide-card">
          <div class="guide-card-head"><span>🌿 分支（聚焦探索 / 对比方案）</span></div>
          <p class="guide-text">点击展开「聚焦目标」输入框（如 <span class="guide-code">只聚焦修登录超时</span>），再点无损交接。会基于当前进度派生一条专注子任务的新对话，<strong>不打断也不污染主线上下文</strong>。</p>
        </div>
        <div class="guide-card">
          <div class="guide-card-head"><span>📋 复制 /compact（原对话内压缩）</span></div>
          <p class="guide-text">想留在<strong>同一条聊天记录里</strong>不换新对话时使用：点击复制带当前阶段保护规则的定制 <span class="guide-code">/compact</span> 指令，粘贴到聊天框发送即可触发宿主原地压缩。</p>
        </div>`;
  } else {
    body.innerHTML = isEn
      ? `
        <div class="guide-card highlight">
          <div class="guide-card-head"><span>🚀 Clean Handoff (New Chat)</span><span class="guide-pill accent">Auto-Relay</span></div>
          <p class="guide-text">At L3 threshold (default 90%), ContextPilot wraps up at a safe turn boundary and opens a fresh 0-Token chat inheriting your cap & memory.</p>
          <div class="guide-callout"><strong>Long-task Auto-Relay (default ON when selected):</strong> The fresh chat automatically resumes remaining TODOs without manual nudging (default max 5 hops safety cap).</div>
        </div>
        <div class="guide-card">
          <div class="guide-card-head"><span>💬 Guided /compact</span></div>
          <p class="guide-text">Never opens a new chat automatically. When hitting L3, a notice banner appears on the Meter so you can copy & send <span class="guide-code">/compact</span> to compress in place.</p>
        </div>
        <div class="guide-card">
          <div class="guide-card-head"><span>⚙️ Where to Switch</span></div>
          <p class="guide-text">Go to <strong>Policy → L3 High-Watermark Auto-Handoff</strong> to switch modes, tune the threshold (72%–95%), or adjust max relay hops (1–10).</p>
        </div>`
      : `
        <div class="guide-card highlight">
          <div class="guide-card-head"><span>🚀 无损开新会话（L3 推荐模式）</span><span class="guide-pill accent">自动接力</span></div>
          <p class="guide-text">水位达 L3（默认 90%）时，先在安全边界保存进度并收尾，本轮结束后自动创建纯净新会话并继承上限与记忆。</p>
          <div class="guide-callout"><strong>默认联动「长任务自动接力」：</strong>选择此模式时自动勾选接力开关，新会话收到交接单后会<strong>直接继续执行剩余待办</strong>（默认最多连续 5 棒防死循环），长任务不断档。</div>
        </div>
        <div class="guide-card">
          <div class="guide-card-head"><span>💬 引导 /compact（原地压缩模式）</span></div>
          <p class="guide-text">适合偏好单对话到底的场景：触及 L3 红线时<strong>不会自动开新对话</strong>，而是在仪表盘弹出提示条，点「复制 /compact」并粘贴发送到聊天框，手动在原对话内压缩历史。</p>
        </div>
        <div class="guide-card">
          <div class="guide-card-head"><span>⚙️ 切换入口</span></div>
          <p class="guide-text">在 <strong>动态策略 → L3 高水位自动交接</strong> 中随时切换上述两种模式，自由调节触发阈值（72%~95%）和最大接力棒数（1~10 棒）。</p>
        </div>`;
  }

  body.querySelectorAll('.guide-jump-card').forEach((card) => {
    card.onclick = () => {
      const targetTab = card.dataset.jumpTab;
      setGuideOpen(false);
      if (targetTab) switchTab(targetTab);
    };
  });
}

const HANDOFF_EFFORT_OPTIONS = [
  { value: 'auto',   zh: '默认强度', en: 'Default', shortZh: '默认', shortEn: 'Auto',  badge: 'Auto' },
  { value: 'low',    zh: '低 (Low)',    en: 'Low',     shortZh: '低',   shortEn: 'Low',   badge: 'Low' },
  { value: 'medium', zh: '中 (Medium)', en: 'Medium',  shortZh: '中',   shortEn: 'Med',   badge: 'Med' },
  { value: 'high',   zh: '高 (High)',   en: 'High',    shortZh: '高',   shortEn: 'High',  badge: 'High' },
  { value: 'xhigh',  zh: '极高 (XHigh)', en: 'XHigh',  shortZh: '极高', shortEn: 'XHigh', badge: 'XHigh' },
];

const FAMILY_LABELS = {
  Gemini: { zh: 'Gemini 系列', en: 'Gemini' },
  Claude: { zh: 'Claude 系列', en: 'Claude' },
  OpenAI: { zh: 'OpenAI 系列', en: 'OpenAI' },
  Other:  { zh: '其他模型',   en: 'Other Models' },
};

let discoveredModels = [];
let lastDiscoveredModelsSig = '';
let handoffTargetModel = (() => {
  try {
    const saved = localStorage.getItem('cp_handoff_model') || 'same';
    if (saved === 'pro' || saved === 'flash' || saved === 'flash_lite') return 'same';
    return saved || 'same';
  } catch { return 'same'; }
})();

let handoffThinkingEffort = (() => {
  try {
    const saved = localStorage.getItem('cp_handoff_effort') || 'auto';
    return HANDOFF_EFFORT_OPTIONS.some((o) => o.value === saved) ? saved : 'auto';
  } catch { return 'auto'; }
})();

function getSameModelOption() {
  return {
    value: 'same',
    zh: '保持当前模型',
    en: 'Keep current',
    badge: '',
    efforts: ['auto', 'low', 'medium', 'high', 'xhigh'],
  };
}

function getActiveHandoffModelMap() {
  const map = new Map();
  map.set('same', getSameModelOption());
  for (const m of discoveredModels) {
    if (!m || !m.value) continue;
    map.set(m.value, {
      value: m.value,
      zh: m.label || m.value,
      en: m.label || m.value,
      family: m.family || 'Other',
      badge: m.badge || '',
      efforts: Array.isArray(m.efforts) && m.efforts.length
        ? m.efforts
        : ['auto', 'low', 'medium', 'high', 'xhigh'],
    });
  }
  return map;
}

function updateDiscoveredModels(list) {
  const arr = Array.isArray(list) ? list : [];
  const sig = arr.map((m) => `${m.value}:${(m.efforts || []).join(',')}`).join('|');
  if (sig === lastDiscoveredModelsSig) return;
  lastDiscoveredModelsSig = sig;
  discoveredModels = arr;
  renderHandoffPickers();
}

function closeAllHandoffDropdowns() {
  for (const id of ['handoffModelDropdown', 'handoffEffortDropdown']) {
    const box = el(id);
    if (!box) continue;
    box.classList.remove('is-open');
    const trig = box.querySelector('.cp-dropdown-trigger');
    const menu = box.querySelector('.cp-dropdown-menu');
    if (trig) trig.setAttribute('aria-expanded', 'false');
    if (menu) menu.classList.add('hidden');
  }
}

function toggleHandoffDropdown(boxId) {
  const box = el(boxId);
  if (!box) return;
  const wasOpen = box.classList.contains('is-open');
  closeAllHandoffDropdowns();
  if (wasOpen) return;
  const trig = box.querySelector('.cp-dropdown-trigger');
  const menu = box.querySelector('.cp-dropdown-menu');
  if (!trig || !menu) return;
  box.classList.add('is-open');
  trig.setAttribute('aria-expanded', 'true');
  menu.classList.remove('hidden', 'open-up');
  const rect = trig.getBoundingClientRect();
  const spaceBelow = window.innerHeight - rect.bottom;
  if (spaceBelow < 210 && rect.top > spaceBelow) {
    menu.classList.add('open-up');
  }
}

function renderHandoffPickers() {
  const modelBox = el('handoffModelDropdown');
  const modelValEl = el('handoffModelVal');
  const modelMenu = el('handoffModelMenu');
  const effortBox = el('handoffEffortDropdown');
  const effortValEl = el('handoffEffortVal');
  const effortMenu = el('handoffEffortMenu');
  if (!modelBox || !effortBox) return;

  const isEn = currentLang === 'en';
  const modelMap = getActiveHandoffModelMap();
  if (discoveredModels.length && !modelMap.has(handoffTargetModel)) {
    handoffTargetModel = 'same';
    try { localStorage.setItem('cp_handoff_model', 'same'); } catch {}
  }

  const selectedModel = modelMap.get(handoffTargetModel) || getSameModelOption();
  const allowedEfforts = selectedModel.efforts || ['auto', 'low', 'medium', 'high', 'xhigh'];
  if (!allowedEfforts.includes(handoffThinkingEffort)) {
    handoffThinkingEffort = 'auto';
    try { localStorage.setItem('cp_handoff_effort', 'auto'); } catch {}
  }

  modelBox.dataset.value = handoffTargetModel;
  modelValEl.textContent = isEn ? selectedModel.en : selectedModel.zh;

  const sameOpt = getSameModelOption();
  const sameSel = handoffTargetModel === 'same';
  const modelHtml = [
    `<div class="cp-dropdown-group">${isEn ? 'Current Session' : '当前会话'}</div>`,
    `<button type="button" class="cp-dropdown-opt${sameSel ? ' is-selected' : ''}" role="option" aria-selected="${sameSel}" data-val="same">` +
      `<span class="cp-opt-main"><span class="cp-opt-check">${sameSel ? '✓' : ''}</span><span>${isEn ? sameOpt.en : sameOpt.zh}</span></span>` +
    `</button>`,
  ];

  // Group auto-discovered local models by family
  const grouped = new Map();
  for (const m of discoveredModels) {
    const fam = m.family || 'Other';
    if (!grouped.has(fam)) grouped.set(fam, []);
    grouped.get(fam).push(m);
  }
  for (const [fam, items] of grouped.entries()) {
    const famLbl = FAMILY_LABELS[fam] || { zh: fam, en: fam };
    modelHtml.push(`<div class="cp-dropdown-group">${esc(isEn ? famLbl.en : famLbl.zh)}</div>`);
    for (const item of items) {
      const sel = item.value === handoffTargetModel;
      const badge = item.badge ? `<span class="cp-opt-badge">${esc(item.badge)}</span>` : '';
      modelHtml.push(
        `<button type="button" class="cp-dropdown-opt${sel ? ' is-selected' : ''}" role="option" aria-selected="${sel}" data-val="${esc(item.value)}">` +
          `<span class="cp-opt-main"><span class="cp-opt-check">${sel ? '✓' : ''}</span><span>${esc(item.label || item.value)}</span></span>` +
          badge +
        `</button>`
      );
    }
  }
  if (!discoveredModels.length) {
    modelHtml.push(`<div class="cp-dropdown-group">${isEn ? 'Scanning local models…' : '正在识别本机模型…'}</div>`);
  }
  modelMenu.innerHTML = modelHtml.join('');

  const selectedEffort = HANDOFF_EFFORT_OPTIONS.find((o) => o.value === handoffThinkingEffort) || HANDOFF_EFFORT_OPTIONS[0];
  effortBox.dataset.value = handoffThinkingEffort;
  effortValEl.textContent = isEn
    ? `Think: ${selectedEffort.shortEn}`
    : `思考: ${selectedEffort.shortZh}`;

  const effortHtml = [
    `<div class="cp-dropdown-group">${isEn ? 'Thinking Strength' : '思考强度'}</div>`,
  ];
  for (const opt of HANDOFF_EFFORT_OPTIONS) {
    const enabled = allowedEfforts.includes(opt.value);
    const sel = opt.value === handoffThinkingEffort;
    effortHtml.push(
      `<button type="button" class="cp-dropdown-opt${sel ? ' is-selected' : ''}${enabled ? '' : ' is-disabled'}" role="option" aria-selected="${sel}" ${enabled ? '' : 'disabled'} data-val="${opt.value}">` +
        `<span class="cp-opt-main"><span class="cp-opt-check">${sel ? '✓' : ''}</span><span>${isEn ? opt.en : opt.zh}</span></span>` +
        `<span class="cp-opt-badge">${opt.badge}</span>` +
      `</button>`
    );
  }
  effortMenu.innerHTML = effortHtml.join('');
}

let handoffPickersInitialized = false;

function initHandoffPickers() {
  if (handoffPickersInitialized) {
    renderHandoffPickers();
    return;
  }
  const modelTrig = el('handoffModelTrigger');
  const modelMenu = el('handoffModelMenu');
  const effortTrig = el('handoffEffortTrigger');
  const effortMenu = el('handoffEffortMenu');
  if (!modelTrig || !effortTrig) return;
  handoffPickersInitialized = true;

  modelTrig.addEventListener('click', (e) => {
    e.stopPropagation();
    toggleHandoffDropdown('handoffModelDropdown');
  });
  effortTrig.addEventListener('click', (e) => {
    e.stopPropagation();
    toggleHandoffDropdown('handoffEffortDropdown');
  });

  modelMenu.addEventListener('click', (e) => {
    const btn = e.target.closest('.cp-dropdown-opt');
    if (!btn || btn.disabled) return;
    handoffTargetModel = btn.dataset.val || 'same';
    try { localStorage.setItem('cp_handoff_model', handoffTargetModel); } catch {}
    renderHandoffPickers();
    closeAllHandoffDropdowns();
  });

  effortMenu.addEventListener('click', (e) => {
    const btn = e.target.closest('.cp-dropdown-opt');
    if (!btn || btn.disabled) return;
    handoffThinkingEffort = btn.dataset.val || 'auto';
    try { localStorage.setItem('cp_handoff_effort', handoffThinkingEffort); } catch {}
    renderHandoffPickers();
    closeAllHandoffDropdowns();
  });

  document.addEventListener('click', (e) => {
    if (!e.target.closest('.cp-dropdown')) closeAllHandoffDropdowns();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      closeAllHandoffDropdowns();
      el('refModal')?.classList.add('hidden');
      el('scopeConfirmModal')?.classList.add('hidden');
    }
    const openMenu = document.querySelector('.cp-dropdown.is-open .cp-dropdown-menu');
    if (openMenu && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
      e.preventDefault();
      const opts = [...openMenu.querySelectorAll('.cp-dropdown-opt:not(:disabled)')];
      if (!opts.length) return;
      const curIdx = opts.indexOf(document.activeElement);
      const nextIdx = e.key === 'ArrowDown'
        ? (curIdx + 1 + opts.length) % opts.length
        : (curIdx - 1 + opts.length) % opts.length;
      opts[nextIdx]?.focus();
    }
  });
  renderHandoffPickers();
}

let surgeonCategory = 'all';
let lastStateRevision = '';
let activeModalRef = null;
let latestUpdateInfo = null;

function render(data) {
  if (!data || !data.ok) return;
  if (data.conversationId && data.conversationId !== lastRenderedCid) {
    lastRenderedCid = data.conversationId;
    lastFtsItems = null;
    highlightCat = null;
    surgeonQuery = '';
    if (el('surgeonSearch')) el('surgeonSearch').value = '';
    if (el('ftsInput')) el('ftsInput').value = '';
  }
  currentState = data;
  if (data.version && el('pluginVerBadge')) {
    el('pluginVerBadge').textContent = `v${data.version}`;
  }
  if (el('chkCheckUpdates') && data.config) {
    el('chkCheckUpdates').checked = data.config.checkUpdates !== false;
  }
  if (Array.isArray(data.availableModels)) {
    updateDiscoveredModels(data.availableModels);
  }
  if (data.config?.darkTheme && (data.config.darkTheme === 'obsidian' || data.config.darkTheme === 'slate')) {
    if (data.config.darkTheme !== currentDarkTheme) {
      currentDarkTheme = data.config.darkTheme;
      try { localStorage.setItem(DARK_THEME_STORAGE_KEY, currentDarkTheme); } catch {}
    }
  }
  syncTheme();

  if (data.config?.lang && data.config.lang !== currentLang) {
    currentLang = data.config.lang;
    applyLangTexts();
  }

  const dict = t();
  const cfg = data.config || {};
  const maxTokens = data.maxTokens || cfg.maxTokens || 200000;
  const globalMaxTokens = data.globalMaxTokens || 256000;
  const hasCapIso = data.hasSessionCapOverride !== undefined
    ? Boolean(data.hasSessionCapOverride)
    : maxTokens !== globalMaxTokens;
  const overrideKeys = Array.isArray(data.sessionOverrideKeys) ? data.sessionOverrideKeys : [];
  if (el('chkScopeSession')) el('chkScopeSession').checked = cfg.scopeToSession !== false;
  if (el('scopeBadge')) {
    const isIso = Boolean(data.hasSessionOverride);
    el('scopeBadge').textContent = isIso
      ? `${dict.scopeIsolated}${overrideKeys.length > 0 ? ` (${overrideKeys.length})` : ''}`
      : dict.scopeGlobal;
    el('scopeBadge').classList.toggle('isolated', isIso);
    el('scopeBadge').title = isIso
      ? tr(
          `当前会话已独立覆写：${overrideKeys.join('、')}（全局默认上限为 ${fmtCap(globalMaxTokens)}）`,
          `Session overrides: ${overrideKeys.join(', ')} (Global cap: ${fmtCap(globalMaxTokens)})`
        )
      : tr(
          `当前会话跟随全局默认配置（全局上限 ${fmtCap(globalMaxTokens)}）`,
          `Following global defaults (Global cap: ${fmtCap(globalMaxTokens)})`
        );
  }
  if (el('resetSessionBtn')) {
    el('resetSessionBtn').classList.toggle('hidden', !data.hasSessionOverride);
    el('resetSessionBtn').title = tr(
      `将当前会话的上限与全部策略滑块还原为全局默认（上限 ${fmtCap(globalMaxTokens)}）`,
      `Reset cap and all policy sliders for this chat to global defaults (cap ${fmtCap(globalMaxTokens)})`
    );
  }
  const ui = window.ContextPilotUI;
  el('maxCycleBtn').textContent = fmtCap(maxTokens);
  if (ui?.buildCycleTiers && ui?.nextMaxTier) {
    const cycleOpts = { presetTiers: data.presetMaxTokens, modelLimit: data.modelLimit };
    const tiers = ui.buildCycleTiers(cycleOpts);
    const nextCap = ui.nextMaxTier(maxTokens, cycleOpts);
    const pathStr = tiers.map((t) => fmtCap(t)).join(' → ');
    const hostInfoZh = data.modelLimit?.hostExpanded
      ? `已自动扩展至 ${fmtCap(data.modelLimit.hardLimit)}`
      : (data.modelLimit?.hardLimit ? `当前有效上限 ${fmtCap(data.modelLimit.hardLimit)}` : '');
    const hostInfoEn = data.modelLimit?.hostExpanded
      ? `auto-expanded to ${fmtCap(data.modelLimit.hardLimit)}`
      : (data.modelLimit?.hardLimit ? `effective limit ${fmtCap(data.modelLimit.hardLimit)}` : '');
    el('maxCycleBtn').title = tr(
      `点击向上切换本会话上限：${pathStr}（下一步 ${fmtCap(nextCap)}${hostInfoZh ? ` · ${hostInfoZh}` : ''}）`,
      `Click to step ceiling upward: ${pathStr} (next ${fmtCap(nextCap)}${hostInfoEn ? ` · ${hostInfoEn}` : ''})`
    );
  }
  if (el('policyCapVal')) el('policyCapVal').textContent = fmtCap(maxTokens);
  if (el('policyGlobalCapVal')) el('policyGlobalCapVal').textContent = fmtCap(globalMaxTokens);
  if (el('capGlobalVal')) el('capGlobalVal').textContent = fmtCap(globalMaxTokens);
  if (el('capSyncTag')) {
    el('capSyncTag').textContent = hasCapIso ? tr('· 当前独立', '· Isolated') : tr('· 已同步', '· Synced');
    el('capSyncTag').classList.toggle('isolated', hasCapIso);
  }
  if (el('promoteCurrentCapBtn')) {
    el('promoteCurrentCapBtn').textContent = tr(`将 ${fmtCap(maxTokens)} 设为全局`, `Set ${fmtCap(maxTokens)} Global`);
    el('promoteCurrentCapBtn').classList.toggle('hidden', !hasCapIso);
  }
  if (el('resetCapBtn')) {
    el('resetCapBtn').textContent = tr(`恢复全局 (${fmtCap(globalMaxTokens)})`, `Reset (${fmtCap(globalMaxTokens)})`);
    el('resetCapBtn').classList.toggle('hidden', !hasCapIso);
  }
  if (el('policyResetCapBtn')) {
    el('policyResetCapBtn').textContent = tr(`恢复全局上限 (${fmtCap(globalMaxTokens)})`, `Reset Cap (${fmtCap(globalMaxTokens)})`);
  }
  if (el('policyCapResetRow')) {
    el('policyCapResetRow').classList.toggle('hidden', !hasCapIso);
  }
  document.querySelectorAll('.preset-max-btn').forEach((btn) => {
    btn.classList.toggle('active', Number(btn.dataset.max) === maxTokens);
  });
  el('autoModeTag').textContent = cfg.autoSilent
    ? tr('全自动静默: ON', 'Auto Silent: ON')
    : tr('半自动监控', 'Semi-Auto');

  if (data.empty) {
    el('chatTitle').textContent = dict.waiting;
    el('modelName').textContent = '—';
    el('pctText').textContent = '0%';
    el('navPct').textContent = '0%';
    el('tokUsed').textContent = '0K';
    return;
  }

  el('chatTitle').textContent = data.title;
  el('modelName').textContent = data.model || 'Antigravity';
  el('stateDot').classList.toggle('running', Boolean(data.running));

  const phaseInfo = ui
    ? ui.computePhaseBadge(data, currentLang)
    : {
        text: data.phasePresets?.[data.activePhase]?.[currentLang === 'en' ? 'nameEn' : 'nameZh'] || data.activePhase,
        className: `phase-badge phase-${data.activePhase || 'coding'}`,
      };
  const phaseBadge = el('phaseBadge');
  phaseBadge.textContent = phaseInfo.text;
  phaseBadge.className = phaseInfo.className;

  const lvTextFallback = dict.levels[data.level] || dict.levels.green;
  const pillInfo = ui
    ? ui.computeStatusPill(data, dict)
    : {
        text: data.running ? `${lvTextFallback} · ${dict.running}` : lvTextFallback,
        className: `pill ${data.level}`,
      };
  const pill = el('levelPill');
  pill.textContent = pillInfo.text;
  pill.className = pillInfo.className;

  const mp = el('mainPanel');
  mp.classList.remove('level-green', 'level-yellow', 'level-orange', 'level-red');
  mp.classList.add(`level-${data.level}`);

  const pctRounded = Math.round(data.percent);
  el('pctText').textContent = `${pctRounded}%`;
  el('navPct').textContent = `${pctRounded}%`;
  el('tokUsed').textContent = fmtK(data.totalTokens);
  el('navBlocks').textContent = String(data.blocks?.length || 0);
  el('navArch').textContent = String(data.archives?.length || 0);

  el('markL1').style.left = `${Math.min(98, cfg.l1Pct)}%`;
  el('markL2').style.left = `${Math.min(98, cfg.l2Pct)}%`;
  el('markL3').style.left = `${Math.min(98, cfg.l3Pct)}%`;
  const l3Cap = fmtCap(Math.round((maxTokens * cfg.l3Pct) / 100));
  el('rulerSummary').textContent = `L1 ${cfg.l1Pct}% · L2 ${cfg.l2Pct}% · L3 ${cfg.l3Pct}% (${l3Cap})`;

  // Segmented bar + 10x10 Dot Matrix (normalize denominator when >100% so all categories remain visible)
  const cats = data.categories || {};
  const catKeys = Object.keys(CAT_META);
  const catSum = catKeys.reduce((s, k) => s + (cats[k] || 0), 0);
  const visualDenom = Math.max(maxTokens, catSum, 1);
  const segs = el('barSegments');
  segs.innerHTML = '';
  catKeys.forEach((k) => {
    const w = ((cats[k] || 0) / visualDenom) * 100;
    if (w > 0) {
      const div = document.createElement('div');
      div.style.width = `${Math.min(100, w)}%`;
      div.style.background = CAT_META[k].color;
      segs.appendChild(div);
    }
  });

  const matrix = el('dotMatrix');
  if (dotCells.length !== 100) {
    matrix.innerHTML = '';
    dotCells = [];
    for (let i = 0; i < 100; i++) {
      const d = document.createElement('div');
      d.className = 'dot-cell';
      d.dataset.idx = String(i);
      matrix.appendChild(d);
      dotCells.push(d);
    }
    matrix.onmousemove = (ev) => {
      const cellEl = ev.target.closest?.('.dot-cell');
      if (!cellEl) return;
      const idx = Number(cellEl.dataset.idx);
      const meta = dotCellMeta[idx];
      if (meta) el('dotHoverInfo').textContent = `#${idx + 1}% ${meta.label} (${fmtK(meta.val)})`;
    };
    matrix.onclick = (ev) => {
      const cellEl = ev.target.closest?.('.dot-cell');
      if (!cellEl) return;
      const idx = Number(cellEl.dataset.idx);
      const meta = dotCellMeta[idx];
      if (meta && meta.k !== 'free') {
        highlightCat = highlightCat === meta.k ? null : meta.k;
        if (currentState) render(currentState);
      }
    };
  }
  const cells = [];
  catKeys.forEach((k) => {
    const val = cats[k] || 0;
    const count = val > 0 ? Math.max(1, Math.round((val / visualDenom) * 100)) : 0;
    for (let i = 0; i < count && cells.length < 100; i++) {
      cells.push({ k, color: CAT_META[k].color, label: currentLang === 'en' ? CAT_META[k].en : CAT_META[k].zh, val });
    }
  });
  while (cells.length < 100) {
    cells.push({ k: 'free', color: 'var(--track-bg)', label: currentLang === 'en' ? 'Free' : '剩余可用', val: Math.max(0, maxTokens - data.totalTokens) });
  }
  dotCellMeta = cells;
  for (let idx = 0; idx < 100; idx++) {
    const c = cells[idx];
    const d = dotCells[idx];
    d.className = highlightCat && c.k !== highlightCat ? 'dot-cell dim' : 'dot-cell';
    d.style.background = c.color;
    d.style.outline = idx === cfg.l3Pct - 1 ? '1.5px solid #ef4444' : '';
  }

  // Model / Host physical ceiling warning
  const limWarn = el('modelLimitWarn');
  if (limWarn) {
    if (data.modelLimit?.exceedsHardLimit && data.modelLimit?.hardLimit) {
      limWarn.classList.remove('hidden');
      const hardLabel = fmtCap(data.modelLimit.hardLimit);
      const fitTarget = data.modelLimit.practicalCycleCap || data.modelLimit.hardLimit;
      const isHostCap = data.modelLimit.source === 'host-cap' || data.modelLimit.source === 'host-default';
      el('modelLimitWarnText').textContent = currentLang === 'en'
        ? (isHostCap
          ? `Ceiling (${fmtCap(maxTokens)}) exceeds Antigravity host limit (${hardLabel}); L3 may not trigger.`
          : `Ceiling (${fmtCap(maxTokens)}) exceeds model limit (${hardLabel}); L3 may not trigger.`)
        : (isHostCap
          ? `当前上限 (${fmtCap(maxTokens)}) 超出 Antigravity 宿主上限 (${hardLabel})，L3 可能无法及时触发`
          : `当前上限 (${fmtCap(maxTokens)}) 超出模型物理上限 (${hardLabel})，L3 可能无法及时触发`);
      const fitBtn = el('fitModelLimitBtn');
      if (fitBtn) fitBtn.onclick = () => updateConfig({ maxTokens: fitTarget }, 'session');
    } else {
      limWarn.classList.add('hidden');
    }
  }

  // Token Trend Sparkline
  const sparkWrap = el('sparklineWrap');
  if (sparkWrap && ui?.buildSparklineSvg) {
    const svg = ui.buildSparklineSvg(data.turnHistory || [], maxTokens);
    if (svg) {
      sparkWrap.classList.remove('hidden');
      el('sparklineBox').innerHTML = svg;
      el('sparkMeta').textContent = tr(
        `${data.turnHistory.length} 轮${data.compactedPending ? ' · 已压缩' : ''}`,
        `${data.turnHistory.length} turns${data.compactedPending ? ' · Compacted' : ''}`
      );
    } else {
      sparkWrap.classList.add('hidden');
    }
  }

  // KPIs + Short-interval KV-Cache drop anomaly highlight
  const cacheCard = el('kpiCacheCard');
  const anomaly = data.cacheAnomaly;
  if (anomaly?.detected && anomaly.latest) {
    el('cacheVal').textContent = `${data.cacheRatio}% !`;
    if (cacheCard) {
      cacheCard.classList.add('anomaly');
      cacheCard.title = tr(
        `短间隔缓存击穿告警：${anomaly.latest.prevRatio}% → ${anomaly.latest.curRatio}%（骤降 ${anomaly.latest.dropPct}%）`,
        `Cache drop alert: ${anomaly.latest.prevRatio}% → ${anomaly.latest.curRatio}% (-${anomaly.latest.dropPct}%)`
      );
    }
  } else {
    el('cacheVal').textContent = data.totalTokens > 0 ? `${data.cacheRatio}%` : '—';
    if (cacheCard) {
      cacheCard.classList.remove('anomaly');
      cacheCard.title = '';
    }
  }

  // KV-Cache Shatter Stop-Loss / Idle TTL Guard Banner
  const guardBanner = el('cacheGuardBanner');
  const guardText = el('cacheGuardText');
  const guardCta = el('cacheGuardHandoffBtn');
  if (guardBanner && guardText) {
    const ttlRisk = data.cacheTtlRisk;
    const isShatter = Boolean(anomaly?.stopLossRecommended && anomaly?.latest);
    const isTtl = !isShatter && Boolean(ttlRisk?.atRisk);
    const guardKey = isShatter
      ? `shatter:${data.conversationId}:${anomaly.latest.stepIndex}`
      : (isTtl ? `ttl:${data.conversationId}:${Math.floor((ttlRisk.idleMin || 0) / 5)}` : '');

    if ((isShatter || isTtl) && guardKey !== dismissedGuardKey) {
      guardBanner.classList.remove('hidden', 'is-shatter', 'is-ttl');
      guardBanner.dataset.guardKey = guardKey;
      if (isShatter) {
        guardBanner.classList.add('is-shatter');
        const reasonZh = anomaly.reason === 'model_switch' ? '检测到切换模型导致 KV-Cache 击穿' : '检测到 KV-Cache 命中率骤降';
        const reasonEn = anomaly.reason === 'model_switch' ? 'Model switch shattered KV-Cache' : 'KV-Cache hit rate dropped sharply';
        guardText.textContent = tr(
          `⚠️ ${reasonZh}，原会话续聊将按原价重算 ${fmtK(data.totalTokens)}，建议无损交接止损`,
          `⚠️ ${reasonEn} — resuming here will re-bill ${fmtK(data.totalTokens)} at full rate. Clean handoff recommended.`
        );
        if (guardCta) guardCta.textContent = tr('⚡ 无损止损', '⚡ Stop Loss');
      } else {
        guardBanner.classList.add('is-ttl');
        guardText.textContent = tr(
          `⏱ 已空闲 ${ttlRisk.idleMin} 分钟且水位 ${fmtK(data.totalTokens)}，云端缓存可能已过期，续聊前建议无损交接`,
          `⏱ Idle ${ttlRisk.idleMin}m at ${fmtK(data.totalTokens)} — cloud KV-Cache TTL may have expired. Clean handoff advised.`
        );
        if (guardCta) guardCta.textContent = tr('⚡ 无损交接', '⚡ Handoff');
      }
    } else {
      guardBanner.classList.add('hidden');
    }
  }
  el('savedVal').textContent = fmtK(data.totalSavedTokens || 0);
  el('burnVal').textContent = data.burnRatePerTurn ? `${fmtK(data.burnRatePerTurn)}${tr('/轮', '/turn')}` : '—';
  el('stepVal').textContent = data.stepCount ? String(data.stepCount) : '—';

  // Cost, Cache Savings, Decode TPS & Host Compaction Strip
  if (el('costVal') && data.pricing) {
    el('costVal').textContent = data.pricing.totalCostText || '¥0.00';
    el('cacheSaveVal').textContent = data.pricing.cacheSavingsText || '¥0.00';
  }
  if (el('tpsChip')) {
    if (data.tps && data.tps > 0) {
      el('tpsChip').classList.remove('hidden');
      el('tpsVal').textContent = String(data.tps);
    } else {
      el('tpsChip').classList.add('hidden');
    }
  }
  if (el('compactChip')) {
    if (data.compactionCount > 0) {
      el('compactChip').classList.remove('hidden');
      el('compactVal').textContent = String(data.compactionCount);
    } else {
      el('compactChip').classList.add('hidden');
    }
  }

  const hBtn = el('handoffBtn');
  hBtn.classList.remove('urgent', 'danger');
  if (data.level === 'red') hBtn.classList.add('danger');
  else if (data.level === 'orange') hBtn.classList.add('urgent');

  // Over-threshold hint when L3 won't auto-fire (in-session / single-shot lock spent / auto off)
  const overNotice = el('overLimitNotice');
  if (overNotice && ui?.computeOverLimitNotice) {
    const info = ui.computeOverLimitNotice(data, currentLang);
    if (info) {
      overNotice.classList.remove('hidden');
      el('overLimitNoticeText').textContent = info.text;
      const actBtn = el('overLimitActionBtn');
      if (!actBtn.classList.contains('copied')) actBtn.textContent = info.cta;
      actBtn.onclick = () => {
        if (info.action === 'copy-compact') doCopyText('/compact', actBtn);
        else doHandoff();
      };
    } else {
      overNotice.classList.add('hidden');
    }
  }

  // Auto-Handoff banner: only show when l3Mode !== 'in-session' AND a real handoff conversation actually exists
  const banner = el('handoffBanner');
  const showBanner = ui ? ui.shouldShowHandoffBanner(data) : Boolean(cfg.l3Mode !== 'in-session' && data.handoffNewCid && data.handoffTargetExists !== false);
  if (showBanner) {
    banner.classList.remove('hidden');
    const bannerSig = `${data.handoffNewCid}:${currentLang}`;
    if (lastHandoffBannerSig !== bannerSig) {
      lastHandoffBannerSig = bannerSig;
      banner.innerHTML = `
        <span>${tr(`⚡ 已创建 0-Token 交接新会话 (${esc(data.handoffNewCid.slice(0, 8))})`, `⚡ Clean 0-Token Handoff Ready (${esc(data.handoffNewCid.slice(0, 8))})`)}</span>
        <button class="chip-btn" id="jumpNewChatBtn" type="button">${tr('立即切换', 'Switch Now')}</button>
      `;
      el('jumpNewChatBtn').onclick = () => sidecar?.ui?.toggleConversation?.(data.handoffNewCid);
    }
    const recentAuto = Boolean(data.autoHandoffTriggeredNow) || (data.handoffAt > 0 && Date.now() - data.handoffAt < 15000);
    if (recentAuto && cfg.autoSwitchOnHandoff && !autoSwitchedCids.has(data.handoffNewCid)) {
      autoSwitchedCids.add(data.handoffNewCid);
      sidecar?.ui?.toggleConversation?.(data.handoffNewCid);
    }
  } else {
    banner.classList.add('hidden');
    if (lastHandoffBannerSig) {
      lastHandoffBannerSig = '';
      banner.innerHTML = '';
    }
  }

  // Category list
  el('clearCatFilter').classList.toggle('hidden', !highlightCat);
  const catList = el('catList');
  catList.innerHTML = '';
  catKeys.forEach((k) => {
    const val = cats[k] || 0;
    const p = ((val / maxTokens) * 100).toFixed(1);
    const btn = document.createElement('button');
    btn.className = `cat-row ${highlightCat === k ? 'hl' : ''}`;
    btn.type = 'button';
    btn.innerHTML = `
      <span class="cat-left"><span class="swatch" style="background:${CAT_META[k].color}"></span><span>${currentLang === 'en' ? CAT_META[k].en : CAT_META[k].zh}</span></span>
      <span class="mono muted">${fmtK(val)} (${p}%)</span>
    `;
    btn.onclick = () => {
      highlightCat = highlightCat === k ? null : k;
      render(currentState);
    };
    catList.appendChild(btn);
  });

  // Live Events (skip DOM rebuild while collapsible panel is closed)
  if (el('liveEventsDetails')?.open) {
    renderLiveEvents(data);
  }

  // Lazy-render inactive tabs to avoid DOM thrashing on every poll
  if (activeTab === 'policy') renderPolicy(data);
  else if (activeTab === 'surgeon') renderSurgeon(data);
  else if (activeTab === 'vault') renderVault(data);
}

function renderLiveEvents(data) {
  const evList = el('eventList');
  if (!evList) return;
  const events = data?.events || [];
  evList.innerHTML = events.length
    ? events.map((e) => `<div class="ev-row"><span class="mono muted">${fmtTime(e.created_at)}</span><span class="tag">${esc(e.tier)}</span><span>${esc(e.message)}</span></div>`).join('')
    : `<div class="muted small">${tr('暂无拦截或交接记录，运行命令或对话后将实时记录', 'No shield or handoff events yet')}</div>`;
}

function renderPolicy(data) {
  const cfg = data.config;
  el('chkAutoSilent').checked = Boolean(cfg.autoSilent);
  el('chkAutoPhase').checked = Boolean(cfg.autoDetectPhase);
  el('chkL0').checked = Boolean(cfg.l0Enabled);
  if (el('chkReadShield')) el('chkReadShield').checked = cfg.readShield !== false;
  el('chkDedup').checked = Boolean(cfg.l0DedupReads);
  el('chkL1').checked = Boolean(cfg.l1Enabled);
  if (document.activeElement !== el('rngL1')) {
    el('rngL1').value = cfg.l1Pct;
    el('valL1').textContent = `${cfg.l1Pct}%`;
  }
  if (document.activeElement !== el('rngKeepTurns')) {
    el('rngKeepTurns').value = cfg.keepRecentTurns;
    el('valKeepTurns').textContent = tr(`最近 ${cfg.keepRecentTurns} 轮`, `Last ${cfg.keepRecentTurns} turns`);
  }
  el('chkL2').checked = Boolean(cfg.l2Enabled);
  if (document.activeElement !== el('rngL2')) {
    el('rngL2').value = cfg.l2Pct;
    el('valL2').textContent = `${cfg.l2Pct}%`;
  }
  el('chkCacheAlign').checked = Boolean(cfg.cacheAlign);
  el('chkL3').checked = Boolean(cfg.l3Enabled);
  if (document.activeElement !== el('rngL3')) {
    el('rngL3').value = cfg.l3Pct;
    el('valL3').textContent = `${cfg.l3Pct}%`;
  }
  el('chkAutoSwitch').checked = Boolean(cfg.autoSwitchOnHandoff);
  if (el('chkSafeBoundary')) el('chkSafeBoundary').checked = cfg.safeBoundaryHandoff !== false;
  if (el('chkAutoRelay')) el('chkAutoRelay').checked = Boolean(cfg.autoRelay);
  if (el('relayDepthRow')) el('relayDepthRow').classList.toggle('hidden', !cfg.autoRelay);
  if (el('rngMaxRelay') && document.activeElement !== el('rngMaxRelay')) {
    const maxRelay = Number(cfg.maxRelayDepth) || 5;
    el('rngMaxRelay').value = maxRelay;
    if (el('valMaxRelay')) el('valMaxRelay').textContent = tr(`最多 ${maxRelay} 棒`, `Max ${maxRelay} hops`);
  }
  document.querySelectorAll('input[name="l3Mode"]').forEach((r) => { r.checked = r.value === cfg.l3Mode; });

  const pg = el('phaseGrid');
  pg.innerHTML = '';
  Object.values(data.phasePresets || {}).forEach((ph) => {
    const btn = document.createElement('button');
    const isAct = data.activePhase === ph.id;
    btn.className = `phase-card ${isAct ? 'active' : ''}`;
    btn.type = 'button';
    btn.innerHTML = `
      <div class="p-title"><span>${esc(currentLang === 'en' ? ph.nameEn : ph.nameZh)}</span><span class="mono small">${isAct ? '●' : ''}</span></div>
      <div class="p-desc">${esc(currentLang === 'en' ? ph.descEn : ph.descZh)}</div>
    `;
    btn.onclick = () => updateConfig({ phase: ph.id, autoDetectPhase: false });
    pg.appendChild(btn);
  });

  // Dry run
  const dr = data.dryRun || { totalSaved: 0, items: [] };
  el('dryRunSaving').textContent = tr(`预计归档 -${fmtK(dr.totalSaved)}`, `Est. archive -${fmtK(dr.totalSaved)}`);
  const dList = el('dryRunList');
  const actionable = (dr.items || []).filter((x) => x.action === 'MASK' || x.action === 'FOLD' || x.action === 'PINNED').slice(0, 14);
  dList.innerHTML = actionable.length
    ? actionable.map((it) => `
      <div class="ev-row">
        <span class="tag">${esc(it.action)}</span>
        <span style="flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(it.title)}</span>
        <span class="mono muted">${it.saved > 0 ? '-' + fmtK(it.saved) : fmtK(it.tokens)}</span>
      </div>
    `).join('')
    : `<div class="muted small">${tr('当前窗口活跃块均受工作尾或 Pin 保护，暂无待归档项', 'All active blocks are protected by tail window or Pin')}</div>`;
}

function renderSurgeon(data) {
  const ui = window.ContextPilotUI;
  const blocks = data.blocks || [];
  const q = surgeonQuery.trim().toLowerCase();
  const filtered = ui?.filterSurgeonBlocks
    ? ui.filterSurgeonBlocks(blocks, { filter: surgeonFilter, category: surgeonCategory, query: surgeonQuery })
    : blocks.filter((b) => {
        if (surgeonFilter === 'active' && b.status !== 'active') return false;
        if (surgeonFilter === 'pinned' && !b.pinned) return false;
        if (surgeonFilter === 'masked' && b.status !== 'masked') return false;
        if (surgeonCategory !== 'all' && b.category !== surgeonCategory) return false;
        if (q && !((b.title || '').toLowerCase().includes(q) || (b.snippet || '').toLowerCase().includes(q))) return false;
        return true;
      });

  const sorted = ui?.sortSurgeonBlocks
    ? ui.sortSurgeonBlocks(filtered, surgeonSort)
    : filtered.slice().sort((a, b) => (b.tokens || 0) - (a.tokens || 0));

  const list = el('surgeonList');
  list.innerHTML = '';
  if (!sorted.length) {
    list.innerHTML = `<div class="muted small" style="padding:12px;text-align:center">${tr('暂无匹配上下文块', 'No matching context blocks')}</div>`;
  } else {
    sorted.forEach((b) => {
      const card = document.createElement('div');
      card.className = 'blk-card';
      const statusLabel = b.pinned ? 'PINNED' : (b.status === 'active' ? 'ACTIVE' : `MASKED ${b.ref || ''}`);
      card.innerHTML = `
        <div class="blk-head">
          <span class="blk-title">${esc(b.title)}</span>
          <span class="tag">${esc(statusLabel)}</span>
        </div>
        <div class="blk-snip">${esc(b.snippet)}</div>
        <div class="blk-foot">
          <span class="mono muted">${fmtK(b.tokens)} · ${tr('分', 'Score')} ${b.score} · ${tr(`${b.age}轮前`, `${b.age}t ago`)}</span>
          <div class="blk-acts">
            ${b.ref ? `<button class="mini-btn" data-view-ref="${esc(b.ref)}" type="button">${tr('原文', 'Raw')}</button>` : ''}
            ${!b.immutable ? `<button class="mini-btn" data-act="${b.pinned ? 'unpin' : 'pin'}" type="button">${b.pinned ? tr('解锁', 'Unpin') : 'Pin'}</button>` : ''}
            ${!b.immutable && b.status === 'active' ? `<button class="mini-btn" data-act="mask" type="button">${tr('归档', 'Archive')}</button>` : ''}
            ${b.status !== 'active' ? `<button class="mini-btn primary" data-act="restore" type="button">${tr('恢复', 'Restore')}</button>` : ''}
          </div>
        </div>
      `;
      card.querySelectorAll('button[data-act]').forEach((btn) => {
        btn.onclick = () => doBlockAction(b.id, btn.dataset.act);
      });
      const viewBtn = card.querySelector('button[data-view-ref]');
      if (viewBtn) viewBtn.onclick = () => previewRef(viewBtn.dataset.viewRef);
      list.appendChild(card);
    });
  }

  const box = el('guidedCompactBox');
  if (document.activeElement !== box) {
    box.value = data.guidedCompact || '/compact';
  }
}

function renderVault(data) {
  const archives = lastFtsItems !== null ? lastFtsItems : (data.archives || []);
  el('archCount').textContent = tr(`${archives.length} 条`, `${archives.length} items`);
  const aList = el('archiveList');
  aList.innerHTML = '';
  if (!archives.length) {
    aList.innerHTML = `<div class="muted small" style="padding:10px;text-align:center">${tr('暂无归档记录（L0 拦截日志或 L1/L2 归档后自动入库）', 'No archived items yet (auto-indexed by L0/L1/L2)')}</div>`;
  } else {
    archives.forEach((a) => {
      const card = document.createElement('div');
      card.className = 'blk-card';
      const pct = a.orig_tokens > 0 ? Math.round(((a.orig_tokens - a.kept_tokens) / a.orig_tokens) * 100) : 0;
      card.innerHTML = `
        <div class="blk-head">
          <span class="blk-title"><span class="mono">${esc(a.ref)}</span> · ${esc(a.title)}</span>
          <span class="mono ok">-${pct}%</span>
        </div>
        <div class="blk-snip">${esc(a.match_snippet || a.summary)}</div>
        <div class="blk-foot">
          <span class="mono muted">${fmtK(a.orig_tokens)} → ${fmtK(a.kept_tokens)} [${esc(a.tier)}]</span>
          <button class="mini-btn" type="button">${tr('查看原文', 'View Raw')}</button>
        </div>
      `;
      card.querySelector('button').onclick = () => previewRef(a.ref);
      aList.appendChild(card);
    });
  }

  const mList = el('memoryList');
  const mems = data.memoryVault || [];
  mList.innerHTML = mems.length
    ? mems.map((m) => `
      <div class="ev-row">
        <span class="tag">${esc(localizeMemKind(m.kind))}</span>
        <span style="flex:1">${esc(m.content)}</span>
        <button class="link-btn" data-del-mem="${Number(m.id)}" type="button">×</button>
      </div>
    `).join('')
    : `<div class="muted small">${tr('暂无手动 Pin 记忆', 'No pinned memory items')}</div>`;
  mList.querySelectorAll('[data-del-mem]').forEach((b) => {
    b.onclick = () => deleteMemory(Number(b.dataset.delMem));
  });

  const hList = el('historyList');
  const hists = data.history || [];
  hList.innerHTML = hists.length
    ? hists.map((h) => `
      <div class="ev-row">
        <span class="mono muted">${fmtTime(h.created_at)}</span>
        <span class="tag">${esc(h.tier)}</span>
        <span style="flex:1">${esc(h.detail)}</span>
        <span class="mono ok">-${fmtK(h.saved_tokens)}</span>
      </div>
    `).join('')
    : `<div class="muted small">${tr('暂无归档或交接历史记录', 'No archive or handoff history yet')}</div>`;
}

// ---------- API Actions ----------
const autoHandoffRequested = new Set();
function scheduleNextPoll() {
  clearTimeout(pollTimer);
  if (document.hidden) return;
  const delay = pollFailCount >= 3 ? 6000 : (currentState?.running ? 1800 : 4000);
  pollTimer = setTimeout(poll, delay);
}

async function poll() {
  if (polling) {
    pendingRepoll = true;
    return;
  }
  polling = true;
  pendingRepoll = false;
  const seqAtStart = mutationSeq;
  let data = null;
  try {
    const cid = getBoundCid();
    const qs = [];
    if (cid) qs.push(`conversationId=${encodeURIComponent(cid)}`);
    if (lastStateRevision && seqAtStart === mutationSeq) qs.push(`ifRevision=${encodeURIComponent(lastStateRevision)}`);
    const q = qs.length ? `?${qs.join('&')}` : '';
    const res = await apiFetch(`/api/state${q}`, { cache: 'no-store' });
    if (res && typeof res.ok === 'boolean' && !res.ok) {
      throw new Error(`HTTP ${res.status || 500}`);
    }
    data = await res.json();
    pollFailCount = 0;
    if (data?.unchanged) {
      polling = false;
      scheduleNextPoll();
      return;
    }
    if (data?.revision) lastStateRevision = data.revision;
  } catch {
    pollFailCount++;
    const msg = pollFailCount >= 3
      ? tr('本地服务已断开（插件更新后请关闭并重开侧边栏或刷新）', 'Local service disconnected (reopen or reload side pane after update)')
      : tr('正在重连 ContextPilot 本地服务…', 'Reconnecting to ContextPilot local service…');
    setHint(msg, pollFailCount >= 3 ? 'err' : '', 3500);
    polling = false;
    if (pendingRepoll) {
      pendingRepoll = false;
      poll();
    } else {
      scheduleNextPoll();
    }
    return;
  }

  try {
    if (seqAtStart !== mutationSeq) {
      pendingRepoll = true;
    } else if (data && data.ok === false) {
      setHint(data.error || tr('读取状态失败', 'Failed to read state'), 'err', 3000);
    } else if (data) {
      render(data);
      if (data.autoHandoffPending && !autoHandoffRequested.has(data.conversationId)) {
        const targetCid = data.conversationId;
        autoHandoffRequested.add(targetCid);
        apiFetch('/api/auto-handoff', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ conversationId: targetCid }),
        })
          .then((r) => r.json().catch(() => null))
          .then((out) => {
            if (!out?.ok || !out?.triggered) autoHandoffRequested.delete(targetCid);
            poll();
          })
          .catch(() => autoHandoffRequested.delete(targetCid));
      }
    }
  } catch (err) {
    setHint(tr(`界面渲染异常: ${err?.message || 'error'}`, `Render error: ${err?.message || 'error'}`), 'err', 4000);
  } finally {
    polling = false;
    if (pendingRepoll) {
      pendingRepoll = false;
      poll();
    } else {
      scheduleNextPoll();
    }
  }
}

async function updateConfig(patch, explicitScope = '') {
  mutationSeq++;
  try {
    const cid = getBoundCid() || currentState?.conversationId || '';
    const isGlobalOnly = Object.keys(patch || {}).every((k) => k === 'lang' || k === 'currency' || k === 'scopeToSession');
    const scope = explicitScope || (isGlobalOnly ? 'global' : (currentState?.config?.scopeToSession !== false ? 'session' : 'global'));
    const res = await apiFetch('/api/config', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...patch, conversationId: cid, scope }),
    });
    const out = await res.json();
    if (out.ok) {
      if (patch.scopeToSession !== undefined && Object.keys(patch).length === 1) {
        setHint(
          patch.scopeToSession
            ? tr('✓ 已开启隔离模式：后续修改仅对当前会话生效', '✓ Session isolation enabled: changes apply only to this chat')
            : tr('✓ 已切换全局模式：后续修改将同步全局默认', '✓ Global mode enabled: changes sync to global defaults'),
          'ok',
          2600
        );
      } else if (!isGlobalOnly) {
        setHint(
          out.scope === 'session'
            ? tr('✓ 已保存至当前会话独立配置（不影响其他会话）', '✓ Saved to this session override')
            : tr('✓ 已保存至全局默认配置并同步至 Hooks', '✓ Saved to global defaults & synced to Hooks'),
          'ok',
          2400
        );
      }
      await poll();
    } else {
      setHint(out.error || tr('保存失败', 'Save failed'), 'err', 3000);
    }
  } catch {
    setHint(tr('保存策略失败', 'Failed to save policy'), 'err', 3000);
  }
}

async function doResetSessionCap() {
  const cid = getBoundCid() || currentState?.conversationId || '';
  if (!cid) return;
  mutationSeq++;
  try {
    const res = await apiFetch('/api/config/reset-cap', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ conversationId: cid }),
    });
    const out = await res.json();
    if (out.ok) {
      const gCap = fmtCap(out.globalMaxTokens || 256000);
      setHint(tr(`✓ 当前会话上限已恢复为全局默认 (${gCap})`, `✓ Session cap restored to global default (${gCap})`), 'ok', 2500);
      await poll();
    } else {
      setHint(out.error || tr('恢复全局上限失败', 'Failed to reset cap'), 'err', 3000);
    }
  } catch {
    setHint(tr('恢复全局上限失败', 'Failed to reset cap'), 'err', 3000);
  }
}

async function doResetSessionConfig() {
  const cid = getBoundCid() || currentState?.conversationId || '';
  if (!cid) return;
  mutationSeq++;
  try {
    const res = await apiFetch('/api/config/reset-session', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ conversationId: cid }),
    });
    const out = await res.json();
    if (out.ok) {
      setHint(tr('✓ 当前会话已恢复为全局默认配置', '✓ Restored global default config for this chat'), 'ok', 2500);
      await poll();
    } else {
      setHint(out.error || tr('恢复失败', 'Reset failed'), 'err', 3000);
    }
  } catch {
    setHint(tr('恢复全局默认失败', 'Failed to restore global defaults'), 'err', 3000);
  }
}

async function doBlockAction(blockId, action) {
  const cid = getBoundCid() || currentState?.conversationId;
  mutationSeq++;
  try {
    const res = await apiFetch('/api/block-action', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ conversationId: cid, blockId, action }),
    });
    const out = await res.json();
    if (out.ok) {
      const actLabels = {
        pin: tr('Pin 锁定', 'Pin'),
        unpin: tr('取消锁定', 'Unpin'),
        mask: tr('归档遮蔽', 'Archive'),
        restore: tr('无损恢复', 'Restore'),
      };
      setHint(tr(`✓ 已执行：${actLabels[action] || action}`, `✓ Done: ${actLabels[action] || action}`), 'ok', 2000);
      lastStateRevision = '';
      await poll();
    } else {
      setHint(out.error || tr('块操作失败', 'Block action failed'), 'err', 2500);
    }
  } catch {
    setHint(tr('块操作失败', 'Block action failed'), 'err', 2500);
  }
}

async function doManualCompact(tier) {
  const cid = getBoundCid() || currentState?.conversationId;
  mutationSeq++;
  setHint(tr(`正在执行 ${tier} 动态压缩…`, `Running ${tier} dynamic archive…`), '', 3000);
  try {
    const res = await apiFetch('/api/compact', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ conversationId: cid, tier }),
    });
    const out = await res.json();
    if (out.ok) {
      setHint(
        tr(`✓ ${tier} 压缩完成：归档 ${out.affected} 个块，预计省 ${fmtK(out.savedTokens)}`, `✓ ${tier} done: archived ${out.affected} blocks, est. saved ${fmtK(out.savedTokens)}`),
        'ok',
        4000
      );
      await poll();
    } else {
      setHint(out.error || tr('压缩失败', 'Compaction failed'), 'err', 3500);
    }
  } catch {
    setHint(tr('执行压缩失败', 'Failed to run compaction'), 'err', 3500);
  }
}

async function doHandoff() {
  const cid = getBoundCid() || currentState?.conversationId;
  if (!cid) return setHint(tr('暂未检测到活跃对话', 'No active conversation detected'), 'err', 3000);
  mutationSeq++;
  const btn = el('handoffBtn');
  btn.disabled = true;
  setHint(tr('正在提炼 CHECKPOINT 并创建 0-Token 新对话…', 'Building CHECKPOINT & creating 0-Token handoff chat…'), '', 5000);
  const focusGoal = el('branchGoalInput') ? el('branchGoalInput').value.trim() : '';
  const targetModel = handoffTargetModel || 'same';
  const thinkingEffort = handoffThinkingEffort || 'auto';
  try {
    const res = await apiFetch('/api/handoff', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ conversationId: cid, title: currentState?.title || '', lang: currentLang, focusGoal, targetModel, thinkingEffort }),
    });
    const out = await res.json();
    if (!out.ok) throw new Error(out.error || 'failed');
    const modelTag = out.resolvedModel ? ` (${out.resolvedModel})` : '';
    if (out.newConversationId && sidecar?.ui?.toggleConversation) {
      autoSwitchedCids.add(out.newConversationId);
      setHint(tr(`✓ 已创建 0-Token 纯净交接会话${modelTag}并自动切换`, `✓ Clean 0-Token handoff chat${modelTag} created & switched`), 'ok', 5000);
      sidecar.ui.toggleConversation(out.newConversationId);
    } else {
      setHint(tr(`✓ 已在左侧栏创建交接新会话${modelTag}`, `✓ Created new handoff chat${modelTag}`), 'ok', 5000);
    }
    await poll();
  } catch (err) {
    setHint(tr(`无损交接失败: ${err.message}`, `Handoff failed: ${err.message}`), 'err', 4000);
  } finally {
    btn.disabled = false;
  }
}

async function doCopyText(text, btnEl) {
  try {
    const res = await apiFetch('/api/copy-compact', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text }),
    });
    const out = await res.json();
    if (!out.ok) throw new Error();
    if (btnEl) {
      if (!btnEl.classList.contains('copied')) btnEl.dataset.origLabel = btnEl.textContent;
      clearTimeout(btnEl._copyTimer);
      btnEl.classList.add('copied');
      btnEl.textContent = t().copiedBtn;
      btnEl._copyTimer = setTimeout(() => {
        btnEl.classList.remove('copied');
        const i18nKey = btnEl.dataset.i18n;
        const domDict = I18N_DOM[currentLang] || I18N_DOM.zh;
        btnEl.textContent = btnEl.id === 'copyBtn'
          ? t().copyBtn
          : ((i18nKey && domDict[i18nKey]) || btnEl.dataset.origLabel || t().copyBtn);
      }, 2000);
    }
    const isPureCompact = String(text || '').trim() === '/compact';
    const okMsg = isPureCompact
      ? tr('✓ 已复制 /compact，粘贴到输入框并选择命令回车即可压缩', '✓ Copied /compact — paste into chat and press Enter to compact')
      : tr('✓ 已复制到系统剪贴板', '✓ Copied to clipboard');
    setHint(okMsg, 'ok', 4500);
  } catch {
    setHint(tr('复制失败，请手动复制输入框内容', 'Copy failed'), 'err', 3500);
  }
}

async function doFtsSearch() {
  const q = el('ftsInput').value.trim();
  if (!q) {
    lastFtsItems = null;
    if (currentState) renderVault(currentState);
    return;
  }
  try {
    const cid = getBoundCid() || currentState?.conversationId || '';
    const qCid = cid ? `&conversationId=${encodeURIComponent(cid)}` : '';
    const res = await apiFetch(`/api/archive/search?q=${encodeURIComponent(q)}${qCid}`, { cache: 'no-store' });
    const out = await res.json();
    if (out.ok) {
      lastFtsItems = out.items || [];
      if (currentState) renderVault(currentState);
    } else {
      setHint(out.error || tr('FTS5 检索失败', 'FTS5 search failed'), 'err', 2500);
    }
  } catch {
    setHint(tr('FTS5 检索失败', 'FTS5 search failed'), 'err', 2500);
  }
}

async function previewRef(ref, startLine = 1, append = false) {
  try {
    const cid = getBoundCid() || currentState?.conversationId || '';
    const qCid = cid ? `&conversationId=${encodeURIComponent(cid)}` : '';
    const endLine = startLine + 399;
    const res = await apiFetch(`/api/archive/ref?ref=${encodeURIComponent(ref)}&startLine=${startLine}&endLine=${endLine}${qCid}`, { cache: 'no-store' });
    const out = await res.json();
    if (!out.ok) return setHint(out.error || tr('读取失败', 'Read failed'), 'err', 2500);
    activeModalRef = {
      ref: out.item.ref,
      endLine: out.item.endLine,
      totalLines: out.item.totalLines,
    };
    el('modalTitle').textContent = `${out.item.ref} · ${out.item.title}`;
    if (el('modalMeta')) {
      el('modalMeta').textContent = tr(
        `显示第 1–${out.item.endLine} 行 / 共 ${out.item.totalLines} 行`,
        `Showing lines 1–${out.item.endLine} of ${out.item.totalLines}`
      );
      el('modalMeta').classList.remove('hidden');
    }
    if (append) {
      el('modalBody').textContent += '\n' + out.item.content;
    } else {
      el('modalBody').textContent = out.item.content;
    }
    if (el('modalLoadMore')) {
      el('modalLoadMore').classList.toggle('hidden', out.item.endLine >= out.item.totalLines);
    }
    el('refModal').classList.remove('hidden');
  } catch {
    setHint(tr('打开归档原文失败', 'Failed to open archived raw text'), 'err', 2500);
  }
}

async function doBatchSurgeon(action) {
  if (!currentState?.blocks) return;
  const cid = getBoundCid() || currentState?.conversationId;
  const candidates = action === 'mask'
    ? currentState.blocks.filter((b) => !b.immutable && !b.pinned && b.status === 'active' && b.score < 60).map((b) => b.id)
    : currentState.blocks.filter((b) => !b.immutable && b.status === 'masked').map((b) => b.id);
  if (!candidates.length) {
    setHint(tr('没有符合批量处理条件的块', 'No matching blocks for batch action'), '', 2200);
    return;
  }
  mutationSeq++;
  lastStateRevision = '';
  try {
    const res = await apiFetch('/api/block-batch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ conversationId: cid, action, blockIds: candidates }),
    });
    const out = await res.json();
    if (out.ok) {
      setHint(tr(`✓ 已批量处理 ${out.affected} 个块`, `✓ Updated ${out.affected} blocks`), 'ok', 2500);
      await poll();
    } else {
      setHint(out.error || tr('批量操作失败', 'Batch action failed'), 'err', 2500);
    }
  } catch {
    setHint(tr('批量操作失败', 'Batch action failed'), 'err', 2500);
  }
}

function setUpdateStatus(text, tone = '') {
  const line = el('updateStatusLine');
  if (!line) return;
  if (!text) {
    line.textContent = '';
    line.className = 'update-status-line hidden';
    return;
  }
  line.textContent = text;
  line.className = tone ? `update-status-line ${tone}` : 'update-status-line';
}

async function checkPluginUpdates(force = false) {
  const btn = el('btnCheckUpdateNow');
  if (force) {
    if (btn) {
      btn.disabled = true;
      btn.textContent = tr('检查中…', 'Checking…');
    }
    setUpdateStatus(tr('正在连接 GitHub Releases 检查版本…', 'Checking GitHub Releases…'));
  }
  try {
    const q = force ? '?force=1' : '';
    const res = await apiFetch(`/api/update-check${q}`, { cache: 'no-store' });
    const info = await res.json();
    latestUpdateInfo = info;
    if (el('pluginVerBadge') && info?.currentVersion) {
      el('pluginVerBadge').textContent = `v${info.currentVersion}`;
    }
    const banner = el('updateBanner');
    if (info?.ok && info.hasUpdate && (!info.dismissed || force)) {
      const msg = tr(
        `🚀 发现 ContextPilot 新版本 v${info.latestVersion}（当前 v${info.currentVersion}）`,
        `🚀 ContextPilot v${info.latestVersion} available (current v${info.currentVersion})`
      );
      if (banner) {
        el('updateBannerText').textContent = msg;
        if (el('updateReleaseLink') && info.releaseUrl) {
          el('updateReleaseLink').href = info.releaseUrl;
        }
        if (el('updateApplyBtn')) {
          el('updateApplyBtn').classList.toggle('hidden', !info.assetUrl);
        }
        banner.classList.remove('hidden');
      }
      if (force) {
        setUpdateStatus(
          tr(
            `🚀 发现新版本 v${info.latestVersion}（当前 v${info.currentVersion}），已在顶部显示一键更新横幅`,
            `🚀 New version v${info.latestVersion} found (current v${info.currentVersion}). See top banner to update.`
          ),
          'ok'
        );
        window.scrollTo({ top: 0, behavior: 'smooth' });
      }
    } else {
      if (banner) banner.classList.add('hidden');
      if (force) {
        const msg = info?.ok
          ? tr(
            `✓ 当前已是最新版本 v${info.currentVersion}${info.latestVersion ? `（远端最新 v${info.latestVersion}）` : ''}`,
            `✓ Up to date: v${info.currentVersion}${info.latestVersion ? ` (remote v${info.latestVersion})` : ''}`
          )
          : tr(
            `✕ 检查更新失败：${info?.error || '无法连接 GitHub Releases'}`,
            `✕ Update check failed: ${info?.error || 'Unable to reach GitHub Releases'}`
          );
        const tone = info?.ok ? 'ok' : 'err';
        setUpdateStatus(msg, tone);
        setHint(msg, tone, 3500);
      }
    }
  } catch (err) {
    if (force) {
      const msg = tr(
        `✕ 检查更新失败：${err?.message || '网络或接口异常'}`,
        `✕ Update check failed: ${err?.message || 'Network or API error'}`
      );
      setUpdateStatus(msg, 'err');
      setHint(msg, 'err', 3500);
    }
  } finally {
    if (force && btn) {
      btn.disabled = false;
      btn.textContent = (I18N_DOM[currentLang] || I18N_DOM.zh).btnCheckUpdateNow || tr('检查更新', 'Check Updates');
    }
  }
}

async function applyPluginUpdate() {
  const btn = el('updateApplyBtn');
  if (btn) btn.disabled = true;
  const startMsg = tr('正在下载并校验 SHA-256 更新包…', 'Downloading & verifying SHA-256 update archive…');
  setHint(startMsg, '', 10000);
  setUpdateStatus(startMsg);
  try {
    const res = await apiFetch('/api/update-apply', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        assetUrl: latestUpdateInfo?.assetUrl || '',
        sha256Url: latestUpdateInfo?.sha256Url || '',
        latestVersion: latestUpdateInfo?.latestVersion || '',
      }),
    });
    const out = await res.json();
    if (out.ok) {
      el('updateBanner')?.classList.add('hidden');
      const okMsg = tr(
        `✓ 已更新到 v${out.updatedTo}，请在插件管理器重新开关 ContextPilot 生效`,
        `✓ Updated to v${out.updatedTo}. Toggle ContextPilot in Plugins Manager to reload.`
      );
      setHint(okMsg, 'ok', 8000);
      setUpdateStatus(okMsg, 'ok');
    } else {
      const errMsg = out.error || tr('自动更新失败', 'Update failed');
      setHint(errMsg, 'err', 4000);
      setUpdateStatus(`✕ ${errMsg}`, 'err');
    }
  } catch {
    const errMsg = tr('自动更新失败', 'Update failed');
    setHint(errMsg, 'err', 3500);
    setUpdateStatus(`✕ ${errMsg}`, 'err');
  } finally {
    if (btn) btn.disabled = false;
  }
}

async function exportDiagnosticReport() {
  const cid = getBoundCid() || currentState?.conversationId || '';
  const q = cid ? `?conversationId=${encodeURIComponent(cid)}` : '';
  try {
    const res = await apiFetch(`/api/export-report${q}`, { cache: 'no-store' });
    const out = await res.json();
    if (!out.ok) return setHint(out.error || tr('导出失败', 'Export failed'), 'err', 2500);
    activeModalRef = null;
    el('modalTitle').textContent = out.filename || 'Diagnostic Report';
    el('modalMeta')?.classList.add('hidden');
    el('modalLoadMore')?.classList.add('hidden');
    el('modalBody').textContent = out.markdown;
    el('refModal').classList.remove('hidden');
  } catch {
    setHint(tr('导出诊断报告失败', 'Failed to export report'), 'err', 2500);
  }
}

async function addMemory() {
  const content = el('memInput').value.trim();
  if (!content) return;
  const kind = el('memKind').value;
  const cid = getBoundCid() || currentState?.conversationId || 'global';
  mutationSeq++;
  try {
    const res = await apiFetch('/api/memory/add', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ conversationId: cid, kind, tag: 'Pin', content }),
    });
    const out = await res.json();
    if (out.ok) {
      el('memInput').value = '';
      setHint(tr('✓ 已写入结构化工作记忆（压缩免疫）', '✓ Pinned to structured memory (compaction-immune)'), 'ok', 2500);
      await poll();
    } else {
      setHint(out.error || tr('写入记忆失败', 'Failed to pin memory'), 'err', 2500);
    }
  } catch {
    setHint(tr('写入记忆失败', 'Failed to pin memory'), 'err', 2500);
  }
}

async function deleteMemory(id) {
  mutationSeq++;
  try {
    const res = await apiFetch('/api/memory/delete', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, conversationId: getBoundCid() || currentState?.conversationId || '' }),
    });
    const out = await res.json();
    if (out.ok) {
      await poll();
    } else {
      setHint(out.error || tr('删除记忆失败', 'Failed to delete memory'), 'err', 2500);
    }
  } catch {
    setHint(tr('删除记忆失败', 'Failed to delete memory'), 'err', 2500);
  }
}

// ---------- Event Listeners ----------
document.querySelectorAll('.tab-btn').forEach((btn) => {
  btn.onclick = () => {
    if (guideOpen) setGuideOpen(false);
    switchTab(btn.dataset.tab);
  };
});

if (el('themeToggleBtn')) {
  el('themeToggleBtn').onclick = () => {
    const nextTheme = currentDarkTheme === 'obsidian' ? 'slate' : 'obsidian';
    currentDarkTheme = nextTheme;
    try { localStorage.setItem(DARK_THEME_STORAGE_KEY, nextTheme); } catch {}
    if (currentState?.config) currentState.config.darkTheme = nextTheme;
    syncTheme();
    setHint(
      nextTheme === 'obsidian'
        ? tr('已切换至：纯黑曜石', 'Switched dark theme: Obsidian')
        : tr('已切换至：深蓝灰', 'Switched dark theme: Classic Slate'),
      'ok',
      1800
    );
    updateConfig({ darkTheme: nextTheme }, 'global');
  };
}
if (el('helpGuideBtn')) {
  el('helpGuideBtn').onclick = () => setGuideOpen(!guideOpen);
}
if (el('closeGuideBtn')) {
  el('closeGuideBtn').onclick = () => setGuideOpen(false);
}
document.querySelectorAll('.guide-tab-btn').forEach((btn) => {
  btn.onclick = () => {
    guideSection = btn.dataset.gsec || 'basics';
    renderGuideDrawer();
  };
});
syncGuideNewDot();

el('langBtn').onclick = () => {
  const nextLang = currentLang === 'zh' ? 'en' : 'zh';
  currentLang = nextLang;
  if (currentState?.config) currentState.config.lang = nextLang;
  applyLangTexts();
  if (currentState) render(currentState);
  if (lastUsageSummary && el('usageSummaryDetails')?.open) renderUsageSummary(lastUsageSummary);
  updateConfig({ lang: nextLang }, 'global');
};

if (el('currencyToggleBtn')) {
  el('currencyToggleBtn').onclick = () => {
    const nextCurrency = currentState?.config?.currency === 'USD' ? 'CNY' : 'USD';
    if (currentState?.config) currentState.config.currency = nextCurrency;
    updateConfig({ currency: nextCurrency }, 'global');
    if (el('usageSummaryDetails')?.open) loadUsageSummary();
  };
}

el('maxCycleBtn').onclick = () => {
  const cur = currentState?.maxTokens || 200000;
  const ui = window.ContextPilotUI;
  const next = ui?.nextMaxTier
    ? ui.nextMaxTier(cur, {
        presetTiers: currentState?.presetMaxTokens,
        modelLimit: currentState?.modelLimit,
      })
    : (() => {
        const higher = MAX_TIERS.find((t) => t > cur && t <= 500000);
        return higher !== undefined ? higher : MAX_TIERS[0];
      })();
  updateConfig({ maxTokens: next }, 'session');
};

function applyCustomMaxFromInput(inputEl, closeBar = false, scope = 'session', allowEmptyPromote = false) {
  const raw = String(inputEl?.value || '').trim();
  let parsed = raw ? parseCustomCeiling(raw) : null;
  if (!raw && allowEmptyPromote) {
    parsed = currentState?.maxTokens || 200000;
  }
  if (!parsed) {
    setHint(tr('请输入有效上限，例如 200k、256k、500k、1M（范围 10K~10M）', 'Enter a valid ceiling, e.g. 200k, 256k, 500k, 1M (range 10K–10M)'), 'err', 3500);
    return;
  }
  if (inputEl) inputEl.value = '';
  if (closeBar) {
    el('customMaxBar').classList.add('hidden');
    el('maxCustomToggleBtn').classList.remove('active');
  }
  updateConfig({ maxTokens: parsed }, scope);
}

el('maxCustomToggleBtn').onclick = () => {
  const bar = el('customMaxBar');
  const open = bar.classList.toggle('hidden') === false;
  el('maxCustomToggleBtn').classList.toggle('active', open);
  if (open) el('customMaxInput').focus();
};

document.querySelectorAll('.preset-max-btn').forEach((btn) => {
  btn.onclick = () => {
    updateConfig({ maxTokens: Number(btn.dataset.max) }, 'session');
  };
});

el('customMaxApplyBtn').onclick = () => applyCustomMaxFromInput(el('customMaxInput'), false, 'session');
if (el('customMaxGlobalBtn')) {
  el('customMaxGlobalBtn').onclick = () => applyCustomMaxFromInput(el('customMaxInput'), false, 'global', true);
}
if (el('promoteCurrentCapBtn')) {
  el('promoteCurrentCapBtn').onclick = () => {
    const cur = currentState?.maxTokens || 200000;
    updateConfig({ maxTokens: cur }, 'global');
  };
}
if (el('resetCapBtn')) el('resetCapBtn').onclick = doResetSessionCap;
if (el('policyResetCapBtn')) el('policyResetCapBtn').onclick = doResetSessionCap;

el('customMaxInput').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') applyCustomMaxFromInput(el('customMaxInput'), false, 'session');
  if (e.key === 'Escape') {
    el('customMaxBar').classList.add('hidden');
    el('maxCustomToggleBtn').classList.remove('active');
  }
});

el('policyCustomMaxApplyBtn').onclick = () => applyCustomMaxFromInput(el('policyCustomMaxInput'), false, 'session');
if (el('policyCustomMaxGlobalBtn')) {
  el('policyCustomMaxGlobalBtn').onclick = () => applyCustomMaxFromInput(el('policyCustomMaxInput'), false, 'global', true);
}
el('policyCustomMaxInput').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') applyCustomMaxFromInput(el('policyCustomMaxInput'), false, 'session');
});

el('handoffBtn').onclick = doHandoff;
if (el('branchToggleBtn')) {
  el('branchToggleBtn').onclick = () => {
    const bar = el('branchGoalBar');
    if (!bar) return;
    bar.classList.toggle('hidden');
    if (!bar.classList.contains('hidden')) el('branchGoalInput')?.focus();
  };
}
if (el('viewCheckpointBtn')) {
  el('viewCheckpointBtn').onclick = async () => {
    try {
      const cid = getBoundCid() || currentState?.conversationId || '';
      const res = await apiFetch(`/api/checkpoint?conversationId=${encodeURIComponent(cid)}`, { cache: 'no-store' });
      const out = await res.json();
      if (!out.ok) return setHint(out.error || tr('读取检查点失败', 'Failed to read checkpoint'), 'err', 2500);
      el('modalTitle').textContent = 'CHECKPOINT.md';
      el('modalBody').textContent = out.markdown || '';
      el('refModal').classList.remove('hidden');
    } catch {
      setHint(tr('预览 CHECKPOINT.md 失败', 'Failed to preview CHECKPOINT.md'), 'err', 2500);
    }
  };
}
if (el('copyCheckpointBtn')) {
  el('copyCheckpointBtn').onclick = async () => {
    try {
      const cid = getBoundCid() || currentState?.conversationId || '';
      const res = await apiFetch(`/api/checkpoint?conversationId=${encodeURIComponent(cid)}`, { cache: 'no-store' });
      const out = await res.json();
      if (!out.ok) return setHint(out.error || tr('导出失败', 'Export failed'), 'err', 2500);
      await doCopyText(out.markdown || '', el('copyCheckpointBtn'));
    } catch {
      setHint(tr('复制 CHECKPOINT.md 失败', 'Failed to copy CHECKPOINT.md'), 'err', 2500);
    }
  };
}
function formatUsageDayDetail(d, mode = usageChartMode) {
  if (!d) return '';
  if (mode === 'cost') {
    const segs = Array.isArray(d.sessionBreakdown) ? d.sessionBreakdown : [];
    const segText = segs.length
      ? segs.map((s) => {
          const name = s.isOther ? tr(`其他(${s.otherCount || 1})`, `Other(${s.otherCount || 1})`) : String(s.title || '').slice(0, 12);
          return `${name} ${s.pct}%`;
        }).join(' · ')
      : tr('无会话记录', 'No chats');
    return tr(
      `${d.label} · ${d.totalCostText} (${d.turns}轮) · ${segText}`,
      `${d.label} · ${d.totalCostText} (${d.turns}t) · ${segText}`
    );
  }
  if (mode === 'watermark') {
    const m = d.tokenMix || {};
    return tr(
      `${d.label} · 均水位 ${Math.round(d.avgContextK)}K (超警戒 ${d.overWarnTurns}次) · 原始缓存 ${d.avgCacheRatio}% · 付费占比 缓${Math.round(m.cacheEqPct || 0)}%/入${Math.round(m.inputEqPct || 0)}%/出${Math.round(m.outputEqPct || 0)}%`,
      `${d.label} · Avg ${Math.round(d.avgContextK)}K (${d.overWarnTurns} alerts) · Raw Hit ${d.avgCacheRatio}% · Mix C${Math.round(m.cacheEqPct || 0)}%/I${Math.round(m.inputEqPct || 0)}%/O${Math.round(m.outputEqPct || 0)}%`
    );
  }
  return tr(
    `${d.label} · ${d.sessions}会话 ${d.turns}轮 · 能耗 ${d.energyPerTurnK}K/次 · /compact ${d.compactions}次 · 均水位 ${Math.round(d.avgContextK)}K · ${d.totalCostText}`,
    `${d.label} · ${d.sessions}c ${d.turns}t · ${d.energyPerTurnK}K/call · /compact ${d.compactions} · Avg ${Math.round(d.avgContextK)}K · ${d.totalCostText}`
  );
}

function renderLegendHtml(items, rightText = '') {
  const list = Array.isArray(items) ? items : [];
  return `
    <div class="uc-legend">
      ${list.map((it) => `
        <span class="uc-leg-item">
          <span class="${it.type === 'line' ? 'uc-sw-line' : 'uc-sw-bar'}" style="background:${it.color}"></span>${esc(it.label)}
        </span>
      `).join('')}
      ${rightText ? `<span class="mono muted" style="margin-left:auto">${esc(rightText)}</span>` : ''}
    </div>
  `;
}

function fmtDeltaPill(label, val, suffix = '%', lowerIsBetter = true) {
  if (val === null || val === undefined) {
    return `<div class="ab-delta-pill"><span class="muted">${esc(label)}</span><strong class="mono muted">—</strong></div>`;
  }
  const good = lowerIsBetter ? val <= 0 : val >= 0;
  const cls = good ? 'ok' : 'warn-text';
  const sign = val > 0 ? '+' : '';
  return `<div class="ab-delta-pill"><span class="muted">${esc(label)}</span><strong class="mono ${cls}">${sign}${val}${suffix}</strong></div>`;
}

async function createAbExperiment(mode) {
  if (abCreating) return;
  abCreating = true;
  renderUsageSummary(lastUsageSummary);
  try {
    const cid = getBoundCid() || currentState?.conversationId || '';
    const res = await apiFetch('/api/ab-create', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ conversationId: cid, mode }),
    });
    const out = await res.json();
    if (!out.ok) {
      setHint(out.error || tr('创建 A/B 对照会话失败', 'Failed to create A/B pair'), 'err', 3500);
    } else {
      abManualSelected = true;
      abBaselineSelection = out.baselineCid;
      abShieldedSelection = out.shieldedCid;
      setHint(
        tr(
          `已创建 A/B 对照组：${out.baselineCid.slice(0, 6)}(无护盾) vs ${out.shieldedCid.slice(0, 6)}(护盾全开)，请在两个会话发送相同任务`,
          `Created A/B pair: ${out.baselineCid.slice(0, 6)} (OFF) vs ${out.shieldedCid.slice(0, 6)} (ON). Send the same prompt to both.`
        ),
        'ok',
        6000
      );
      await loadUsageSummary(true);
    }
  } catch {
    setHint(tr('创建 A/B 对照会话出错', 'Error creating A/B pair'), 'err', 3000);
  } finally {
    abCreating = false;
    if (lastUsageSummary) renderUsageSummary(lastUsageSummary);
  }
}

function renderUsageSummary(summary) {
  const body = el('usageSummaryBody');
  if (!body || !summary) return;
  const ui = window.ContextPilotUI;
  const { today, prev6, week, days = [], abSummary, totalShieldSavedTokens } = summary;

  const modes = [
    { id: 'ab', zh: '护盾 A/B 对比', en: 'Shield A/B' },
    { id: 'cost', zh: '每日额度 & 调用量', en: 'Cost & Calls' },
    { id: 'watermark', zh: '水位 & 计费构成', en: 'Context & Mix' },
  ];

  const delta = today?.energyDeltaPct;
  const deltaHtml = delta !== null && delta !== undefined
    ? `<span class="uc-delta ${delta <= 0 ? 'ok' : 'warn-text'}">(${delta > 0 ? '+' : ''}${delta}%)</span>`
    : '';
  const todayDay = days.length ? days[days.length - 1] : null;

  let mainSectionHtml = '';
  if (usageChartMode === 'ab') {
    const sessions = Array.isArray(abSummary?.sessions) ? abSummary.sessions : [];
    if (!abManualSelected && abSummary?.recommendedPair) {
      abBaselineSelection = abSummary.recommendedPair.baselineCid;
      abShieldedSelection = abSummary.recommendedPair.shieldedCid;
    }
    const baseData = abBaselineSelection === 'auto'
      ? abSummary?.autoGroups?.baseline
      : (sessions.find((s) => s.cid === abBaselineSelection) || abSummary?.autoGroups?.baseline);
    const shieldData = abShieldedSelection === 'auto'
      ? abSummary?.autoGroups?.shielded
      : (sessions.find((s) => s.cid === abShieldedSelection) || abSummary?.autoGroups?.shielded);

    const abChart = ui?.buildAbComparisonSvg
      ? ui.buildAbComparisonSvg(baseData, shieldData, { lang: currentLang })
      : null;

    const optLabel = (s) => {
      const tag = s.benchmarkRole === 'baseline'
        ? tr('[对照]', '[Base]')
        : (s.benchmarkRole === 'shielded' ? tr('[实验]', '[Exp]') : (s.group === 'shielded' ? tr('[护盾]', '[Shd]') : ''));
      const shortTitle = String(s.title || s.cid.slice(0, 8)).slice(0, 16);
      return `${tag}${shortTitle} (${s.turns}${tr('轮', 't')}/${Math.round(s.avgContextK)}K)`;
    };

    const baseOpts = [
      `<option value="auto" ${abBaselineSelection === 'auto' ? 'selected' : ''}>${esc(tr(`自动均值 · 无护盾 (${abSummary?.autoGroups?.baseline?.sessions || 0}会话)`, `Auto Avg · Unshielded (${abSummary?.autoGroups?.baseline?.sessions || 0})`))}</option>`,
      ...sessions.map((s) => `<option value="${esc(s.cid)}" ${abBaselineSelection === s.cid ? 'selected' : ''}>${esc(optLabel(s))}</option>`),
    ].join('');

    const shieldOpts = [
      `<option value="auto" ${abShieldedSelection === 'auto' ? 'selected' : ''}>${esc(tr(`自动均值 · 已护盾 (${abSummary?.autoGroups?.shielded?.sessions || 0}会话)`, `Auto Avg · Shielded (${abSummary?.autoGroups?.shielded?.sessions || 0})`))}</option>`,
      ...sessions.map((s) => `<option value="${esc(s.cid)}" ${abShieldedSelection === s.cid ? 'selected' : ''}>${esc(optLabel(s))}</option>`),
    ].join('');

    const dlt = abChart?.deltas || {};
    mainSectionHtml = `
      <div class="ab-toolbar">
        <button class="chip-btn" id="btnAbClean" type="button" ${abCreating ? 'disabled' : ''}>${esc(abCreating ? tr('创建中…', 'Creating…') : tr('🧪 开双干净对照', '🧪 New Clean A/B'))}</button>
        <button class="chip-btn" id="btnAbHandoff" type="button" ${abCreating ? 'disabled' : ''}>${esc(tr('🔀 同起点交接对照', '🔀 Handoff A/B'))}</button>
        <button class="chip-btn" id="btnAbRefresh" type="button" title="${esc(tr('刷新数据', 'Refresh'))}">↻</button>
      </div>
      <div class="ab-select-row">
        <label class="ab-sel-wrap">
          <span class="muted">${esc(tr('对照组(无护盾)', 'Baseline (OFF)'))}</span>
          <select class="ab-select" id="selAbBase">${baseOpts}</select>
        </label>
        <label class="ab-sel-wrap">
          <span class="muted">${esc(tr('实验组(护盾开)', 'Shielded (ON)'))}</span>
          <select class="ab-select" id="selAbShield">${shieldOpts}</select>
        </label>
      </div>
      ${abChart ? `
        ${renderLegendHtml(abChart.legendItems, tr('柱高=均水位 · 内容构成', 'Height=Avg Ctx · Composition'))}
        <div class="uc-chart-box">${abChart.svg}</div>
        <div class="ab-delta-grid">
          ${fmtDeltaPill(tr('单次能耗', 'Energy/t'), dlt.energyPct, '%')}
          ${fmtDeltaPill(tr('平均水位', 'Avg Ctx'), dlt.ctxPct, '%')}
          ${fmtDeltaPill(tr('单轮费用', 'Cost/t'), dlt.costPct, '%')}
          ${fmtDeltaPill(tr('工具+文件', 'Tool+File'), dlt.noiseDiffPts, 'pt')}
        </div>
        <div class="uc-tooltip mono">
          ${esc(tr(
            `对照: ${baseData?.turns || 0}轮 · 能耗 ${baseData?.energyPerTurnK || 0}K · ${baseData?.costPerTurnText || '¥0'}/轮  vs  实验: ${shieldData?.turns || 0}轮 · 能耗 ${shieldData?.energyPerTurnK || 0}K · ${shieldData?.costPerTurnText || '¥0'}/轮`,
            `Base: ${baseData?.turns || 0}t · ${baseData?.energyPerTurnK || 0}K · ${baseData?.costPerTurnText || '$0'}/t  vs  Exp: ${shieldData?.turns || 0}t · ${shieldData?.energyPerTurnK || 0}K · ${shieldData?.costPerTurnText || '$0'}/t`
          ))}
        </div>
      ` : ''}
    `;
  } else {
    const chart = ui?.buildUsageChartSvg
      ? ui.buildUsageChartSvg(days, {
          mode: usageChartMode,
          lang: currentLang,
          currency: summary.currency || currentState?.config?.currency || 'CNY',
          warnThreshold: summary.warnThreshold || 160000,
        })
      : null;
    mainSectionHtml = chart ? `
      ${renderLegendHtml(chart.legendItems, week?.dateRange || '')}
      <div class="uc-chart-box" id="ucChartBox">${chart.svg}</div>
      <div class="uc-tooltip mono" id="ucTooltip">${esc(formatUsageDayDetail(todayDay, usageChartMode))}</div>
    ` : '';
  }

  body.innerHTML = `
    <div class="uc-tabs">
      ${modes.map((m) => `<button class="uc-tab ${usageChartMode === m.id ? 'active' : ''}" data-uc-mode="${m.id}" type="button">${esc(currentLang === 'en' ? m.en : m.zh)}</button>`).join('')}
    </div>
    ${mainSectionHtml}
    <div class="usage-grid-3">
      <div class="usage-card">
        <span class="muted">${esc(tr(`前 6 天 (${prev6?.dateRange || ''})`, `Prev 6D (${prev6?.dateRange || ''})`))}</span>
        <strong class="mono">${prev6?.energyPerTurnK ?? 0}K${tr('/次', '/t')}</strong>
        <span class="muted uc-sub">${tr(`日均 /compact ${prev6?.avgDailyCompactions ?? 0} · 水位 ${Math.round(prev6?.avgContextK || 0)}K`, `/compact ${prev6?.avgDailyCompactions ?? 0}/d · ${Math.round(prev6?.avgContextK || 0)}K`)}</span>
      </div>
      <div class="usage-card">
        <span class="muted">${esc(tr(`今日 (${today?.dateLabel || ''})`, `Today (${today?.dateLabel || ''})`))}</span>
        <strong class="mono">${today?.energyPerTurnK ?? 0}K${tr('/次', '/t')} ${deltaHtml}</strong>
        <span class="muted uc-sub">${tr(`/compact ${today?.compactions ?? 0}次 · 水位 ${Math.round(today?.avgContextK || 0)}K`, `/compact ${today?.compactions ?? 0} · ${Math.round(today?.avgContextK || 0)}K`)}</span>
      </div>
      <div class="usage-card">
        <span class="muted">${tr(`近 7 天 (${week?.sessions ?? 0}会话)`, `7D (${week?.sessions ?? 0} chats)`)}</span>
        <strong class="mono">${esc(week?.totalCostText || '¥0.00')}</strong>
        <span class="ok uc-sub">${tr(`缓存 ${week?.avgCacheRatio ?? 0}% · 护盾省 ${fmtK(totalShieldSavedTokens || 0)}`, `Hit ${week?.avgCacheRatio ?? 0}% · Shield ${fmtK(totalShieldSavedTokens || 0)}`)}</span>
      </div>
    </div>
  `;

  body.querySelectorAll('[data-uc-mode]').forEach((btn) => {
    btn.onclick = () => {
      usageChartMode = btn.dataset.ucMode;
      renderUsageSummary(lastUsageSummary);
    };
  });

  if (usageChartMode === 'ab') {
    if (el('selAbBase')) {
      el('selAbBase').onchange = (e) => {
        abManualSelected = true;
        abBaselineSelection = e.target.value;
        renderUsageSummary(lastUsageSummary);
      };
    }
    if (el('selAbShield')) {
      el('selAbShield').onchange = (e) => {
        abManualSelected = true;
        abShieldedSelection = e.target.value;
        renderUsageSummary(lastUsageSummary);
      };
    }
    if (el('btnAbClean')) el('btnAbClean').onclick = () => createAbExperiment('clean');
    if (el('btnAbHandoff')) el('btnAbHandoff').onclick = () => createAbExperiment('handoff');
    if (el('btnAbRefresh')) el('btnAbRefresh').onclick = () => loadUsageSummary(true);
  } else {
    const chartBox = el('ucChartBox');
    const tipEl = el('ucTooltip');
    if (chartBox && tipEl && days.length) {
      chartBox.onmousemove = (ev) => {
        const hit = ev.target.closest?.('.uc-hit');
        if (!hit) return;
        const idx = Number(hit.dataset.dayIdx);
        if (days[idx]) tipEl.textContent = formatUsageDayDetail(days[idx], usageChartMode);
      };
      chartBox.onmouseleave = () => {
        tipEl.textContent = formatUsageDayDetail(todayDay, usageChartMode);
      };
    }
  }
}

async function loadUsageSummary(forceRefresh = false) {
  const body = el('usageSummaryBody');
  if (!body) return;
  if (!lastUsageSummary) {
    body.innerHTML = `<div class="muted small">${tr('正在汇总本机近 7 天多会话用量…', 'Summarizing local 7-day multi-session usage…')}</div>`;
  }
  try {
    const cur = currentState?.config?.currency || 'CNY';
    const cid = getBoundCid() || currentState?.conversationId || '';
    const qCid = cid ? `&conversationId=${encodeURIComponent(cid)}` : '';
    const qRef = forceRefresh ? '&refresh=1' : '';
    const res = await apiFetch(`/api/usage-summary?currency=${encodeURIComponent(cur)}${qCid}${qRef}`, { cache: 'no-store' });
    const out = await res.json();
    if (!out.ok || !out.summary) {
      body.innerHTML = `<div class="muted small">${esc(out.error || tr('暂无数据', 'No data'))}</div>`;
      return;
    }
    lastUsageSummary = out.summary;
    renderUsageSummary(lastUsageSummary);
  } catch {
    body.innerHTML = `<div class="muted small">${tr('加载本地用量汇总失败', 'Failed to load local usage summary')}</div>`;
  }
}

if (el('usageSummaryDetails')) {
  el('usageSummaryDetails').addEventListener('toggle', (e) => {
    if (e.target.open) loadUsageSummary();
  });
}
el('copyBtn').onclick = () => doCopyText('/compact', el('copyBtn'));
el('copyGuidedBtn').onclick = () => doCopyText(el('guidedCompactBox').value || '/compact', el('copyGuidedBtn'));
el('clearCatFilter').onclick = (e) => { e.preventDefault(); e.stopPropagation(); highlightCat = null; if (currentState) render(currentState); };
if (el('cacheGuardHandoffBtn')) el('cacheGuardHandoffBtn').onclick = () => doHandoff();
if (el('cacheGuardDismissBtn')) {
  el('cacheGuardDismissBtn').onclick = () => {
    const b = el('cacheGuardBanner');
    if (b) {
      dismissedGuardKey = b.dataset.guardKey || '';
      b.classList.add('hidden');
    }
  };
}

el('chkAutoSilent').onchange = (e) => updateConfig({ autoSilent: e.target.checked });
let globalScopeWarnedOnce = false;
el('chkScopeSession').onchange = (e) => {
  if (e.target.checked) {
    updateConfig({ scopeToSession: true }, 'global');
    return;
  }
  if (!globalScopeWarnedOnce) {
    // Revert checkbox visually until user explicitly confirms consequences once
    e.target.checked = true;
    el('scopeConfirmModal').classList.remove('hidden');
    return;
  }
  updateConfig({ scopeToSession: false }, 'global');
};
el('scopeConfirmCancel').onclick = () => {
  el('chkScopeSession').checked = true;
  el('scopeConfirmModal').classList.add('hidden');
};
el('scopeConfirmOk').onclick = () => {
  globalScopeWarnedOnce = true;
  el('scopeConfirmModal').classList.add('hidden');
  el('chkScopeSession').checked = false;
  updateConfig({ scopeToSession: false }, 'global');
};
el('scopeConfirmModal').onclick = (e) => {
  if (e.target === el('scopeConfirmModal')) {
    el('chkScopeSession').checked = true;
    el('scopeConfirmModal').classList.add('hidden');
  }
};
el('resetSessionBtn').onclick = doResetSessionConfig;
el('chkAutoPhase').onchange = (e) => updateConfig({ autoDetectPhase: e.target.checked });
el('chkL0').onchange = (e) => updateConfig({ l0Enabled: e.target.checked });
if (el('chkReadShield')) el('chkReadShield').onchange = (e) => updateConfig({ readShield: e.target.checked });
el('chkDedup').onchange = (e) => updateConfig({ l0DedupReads: e.target.checked });
el('chkL1').onchange = (e) => updateConfig({ l1Enabled: e.target.checked });
el('rngL1').oninput = (e) => { el('valL1').textContent = `${e.target.value}%`; };
el('rngL1').onchange = (e) => updateConfig({ l1Pct: Number(e.target.value) });
el('rngKeepTurns').oninput = (e) => { el('valKeepTurns').textContent = tr(`最近 ${e.target.value} 轮`, `Last ${e.target.value} turns`); };
el('rngKeepTurns').onchange = (e) => updateConfig({ keepRecentTurns: Number(e.target.value) });
el('chkL2').onchange = (e) => updateConfig({ l2Enabled: e.target.checked });
el('rngL2').oninput = (e) => { el('valL2').textContent = `${e.target.value}%`; };
el('rngL2').onchange = (e) => updateConfig({ l2Pct: Number(e.target.value) });
el('chkCacheAlign').onchange = (e) => updateConfig({ cacheAlign: e.target.checked });
el('chkL3').onchange = (e) => updateConfig({ l3Enabled: e.target.checked });
el('rngL3').oninput = (e) => { el('valL3').textContent = `${e.target.value}%`; };
el('rngL3').onchange = (e) => updateConfig({ l3Pct: Number(e.target.value) });
el('chkAutoSwitch').onchange = (e) => updateConfig({ autoSwitchOnHandoff: e.target.checked });
if (el('chkSafeBoundary')) el('chkSafeBoundary').onchange = (e) => updateConfig({ safeBoundaryHandoff: e.target.checked });
if (el('chkAutoRelay')) {
  el('chkAutoRelay').onchange = (e) => {
    if (el('relayDepthRow')) el('relayDepthRow').classList.toggle('hidden', !e.target.checked);
    updateConfig({ autoRelay: e.target.checked });
  };
}
if (el('rngMaxRelay')) {
  el('rngMaxRelay').oninput = (e) => {
    if (el('valMaxRelay')) el('valMaxRelay').textContent = tr(`最多 ${e.target.value} 棒`, `Max ${e.target.value} hops`);
  };
  el('rngMaxRelay').onchange = (e) => updateConfig({ maxRelayDepth: Number(e.target.value) });
}
document.querySelectorAll('input[name="l3Mode"]').forEach((r) => {
  r.onchange = () => {
    if (!r.checked) return;
    if (r.value === 'handoff') {
      // Selecting "无损开新会话" defaults Long-Task Auto-Relay ON (user can still uncheck manually)
      if (el('chkAutoRelay')) el('chkAutoRelay').checked = true;
      if (el('relayDepthRow')) el('relayDepthRow').classList.remove('hidden');
      updateConfig({ l3Mode: 'handoff', autoRelay: true });
    } else {
      updateConfig({ l3Mode: r.value });
    }
  };
});

el('btnRunL1').onclick = () => doManualCompact('L1');
el('btnRunL2').onclick = () => doManualCompact('L2');

let surgeonSearchTimer = null;
el('surgeonSearch').oninput = (e) => {
  surgeonQuery = e.target.value;
  clearTimeout(surgeonSearchTimer);
  surgeonSearchTimer = setTimeout(() => { if (currentState) renderSurgeon(currentState); }, 160);
};
document.querySelectorAll('.cat-btn').forEach((b) => {
  b.onclick = () => {
    surgeonCategory = b.dataset.cat || 'all';
    document.querySelectorAll('.cat-btn').forEach((x) => x.classList.toggle('active', x === b));
    if (currentState) renderSurgeon(currentState);
  };
});
if (el('btnBatchMaskLow')) el('btnBatchMaskLow').onclick = () => doBatchSurgeon('mask');
if (el('btnBatchRestoreAll')) el('btnBatchRestoreAll').onclick = () => doBatchSurgeon('restore');
if (el('chkCheckUpdates')) el('chkCheckUpdates').onchange = (e) => updateConfig({ checkUpdates: e.target.checked }, 'global');
if (el('btnCheckUpdateNow')) el('btnCheckUpdateNow').onclick = () => checkPluginUpdates(true);
if (el('btnExportReport')) el('btnExportReport').onclick = exportDiagnosticReport;
if (el('updateApplyBtn')) el('updateApplyBtn').onclick = applyPluginUpdate;
if (el('updateDismissBtn')) {
  el('updateDismissBtn').onclick = async () => {
    el('updateBanner')?.classList.add('hidden');
    if (latestUpdateInfo?.latestVersion) {
      try {
        await apiFetch('/api/update-dismiss', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ version: latestUpdateInfo.latestVersion }),
        });
      } catch {}
    }
  };
}
if (el('modalLoadMore')) {
  el('modalLoadMore').onclick = () => {
    if (activeModalRef?.ref) previewRef(activeModalRef.ref, activeModalRef.endLine + 1, true);
  };
}
if (el('modalCopyBtn')) {
  el('modalCopyBtn').onclick = async () => {
    const text = el('modalBody')?.textContent || '';
    if (!text) return;
    try {
      await apiFetch('/api/copy-compact', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text }),
      });
      setHint(tr('✓ 已复制到剪贴板', '✓ Copied to clipboard'), 'ok', 2000);
    } catch {
      setHint(tr('复制失败', 'Copy failed'), 'err', 2000);
    }
  };
}
document.querySelectorAll('.fp-btn').forEach((b) => {
  b.onclick = () => {
    surgeonFilter = b.dataset.sf;
    document.querySelectorAll('.fp-btn').forEach((x) => x.classList.toggle('active', x === b));
    if (currentState) renderSurgeon(currentState);
  };
});
document.querySelectorAll('.sp-btn').forEach((b) => {
  b.onclick = () => {
    surgeonSort = b.dataset.sort;
    document.querySelectorAll('.sp-btn').forEach((x) => x.classList.toggle('active', x === b));
    if (currentState) renderSurgeon(currentState);
  };
});

el('ftsBtn').onclick = doFtsSearch;
el('ftsInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') doFtsSearch(); });
el('memAddBtn').onclick = addMemory;
el('memInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') addMemory(); });
el('modalClose').onclick = () => el('refModal').classList.add('hidden');
el('refModal').onclick = (e) => { if (e.target === el('refModal')) el('refModal').classList.add('hidden'); };

if (el('liveEventsDetails')) {
  el('liveEventsDetails').addEventListener('toggle', (e) => {
    if (e.target.open && currentState) renderLiveEvents(currentState);
  });
}

initHandoffPickers();
applyLangTexts();
document.addEventListener('visibilitychange', () => {
  if (document.hidden) clearTimeout(pollTimer);
  else poll();
});
window.addEventListener('focus', () => { if (!document.hidden) poll(); });
poll();
if (el('usageSummaryDetails')?.open) loadUsageSummary();
setTimeout(() => checkPluginUpdates(false), 2000);
