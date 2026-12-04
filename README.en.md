# ContextPilot

<p align="center">
  <strong>Zero-Dependency Automatic Context Governance Plugin for Google Antigravity 2.0</strong><br/>
  Context Watermark Monitor · L0–L3 Tiered Shield & Archive · SQLite FTS5 Recall · A/B Benchmark · Clean Handoff
</p>

<p align="center">
  <a href="./README.md">简体中文</a> ·
  <a href="https://github.com/DiXuanAoYi/Gemini-ContextPilot/releases">Releases</a> ·
  <a href="./CHANGELOG.md">Changelog</a> ·
  <a href="./LICENSE">MIT License</a>
</p>

> **Why ContextPilot — The 200K Pricing Cliff**: Crossing 200K triggers long-context tiered pricing (up to 2x on Pro models), and approaching 256K triggers forced compaction that shatters your KV-Cache. ContextPilot is built for Google's agentic development platform Antigravity (deeply integrated with Gemini models) to keep sessions safely under 200K without losing memory.

---

<p align="center">
  <img src="./docs/images/context-200k-curve.png" alt="Why Context Usage Past 200K Causes a Cost Cliff" width="100%" />
</p>

<table>
  <tr>
    <td align="center" width="33%">
      <img src="./docs/images/screenshot-dashboard.png" alt="ContextPilot Real-Time Context Meter & 10x10 Dot Matrix" /><br/>
      <sub><b>Real-Time Context Meter · 10×10 Matrix & Quota Actions</b></sub>
    </td>
    <td align="center" width="33%">
      <img src="./docs/images/screenshot-analytics-ab.png" alt="ContextPilot 7-Day Multi-Session Usage & Pure A/B Benchmark" /><br/>
      <sub><b>7-Day Usage Overview & Pure-Observation A/B Benchmark</b></sub>
    </td>
    <td align="center" width="33%">
      <img src="./docs/images/screenshot-policy.png" alt="ContextPilot Phase-Aware Dynamic Policy & L0-L3 Shields" /><br/>
      <sub><b>Phase-Aware Dynamic Policy · L0–L3 Shields & Sliders</b></sub>
    </td>
  </tr>
</table>

## Key Features

1. **Real-Time Sidecar Context Meter (`aux_pane`)**
   - Read-only telemetry directly from local `conversations/<id>.db` and `transcript.jsonl` via Node's built-in `node:sqlite` (**zero npm dependencies**, zero LLM token overhead).
   - Default **`200K`** pricing-cliff ceiling with one-click **`200K / 500K / 1M`** presets and custom input (`10K–10M`), plus model hard-limit checks.
   - **10×10 interactive category dot matrix** (System / MCP / Summary / Chat / Files / Tools / Pinned), KV-Cache hit rate & short-interval drop anomaly detector, reference pricing estimator (CNY/USD), and token trend sparkline.
   - Automatic high-contrast dark/light theme support and full **ZH / EN bilingual toggle**.

2. **7-Day Multi-Session Usage & Pure-Observation A/B Benchmark (v1.6.0)**
   - **Shield A/B Comparison (Scheme C — Content Category Breakdown)**: Side-by-side stacked comparison of Baseline (Shield OFF) vs. ContextPilot (Shield ON) showing average context watermark, System/Chat/Files/Tools composition, and delta badges. Includes one-click **New Clean A/B** and **Handoff A/B** pair launchers; baseline sessions set `benchmarkRole: 'baseline'` to bypass 100% of hooks identically to having the plugin disabled.
   - **Daily Cost & Calls (Scheme B — Top-3 Chats + Other)**: Stacked daily call bars colored by Top 1 / Top 2 / Top 3 sessions + Other, overlaid with daily cost line and per-session share tooltips.
   - **Context Watermark & Billing Mix (Scheme A — Billing-Weighted Mix)**: Stacked daily bars by Cache (`0.1x`), New Input (`1x`), and Output (`5x`) overlaid with average context watermark and red warning threshold line.

3. **L0 Pre-Context True Compression Shield (Zero LLM Cost)**
   - **Command Output Shield**: Intercepts verbose dev commands (`npm/pnpm/pytest/cargo/vitest/jest/go test/tsc/git diff/rg/grep/find/tree/docker logs/kubectl logs/curl`, etc.) via `PreToolUse` (`overwrite`), preserving 100% of errors and summaries while archiving full raw output to local **SQLite FTS5** with `ref#xxxx` handles.
   - **Large File Read Shield & Duplicate-Read Pre-Shield**: Caps oversized `read_file`/`view_file` calls (default 400 lines/call) before entering context, and clamps unchanged duplicate full reads to 30 lines via SHA-256 fingerprinting.

4. **Phase-Aware Archive Layer & Silent L3 Clean Handoff**
   - **4 Dynamic Phase Presets**: Research, Coding, Debugging, and Review (auto-detected or manually selected).
   - **L1/L2 Zero-Injection Archiving**: Silently archives stale low-priority blocks to FTS5 and maintains `CHECKPOINT.md` without bloating prompts.
   - **L3 Clean Handoff (True Reset)**: Packages pinned invariants, edited files, and archive refs into a fresh **0-token conversation** (with optional branch focus goal), automatically inheriting session config and pinned memory.

5. **Context Surgeon & 5 Built-in MCP Tools**
   - Sort blocks by **Tokens ↓ / Score ↑ / Recent ↓**, filter by status, and **Pin / Mask / Restore** individual context blocks.
   - Built-in stdio MCP tools: `context_pilot_status`, `context_pilot_search_archive`, `context_pilot_restore_ref`, `context_pilot_pin_memory`, and `context_pilot_compact_handoff`.

---

## Tiered Architecture & Honest Boundaries

| Tier | Timing | Behavior |
| :--- | :--- | :--- |
| **L0 Command + Read + Dedup Shield** | Before tool execution (`PreToolUse overwrite`) | **True compression**: oversized output & files never enter the active window |
| **L1 / L2 Rolling Archive & Checkpoint** | At configured watermark thresholds | **Silent archive**: archives to FTS5 & updates `CHECKPOINT.md`; does not rewrite already-sent history |
| **L3 Clean Handoff** | High watermark (default 80% / 200K) | **True reset**: starts a clean 0-token session inheriting config & memory |

---

## Requirements & Installation

- **Prerequisites**: Google Antigravity 2.0+ and **Node.js ≥ 22.5.0** (uses built-in `node:sqlite`, no `npm install` needed).
- **Platforms**: Windows / macOS / Linux (clipboard auto-detects PowerShell UTF-8 / `pbcopy` / `wl-copy` / `xclip` / `xsel`).

```bash
# 1. Clone the repository
git clone https://github.com/DiXuanAoYi/Gemini-ContextPilot.git
cd Gemini-ContextPilot

# 2. Run the hermetic test suite (23 tests)
npm test

# 3. Install to ~/.gemini/config/plugins/context-pilot
npm run install-plugin
```

Enable `ContextPilot` in Antigravity's **Plugins Manager**, then open the sidecar pane.

To uninstall:

```bash
npm run uninstall-plugin
```

---

## Privacy & Session Isolation

- **100% Local**: Zero telemetry, zero external network calls, zero npm dependencies. All data stays in `~/.gemini/antigravity/plugin_data/context-pilot/`.
- **Per-Session Config Isolation**: Edits default to current-session-only (`session-configs/<id>.json`), keeping other parallel sessions untouched.
- **Automatic Retention**: `SessionStart` prunes archive rows older than 30 days or beyond 5,000 entries; pinned memory items are never pruned.

## Contact

Issues, PRs, and feedback are always welcome:

- **Email**: `dixuanaiyi@gmail.com`
- **QQ**: `1372726918`

## License & Disclaimer

Released under the [MIT](./LICENSE) License © DiXuanAoYi / ContextPilot. Free for personal and team use, modification, and distribution (please retain the original copyright and license notice).

This plugin runs 100% locally. Cost and savings figures displayed in the sidecar are estimates for reference only; please refer to official billing for actual charges.
