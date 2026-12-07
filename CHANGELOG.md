# Changelog

## 1.9.0
- Add: **Safe-Boundary Graceful Handoff & Long-Task Auto-Relay** (`core/handoff-rpc.mjs`, `hooks/pre-invocation-guard.mjs`, `hooks/session-lifecycle.mjs`, `server/mcp-server.mjs`) — two-stage soft wrap-up at `l3Pct` followed by atomic `Stop`-hook handoff (with hard circuit-breaker at `l3Pct + hardBufferPct`), structured task state via MCP tool `context_pilot_save_task_state`, live Git working-tree snapshot in checkpoints/handoff briefs, and automatic multi-hop relay with configurable safety cap (`maxRelayDepth`, default `5`).
- Add: **Ascending, Host-Cap-Aware Context Ceiling Cycling** (`core/model-limits.mjs`, `sidecars/context_pilot/ui-helpers.js`) — clicking the ceiling chip always steps upward first (e.g. `256K → 500K → 200K`), respects Antigravity's current `512K` host cap (`500K` practical cycle ceiling), and automatically expands to `1M` / `2M` when future Antigravity runtime telemetry (`reportedMaxTokens`) lifts the host limit.
- Add: **Built-in Quick-Start Usage Guide Drawer** (`sidecars/context_pilot/index.html`, `app.js`, `styles.css`) — top-bar `指南` / `Guide` button opens a clean 3-section bilingual guide (`Basics & Cap`, `3 Actions`, `L3 & Relay`) that temporarily replaces the body pane while open, with clickable jump cards and first-visit indicator dot.
- Add: **Obsidian Carbon Dark Theme & Dark Theme Switcher** — new pure carbon-black `obsidian` dark palette set as the default dark theme while preserving classic blue-gray `slate` (`dark`) and automatic host light-mode sync; top-bar `主题` / `Theme` chip toggles between Obsidian and Slate in dark mode and auto-hides in light mode.
- Change: Default L3 high-watermark threshold raised from `80%` to `90%`, default `maxRelayDepth` raised from `3` to `5`, and selecting `无损开新会话` (`l3Mode: 'handoff'`) now defaults Long-Task Auto-Relay ON (still manually toggleable).

## 1.8.1
- Fix: Added loading state (`Checking…`), inline status bar (`#updateStatusLine`), and smooth scroll-to-banner feedback when clicking "Check Updates" in the Strategy tab.
- UI: Restored the scope reset button label from "全部恢复全局" back to "恢复全局".

## 1.8.0
- Add: **GitHub Release Auto-Update Checker & One-Click Safe Updater** (`core/updater.mjs`, `scripts/update.mjs`, Sidecar banner & `POST /api/update-apply`) — 24h cached read-only version check, SHA-256 archive verification, GitHub origin allowlist, and code-only sync that preserves `plugin_data/context-pilot`.
- Add: **Unified Model Registry (`core/model-registry.mjs`)** — single source of truth for model ID normalization, effort specs, context hard limits, and split >200K input/output tiered pricing (fixes compound suffix regex `-tiered-high`, `gpt-5-4`/`gpt-4-1` limit matching, and `claude-opus-4-6` spec drift).
- Add: **MCP Working Memory Read/Delete Tools** — added `context_pilot_list_memory` and `context_pilot_unpin_memory`; added 400-line / 32KB output cap on `context_pilot_restore_ref`, strict `action`/`phase` validation on `context_pilot_compact_handoff`, JSON-RPC 2.0 compliance fixes, and dynamic package version reporting.
- Add: **Sidecar UX & Diagnostics** — archive modal pagination (`+400 lines`) & copy button, Context Surgeon category filter + batch archive/restore + direct `ref#` preview, one-click Markdown diagnostic report export (`/api/export-report`), narrow sidebar responsive layout (`@media (max-width: 340px)`), Escape-to-close modals, dropdown keyboard navigation, and complete ZH/EN i18n.
- Perf: External-content FTS5 table migration (halves archive DB storage & eliminates full-scan deletes), multi-term CJK `LIKE` fallback with highlighted snippets, head/tail 64KB + mtime caching in `model-discovery.mjs`, `PostToolUse` matcher narrowed to file tools, `/api/state` revision-based skip, batched SQL metadata lookup in `usage-summary.mjs`, and 24h throttled `pruneArchives`.
- Security & Reliability Fixes:
  - Fixed stored XSS in model picker & usage summary (`esc()` + strict model ID character allowlist).
  - Fixed cross-process SQLite read-modify-write races in `updateSessionState` and `setBlockOverride`, and placed `PRAGMA busy_timeout` before `WAL`.
  - Fixed `readTailBytes` `Buffer.allocUnsafe` short-read/UTF-8 slicing, WAL mtime awareness in `usage-summary`/`model-discovery`, DST-safe 7-day calendar bucketing, and Scheme C `effectiveTotalTokens` attribution.
  - Fixed `pre-invocation-guard.mjs` ReadShield early return, `l3_warned_at` reset after `/compact`, separate `l3_rpc_backoff_until`, and `currentModel` preservation in `/api/auto-handoff` & Hook L3 handoff.
  - Fixed `l0-exec-wrapper.mjs` signal exit code (`128`), 10MB capture truncation boundary flag & exit tag; fixed `read-shield.mjs` `ByteOffset` pass-through & `>20MB` fail-closed clamping; fixed `filter.mjs` word boundaries & Windows drive-letter search paths.
- Engineering & CI: Upgraded `install.mjs` (Node `>=22.5.0` check, `--target`, stale-file cleanup), `uninstall.mjs` (`--purge`), CI syntax/version/smoke gates, and automated Release `.tar.gz` + `SHA256SUMS.txt` asset publishing.

## 1.7.1
- Add: **Dynamic Local Model Discovery & Thinking Strength Dual Picker** (`core/model-discovery.mjs`) — auto-discovers models present in local Antigravity conversations with family grouping, context window badges, and effort level selection (`Auto / Low / Medium / High / XHigh`) with automatic tier fallback.
- Add: **Dual Global/Session Context Cap** — `256K` global default baseline with `200K` initial per-session golden ceiling and one-click cap-only reset.
- Add: Automated GitHub Release workflow (`.github/workflows/release.yml`).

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
