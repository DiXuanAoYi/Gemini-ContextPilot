---
name: context-pilot
description: Manage Antigravity context windows with real-time token telemetry, L0 pre-context command & read_file shielding, SQLite FTS5 reversible archive recall, phase-aware L1/L2 archive & checkpoint layer, and zero-token L3 session handoff. Use when inspecting context usage, searching archived logs/outputs, pinning/listing/unpinning key architectural invariants, or triggering guided compaction / clean handoff.
---

# ContextPilot Workflow Guide

`context-pilot` combines a live **Sidecar Context Meter Pane** (`sidecar://context-pilot/context_pilot/`), automatic **L0 pre-context compression + L1/L2 silent archive/checkpoint + L3 clean handoff hooks**, and **7 zero-dependency MCP tools** backed by a local SQLite FTS5 reversible archive.

> Note: When multiple conversations run in parallel, pass `conversationId` explicitly to MCP tools so session-scoped queries and memory pins never fall back to guessing the latest active session.

## Capabilities

1. **Open the Side Pane**: When the user asks to view context usage, KV-Cache hit rate, dynamic compaction controls, update status, or the Context Surgeon, surface the clickable sidecar pill:
   `[ContextPilot](sidecar://context-pilot/context_pilot/)`
2. **Inspect Live Telemetry**: Call `context_pilot_status` to check exact tokens (`input_tokens + cache_read_tokens`), 200K pricing cliff proximity, KV-Cache ratio, `burnRatePerTurn`, `pricing`, `cacheAnomaly`, `modelLimit`, `categories`, detected task phase (`research` / `coding` / `debugging` / `review`), cumulative saved vs archived tokens, and `candidateConversations` (when parallel sessions are detected).
3. **Recall Compressed Outputs Losslessly**:
   - Call `context_pilot_search_archive(query, conversationId)` to run BM25 full-text search across every L0-intercepted log and L1/L2-archived block.
   - Call `context_pilot_restore_ref(ref, startLine, endLine, conversationId)` to inspect exact line ranges (capped at 400 lines / 32KB per call to protect the active window).
4. **Manage Structured Working Memory**:
   - Call `context_pilot_list_memory(conversationId)` to inspect existing pinned invariants before adding new ones.
   - Call `context_pilot_pin_memory(content, kind, tag, conversationId)` with standard `kind` values (`决策` | `约束` | `修改文件` | `已排除坑点` | `待办`) whenever critical decisions or ruled-out hypotheses must survive compaction and L3 handoffs.
   - Call `context_pilot_unpin_memory(id, conversationId)` to remove obsolete or superseded memory items.
5. **Dynamic Compaction & Clean Handoff**:
   - Call `context_pilot_compact_handoff(action="dry_run")` to preview which blocks will be masked/folded.
   - Call `context_pilot_compact_handoff(action="checkpoint")` to write/refresh `CHECKPOINT.md` immediately.
   - Call `context_pilot_compact_handoff(action="set_phase", phase="debugging"|"coding"|"research"|"review")` to shift dynamic weights and thresholds.
   - Call `context_pilot_compact_handoff(action="handoff_brief")` to generate a structured `CHECKPOINT.md`, guided `/compact` directive, and clean handoff brief.
