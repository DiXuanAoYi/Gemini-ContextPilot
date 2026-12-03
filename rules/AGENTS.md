# ContextPilot Context Engineering Rules

When the `context-pilot` plugin is active, follow these lightweight discipline rules to protect the context window and KV-Cache efficiency:

1. **Honor L0 Archive Handles (`ref#...`)**: When a command output is filtered by `[ContextPilot L0]` and returns an archive reference (e.g., `ref#l0xxxx`), do NOT re-run the same verbose command just to see full logs. Use `context_pilot_search_archive` (BM25 full-text search) or `context_pilot_restore_ref` (line-sliced retrieval) to pull only the exact lines needed.
2. **Avoid Redundant Full File Re-Reads**: Do not re-read unchanged large files repeatedly in the same session. Use targeted line ranges (`StartLine`/`EndLine`) when re-checking specific symbols.
3. **Pin Core Invariants Early**: Whenever a major architectural decision, strict constraint, or hard-won debugging root cause is confirmed, call `context_pilot_pin_memory` (passing `conversationId` when known) so it survives L1/L2 archiving and L3 clean handoffs without loss.
4. **Never Read Old `transcript.jsonl` After Handoff**: When continuing in a fresh ContextPilot L3 handoff conversation, trust the structured handoff brief and `CHECKPOINT.md` — never read the previous session's raw `transcript.jsonl`.
5. **Respect L1/L2 Archive Notices & L3 Handoff Signals**: L1/L2 hooks archive stale blocks to FTS5 and update `CHECKPOINT.md` without rewriting already-sent messages; keep responses lean and use `context_pilot_search_archive` / `context_pilot_restore_ref` when recalling archived details.
