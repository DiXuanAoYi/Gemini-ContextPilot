import { claimAutoHandoff, getSessionState, recordCompactionHistory, recordEvent } from './archive.mjs';

// Pure eligibility check (no side effects) so read-only state polling can advertise it.
export function isAutoHandoffEligible({ cfg, totalTokens, percent, sessionState, running, stepCount, compactedPending = false }) {
  return Boolean(
    cfg.autoSilent &&
    cfg.l3Enabled &&
    cfg.l3Mode === 'handoff' &&
    totalTokens > 0 &&
    percent >= cfg.l3Pct &&
    !compactedPending &&
    !sessionState.handoff_done &&
    !running &&
    stepCount >= 6
  );
}

// Side-effecting single-shot handoff. `perform` creates the conversation and returns { newConversationId }.
export async function runAutoHandoff({ cid, eligibility, totalTokens, percent, perform, inFlight = new Set() }) {
  if (!isAutoHandoffEligible(eligibility) || inFlight.has(cid)) return { triggered: false };
  if (!claimAutoHandoff(cid, { cooldownMs: 0 })) return { triggered: false };

  inFlight.add(cid);
  try {
    const out = await perform();
    recordCompactionHistory({
      conversationId: cid,
      tier: 'L3 Auto-Handoff',
      beforeTokens: totalTokens,
      afterTokens: Math.round(totalTokens * 0.05),
      savedTokens: Math.round(totalTokens * 0.95),
      detail: `触及 ${Math.round(percent)}% 水位，已全自动创建 0-Token 无损交接新会话`,
      newConversationId: out.newConversationId || '',
    });
    return { triggered: true, newConversationId: out.newConversationId || '' };
  } catch (err) {
    // Keep handoff_done=1 so a failed/ambiguous RPC never loops creating chats
    recordEvent(cid, 'L3', `自动交接调用异常（已锁定防重复触发）: ${err?.message || 'RPC error'}`);
    return { triggered: false, error: err?.message || 'RPC error' };
  } finally {
    inFlight.delete(cid);
  }
}

export { getSessionState };
