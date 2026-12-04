# Changelog

## 1.7.0
- Add: **KV-Cache Shatter Stop-Loss Banner** — `detectCacheAnomaly` now distinguishes mid-session `model_switch` vs `cache_drop` and surfaces a one-click Clean Handoff stop-loss banner whenever high-context sessions (`>= 80K`) lose cache.
- Add: **Idle TTL Risk Guard** (`detectCacheTtlRisk`) — proactively warns before resuming high-watermark sessions (`>= 100K`) that have been idle `>= 5 min` so users can hand off cleanly instead of paying full-history re-billing.
- Add: **Cross-Model Clean Handoff Selector** — switch target model (`Keep current / Pro / Flash / Flash-Lite`) directly into a fresh 0-Token handoff chat in one step.
- UI & Defaults: Collapsible Category Breakdown panel (collapsed by default) and `l3Mode` default set to `'in-session'` (guided `/compact`).

## 1.6.0
- Add: 7-day multi-session usage overview upgraded with 3 stacked visualization modes — **Tab 1: Shield A/B Comparison** (Scheme C content category breakdown), **Tab 2: Daily Cost & Calls** (Scheme B Top-3 chats + Other stacked bars), and **Tab 3: Watermark & Billing Mix** (Scheme A billing-weighted Cache 0.1x / Input 1x / Output 5x stacked bars).
- Add: Pure-observation A/B benchmark mode (`benchmarkRole: 'baseline' | 'shielded'`) with 100% hook pass-through and one-click `POST /api/ab-create` paired session launcher (clean pair or shared-checkpoint handoff pair).
- Change: Replaced standalone Top-5 Hogs card with built-in Context Surgeon sorting (`Tokens ↓`, `Score ↑`, `Recent ↓`).
- Fix: Full ZH/EN bilingual parity (fixed `#langBtn` state persistence & remaining hardcoded labels), dark/light theme high-contrast chart colors, CNY FX rate consistency (`7.1`), and Linux Wayland/X11 clipboard fallback (`wl-copy` → `xclip` → `xsel`).
- Security & Performance: Config key whitelist & clamp guards, FTS5 hyphen/LIKE escaping, SQLite transactions & 7 indexes, 10MB shell capture cap, HTTPS LS support, MCP JSON-RPC error validation, and DOM node pooling.

## 1.5.0
- Fix: Native DB 6-way breakdown now maps host `Tools` (JSON schemas) to `mcp` and splits `Chat Messages` children by `stepIndex` into `chat`, `files`, `tools`, and `system`, restoring exact `已读源码文件` vs `用户与助手对话` attribution.
- Add: Top 5 Token Hogs list in Meter tab (click to jump straight to Context Surgeon).
- Change: L1/L2 auto-archiving is now 100% zero-injection silent (eliminating 300+ token reverse prompt bloat).
- Add: Duplicate full-read pre-shield (`planDuplicateReadShield`) clamps unchanged re-reads to 30 lines before entering context.
- Add: L3 Branch Handoff with optional custom focus goal + one-click `CHECKPOINT.md` preview/copy.
- Add: Lightweight local multi-session usage summary (Today / Last 7 Days) in Meter tab.

## 1.4.0
- Add: Windows-safe atomic writes (`core/atomic-fs.mjs`) for config.json, per-session configs, and CHECKPOINT.md.
- Add: Read-only native `conversations/<cid>.db` protobuf telemetry (`core/native-db.mjs`) for host-reported category breakdown, `/compact` pending watermark correction (prevents L3 misfire), compaction count, and decode TPS.
- Add: Reference session pricing & KV-Cache savings (`core/pricing.mjs`, USD/CNY toggle, >200K tiered multiplier).
- Add: Model physical ceiling detection & warning (`core/model-limits.mjs`) with one-click fit button in Sidecar.
- Add: Short-interval KV-Cache drop anomaly red highlight (`detectCacheAnomaly`) and native SVG token trend sparkline (`buildSparklineSvg`).

## 1.3.0
- UI: Highlight active task phase badge in top header with phase-specific colors (`research`/`coding`/`debugging`/`review`).
- UI: Show vibrant green `运行中` (`Active`) pill when running instead of appending `· 运行中` onto watermark level text.
- UI: Add Read Shield toggle in Policy tab; clarify L1/L2 as archive & checkpoint layer across UI, README, SKILL, and AGENTS rules.
- Shield: Expand L0 pre-context shield to cover `rg`/`grep`/`find`/`tree`/`Get-ChildItem`/`docker logs`/`kubectl logs` and `view_file` (`AbsolutePath`), with search/list summary compression.
- Security: Session-scope `/api/archive/ref`, `/api/archive/search`, and MCP `context_pilot_restore_ref` to prevent cross-session archive reads.
- MCP: Detect parallel recently active sessions when `conversationId` is guessed and surface candidate session IDs in warnings.
- Accuracy: Upgrade `estimateTokens` to a BPE-aware estimator distinguishing CJK, words, digits, code punctuation, and indentation.
- Tests: Add UI helper behavior tests, security boundary tests, token estimator tests, expanded L0/ReadShield tests, and loopback-free L3 tests.

## 1.2.0
- Add: Read Shield (PreToolUse overwrite on read_file) — hybrid pre-context truncation + post-hoc archive.
- Add: config readShield / readShieldMaxLines (per-session overridable).

## 1.1.0
- Fix: archive refs widened to 8 hex with collision probing (no more silent overwrite of archives).
- Add: retention (`pruneArchives`) on SessionStart; pinned memory is never pruned.
- Fix: L3 hook releases the handoff lock after a definitive RPC failure and retries after 60 s.
- Fix: memory delete and MCP archive search are session-scoped.
- Change: sidecar `/api/state` is read-only; auto-handoff moved to `POST /api/auto-handoff` (`core/auto-handoff.mjs`).
- Change: removed implicit cross-session handoff cooldown (opt-in via `cooldownMs`).
- Change: UI labels savings as an estimate; MCP reports how the session id was resolved.
- Add: LICENSE, CHANGELOG, CI workflow, hermetic tests.

## 1.0.0
- Initial release: L0 shield, L1/L2/L3 pipeline, FTS5 archive, sidecar, MCP server, per-session config.
