#!/usr/bin/env node
import { loadConfig, PHASE_PRESETS, formatTokenCap, inheritSessionConfig } from '../core/config.mjs';
import {
  getSessionState,
  updateSessionState,
  claimAutoHandoff,
  inheritSessionMemory,
  inheritRelayState,
  saveArchive,
  setBlockOverride,
  recordEvent,
  recordCompactionHistory,
  closeDb,
} from '../core/archive.mjs';
import { createCleanHandoffConversation, hasLsRpcEnv } from '../core/handoff-rpc.mjs';
import { readTranscriptUsage, analyzeTranscript, queryConversationMeta } from '../core/telemetry.mjs';
import { consumeReadShieldNotice } from '../core/read-shield.mjs';
import {
  detectTaskPhase,
  buildDryRunPlan,
  writeCheckpointMarkdown,
  buildHandoffBrief,
  buildGuidedCompactCommand,
  resolveHandoffTargetModel,
} from '../core/policy-engine.mjs';

async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString('utf-8').trim();
}

async function main() {
  try {
    const raw = await readStdin();
    if (!raw) {
      process.stdout.write('{}\n');
      return;
    }
    const payload = JSON.parse(raw);
    const cid = String(payload.conversationId || process.env.ANTIGRAVITY_CONVERSATION_ID || '');
    const transcriptPath = String(payload.transcriptPath || '');
    if (!cid) {
      process.stdout.write('{}\n');
      return;
    }

    const cfg = loadConfig(cid);

    // Pure-observation A/B baseline mode: zero prompt injection, zero L1/L2/L3 intervention
    if (cfg.benchmarkRole === 'baseline') {
      process.stdout.write('{}\n');
      return;
    }

    const injectSteps = [];

    // One-time explanation after ReadShield / DedupShield first truncated a read in this session.
    // Do NOT return early — still run L1/L2/L3 protection in the same turn.
    if (cfg.readShield && consumeReadShieldNotice(cid, 'read')) {
      injectSteps.push({
        systemMessage: {
          systemMessage: `[ContextPilot ReadShield] read_file/view_file calls without a range, or with a range over ${cfg.readShieldMaxLines} lines, are automatically limited to ${cfg.readShieldMaxLines} lines to protect the context window (the "Showing lines a-b of N" header gives the true total). Read large files in ranges of <=${cfg.readShieldMaxLines} lines, or grep first.`,
        },
      });
    }
    if (cfg.l0DedupReads && consumeReadShieldNotice(cid, 'dedup')) {
      injectSteps.push({
        systemMessage: {
          systemMessage: `[ContextPilot DedupShield] Unchanged files already read in this session are limited to 30 lines on duplicate full reads. Pass an explicit StartLine/EndLine (<250 lines) to inspect specific sections.`,
        },
      });
    }

    const emitOut = () => {
      process.stdout.write(injectSteps.length ? JSON.stringify({ injectSteps }) + '\n' : '{}\n');
    };

    if (!cfg.autoSilent) {
      emitOut();
      return;
    }

    const { usage } = readTranscriptUsage(cid, transcriptPath);
    if (!usage || !usage.totalTokens) {
      emitOut();
      return;
    }

    const totalTokens = usage.totalTokens;
    const maxTokens = cfg.maxTokens || 200000;
    const usedPct = (totalTokens / maxTokens) * 100;
    const state = getSessionState(cid);
    const stepPct = cfg.cacheAlign ? (cfg.hysteresisStepPct || 12) : 2;
    const hysteresisTokens = Math.round((maxTokens * stepPct) / 100);

    // Reset L1/L2/L3 high-watermarks if context shrank significantly (e.g. after /compact)
    let lastL1Tokens = state.last_l1_tokens || 0;
    let lastL2Tokens = state.last_l2_tokens || 0;
    let l3WarnedAt = state.l3_warned_at || 0;
    const stateResetPatch = {};
    if (lastL1Tokens > 0 && totalTokens + hysteresisTokens < lastL1Tokens) {
      lastL1Tokens = 0;
      stateResetPatch.last_l1_tokens = 0;
    }
    if (lastL2Tokens > 0 && totalTokens + hysteresisTokens < lastL2Tokens) {
      lastL2Tokens = 0;
      stateResetPatch.last_l2_tokens = 0;
    }
    if (l3WarnedAt > 0 && usedPct < Math.max(40, cfg.l3Pct - stepPct)) {
      l3WarnedAt = 0;
      stateResetPatch.l3_warned_at = 0;
    }
    if ((state.l3_wrap_up_at || 0) > 0 && usedPct < Math.max(40, cfg.l3Pct - stepPct)) {
      stateResetPatch.l3_wrap_up_at = 0;
    }
    if (Object.keys(stateResetPatch).length > 0) {
      updateSessionState(cid, stateResetPatch);
    }

    // Below L1 threshold: do zero heavy work (< 10ms)
    if (usedPct < cfg.l1Pct) {
      emitOut();
      return;
    }

    const analysis = analyzeTranscript(cid, { explicitTranscriptPath: transcriptPath, totalTokensHint: totalTokens });
    const activePhase = cfg.autoDetectPhase ? detectTaskPhase(analysis) : cfg.phase;
    if (activePhase !== state.detected_phase) {
      updateSessionState(cid, { detected_phase: activePhase });
    }

    const meta = queryConversationMeta(cid);
    const title = (meta?.title || '').trim() || `Session #${cid.slice(0, 8)}`;
    const capLabel = formatTokenCap(maxTokens);

    // -------- L3: Two-Stage Safe-Boundary Handoff (Soft Wrap-up -> Stop Hook / Hard Circuit-Breaker) --------
    if (cfg.l3Enabled && usedPct >= cfg.l3Pct && !usage.compactedPending && !state.handoff_done && (usage.stepIndex || 0) >= 6) {
      const hasLsRpc = hasLsRpcEnv();
      const hardPct = Math.min(98, cfg.l3Pct + (cfg.hardBufferPct || 8));
      const hookCwd = String(payload.cwd || '').trim();

      // Stage 1 (Soft Ceiling): gracefully ask model to finish ONLY the current atomic edit, save remaining TODOs,
      // and end its turn so Stop Hook (or Sidecar when idle) performs a conflict-free atomic handoff.
      if (cfg.l3Mode === 'handoff' && cfg.safeBoundaryHandoff && usedPct < hardPct) {
        if (!state.l3_wrap_up_at) {
          writeCheckpointMarkdown(cid, title, analysis, activePhase, { cwd: hookCwd });
          updateSessionState(cid, { l3_wrap_up_at: Date.now() });
          recordEvent(
            cid,
            'L3',
            `软上限 ${Math.round(usedPct)}% 触发安全收尾（硬熔断 ${hardPct}%）：已通知模型完成当前原子步骤并在 Stop 安全边界自动交接`
          );
          const relayHint = cfg.autoRelay
            ? ' Auto-Relay is ON: the fresh 0-token session will automatically continue from your saved remaining TODOs.'
            : '';
          injectSteps.push({
            systemMessage: {
              systemMessage: `[ContextPilot L3 Safe Wrap-up] Context reached ${Math.round(usedPct)}% (${totalTokens} tokens; soft ceiling ${cfg.l3Pct}%, hard breaker ${hardPct}%). Do NOT start new large steps. Finish ONLY your current atomic edit/check, call context_pilot_save_task_state with your completed items, ordered remaining TODOs, and verification status, then end your turn immediately so ContextPilot can hand off cleanly at the Stop boundary without dual-write conflicts.${relayHint}`,
              metadata: {
                user_markdown: `> 🛡️ **ContextPilot 安全边界收尾已启动**（当前水位 **${Math.round(usedPct)}% · ${(totalTokens / 1000).toFixed(1)}K**，硬熔断 **${hardPct}%**）\n> 已通知当前模型完成正在进行的原子步骤并落盘剩余待办，本轮停稳后将在 \`Stop\` 安全边界自动无损交接${cfg.autoRelay ? '并自动接力续跑' : ''}（避免新旧会话双写冲突）。`,
              },
            },
          });
        }
        emitOut();
        return;
      }

      // Stage 2 (Hard Ceiling Circuit-Breaker or Safe-Boundary disabled): immediately spin up fresh handoff chat
      if (cfg.l3Mode === 'handoff' && hasLsRpc) {
        const retryBlocked = state.l3_rpc_backoff_until && Date.now() < state.l3_rpc_backoff_until;
        if (!retryBlocked && claimAutoHandoff(cid)) {
          const brief = buildHandoffBrief(cid, title, analysis, activePhase, cfg.lang, maxTokens, {
            autoRelay: cfg.autoRelay,
            relayDepth: state.relay_depth || 0,
            maxRelayDepth: cfg.maxRelayDepth || 5,
            cwd: hookCwd,
          });
          const projectId = process.env.ANTIGRAVITY_PROJECT_ID || meta?.project_id || '';
          const handoffModel = resolveHandoffTargetModel('same', 'auto', usage.model);
          const created = await createCleanHandoffConversation(brief, { title, projectId, model: handoffModel });

          if (created.ok && created.newConversationId) {
            inheritSessionConfig(cid, created.newConversationId);
            const migratedMem = inheritSessionMemory(cid, created.newConversationId);
            const relayMeta = inheritRelayState(cid, created.newConversationId);
            updateSessionState(cid, {
              handoff_done: 1,
              handoff_new_cid: created.newConversationId,
              handoff_at: Date.now(),
              l3_wrap_up_at: 0,
              l3_rpc_backoff_until: 0,
            });
            const afterTok = Math.round(totalTokens * 0.05);
            const isHardBreaker = Boolean(cfg.safeBoundaryHandoff && usedPct >= hardPct);
            const relayNote = cfg.autoRelay ? ` · 自动接力第 ${relayMeta.relayDepth} 棒` : '';
            recordCompactionHistory({
              conversationId: cid,
              tier: isHardBreaker ? 'L3 Hard-Breaker' : 'L3 Auto-Handoff',
              beforeTokens: totalTokens,
              afterTokens: afterTok,
              savedTokens: Math.max(0, totalTokens - afterTok),
              detail: `${isHardBreaker ? '触发硬上限熔断' : '触及'} ${Math.round(usedPct)}% 水位，已全自动静默创建 0-Token 无损交接新会话${migratedMem > 0 ? `（继承 ${migratedMem} 条锁定记忆）` : ''}${relayNote}`,
              newConversationId: created.newConversationId,
            });
            recordEvent(cid, 'L3', `${isHardBreaker ? '硬上限熔断' : '全自动'}触发 L3 无损交接 (${Math.round(usedPct)}% / ${(totalTokens / 1000).toFixed(1)}K) → 新会话 ${created.newConversationId.slice(0, 8)}${relayNote}`);

            const cliffNote = maxTokens <= 200000 ? '已避开 200K 费率翻倍区' : `已达 ${capLabel} 上限红线`;
            injectSteps.push({
              systemMessage: {
                systemMessage: `[ContextPilot L3 ${isHardBreaker ? 'Hard-Breaker Handoff' : 'Auto-Handoff'}] Context reached ${Math.round(usedPct)}% (${totalTokens} tokens). A clean continuation session (${created.newConversationId}) has already been created with the structured checkpoint. STOP making any further file edits or tool calls immediately, reply in 1-2 brief sentences, and direct the user to the fresh session.`,
                metadata: {
                  user_markdown: `> ⚡ **ContextPilot L3 ${isHardBreaker ? '硬上限熔断交接' : '全自动无损交接'}已触发**（当前水位 **${Math.round(usedPct)}% · ${(totalTokens / 1000).toFixed(1)}K**，${cliffNote}）\n> 已提取任务进度、Git 变更、锁定记忆与 FTS5 归档句柄并创建 0-Token 纯净新会话：[立即切换到新会话继续](conversation://${created.newConversationId})`,
                },
              },
            });

            emitOut();
            return;
          }

          const backoffUntil = Date.now() + 5 * 60 * 1000;
          if (created.error && created.error !== 'Timeout' && created.error !== 'Invalid JSON response' && created.error !== 'Empty conversation id') {
            updateSessionState(cid, { handoff_done: 0, l3_rpc_backoff_until: backoffUntil });
          } else {
            updateSessionState(cid, { l3_rpc_backoff_until: backoffUntil });
          }
          recordEvent(cid, 'L3', `L3 RPC 异常 (${created.error})，已落盘 CHECKPOINT.md，建议执行 /compact`);
          if (!l3WarnedAt) {
            updateSessionState(cid, { l3_warned_at: Date.now() });
            const guided = buildGuidedCompactCommand(cid, analysis, cfg, activePhase);
            injectSteps.push({
              systemMessage: {
                systemMessage: `[ContextPilot L3] Context is at ${Math.round(usedPct)}% (${totalTokens} tokens). Structured checkpoint saved. Keep output concise and do not re-read old files; use context_pilot_search_archive if past details are needed.`,
                metadata: {
                  user_markdown: `> ⚠️ **ContextPilot L3 高水位预警（${Math.round(usedPct)}% · ${(totalTokens / 1000).toFixed(1)}K）**\n> 建议立即输入 \`/compact\`（选择命令后回车）压缩上下文，或在右侧 **ContextPilot 侧边栏** 点击「⚡ 无损交接」。\n> 聚焦参考：${guided.replace(/^\/compact\s+/, '')}`,
                },
              },
            });
          }
          emitOut();
          return;
        }
      } else if (cfg.l3Mode === 'handoff' && !hasLsRpc) {
        if (!l3WarnedAt) {
          writeCheckpointMarkdown(cid, title, analysis, activePhase, { cwd: hookCwd });
          updateSessionState(cid, { l3_warned_at: Date.now(), l3_wrap_up_at: Date.now() });
          recordEvent(cid, 'L3', `水位达 ${Math.round(usedPct)}%，已落盘 CHECKPOINT.md（待本轮停稳后由侧边栏自动无损交接）`);
          injectSteps.push({
            systemMessage: {
              systemMessage: `[ContextPilot L3] Context reached ${Math.round(usedPct)}% (${totalTokens} tokens). Structured checkpoint saved; finish only your current atomic step, save remaining TODOs via context_pilot_save_task_state, and end your turn so handoff can execute cleanly.`,
            },
          });
          emitOut();
          return;
        }
      } else if (!l3WarnedAt) {
        writeCheckpointMarkdown(cid, title, analysis, activePhase, { cwd: hookCwd });
        updateSessionState(cid, { l3_warned_at: Date.now() });
        const guided = buildGuidedCompactCommand(cid, analysis, cfg, activePhase);
        recordEvent(cid, 'L3', `水位达 ${Math.round(usedPct)}%，已落盘 CHECKPOINT.md，建议执行 /compact`);
        injectSteps.push({
          systemMessage: {
            systemMessage: `[ContextPilot L3] Context is at ${Math.round(usedPct)}% (${totalTokens} tokens). Structured checkpoint saved. Keep output concise and do not re-read old files; use context_pilot_search_archive if past details are needed.`,
            metadata: {
              user_markdown: `> ⚠️ **ContextPilot L3 高水位预警（${Math.round(usedPct)}% · ${(totalTokens / 1000).toFixed(1)}K）**\n> 建议立即输入 \`/compact\`（选择命令后回车）压缩上下文，或在右侧 **ContextPilot 侧边栏** 点击「⚡ 无损交接」。\n> 聚焦参考：${guided.replace(/^\/compact\s+/, '')}`,
            },
          },
        });
        emitOut();
        return;
      }
    }

    // -------- L2: Full-Auto Silent Dynamic Rolling Fold (>= l2Pct, default 72%) --------
    if (cfg.l2Enabled && usedPct >= cfg.l2Pct && (totalTokens - lastL2Tokens >= hysteresisTokens)) {
      const plan = buildDryRunPlan(analysis.blocks, cfg, usedPct, activePhase);
      const targets = plan.items.filter((x) => x.action === 'MASK' || x.action === 'FOLD').slice(0, 12);
      if (targets.length > 0) {
        const refs = [];
        let savedEst = 0;

        for (const item of targets) {
          const res = saveArchive({
            conversationId: cid,
            tier: 'L2',
            category: item.category,
            title: item.title,
            summary: item.block.snippet,
            rawContent: item.block.rawContent || item.block.snippet,
            keptText: `[Folded] ${item.title}`,
          });
          setBlockOverride(cid, item.id, { masked: true, ref: res.ref });
          refs.push(`${res.ref}(${item.title.slice(0, 28)})`);
          savedEst += item.saved;
        }

        const cp = writeCheckpointMarkdown(cid, title, analysis, activePhase);
        updateSessionState(cid, { last_l2_tokens: totalTokens });
        recordCompactionHistory({
          conversationId: cid,
          tier: 'L2 Auto-Archive',
          beforeTokens: totalTokens,
          afterTokens: Math.max(0, totalTokens - savedEst),
          savedTokens: savedEst,
          detail: `静默归档 ${targets.length} 个低权块（阶段: ${PHASE_PRESETS[activePhase]?.nameZh || activePhase}），已更新 CHECKPOINT.md`,
        });
        recordEvent(cid, 'L2', `静默 L2 归档 ${targets.length} 个块（归档体积 ${(savedEst / 1000).toFixed(1)}K），CHECKPOINT.md 已更新 (${cp.path ? '0 注入开销' : ''})`);

        emitOut();
        return;
      }
    }

    // -------- L1: Full-Auto Silent Observation Archiving (>= l1Pct, default 50%) --------
    if (cfg.l1Enabled && usedPct >= cfg.l1Pct && (totalTokens - lastL1Tokens >= hysteresisTokens)) {
      const plan = buildDryRunPlan(analysis.blocks, cfg, usedPct, activePhase);
      const targets = plan.items.filter((x) => x.action === 'MASK').slice(0, 8);

      if (targets.length > 0) {
        let savedEst = 0;
        const refs = [];
        for (const item of targets) {
          const res = saveArchive({
            conversationId: cid,
            tier: 'L1',
            category: item.category,
            title: item.title,
            summary: item.block.snippet,
            rawContent: item.block.rawContent || item.block.snippet,
            keptText: `[Archived] ${item.title}`,
          });
          setBlockOverride(cid, item.id, { masked: true, ref: res.ref });
          refs.push(res.ref);
          savedEst += item.saved;
        }
        writeCheckpointMarkdown(cid, title, analysis, activePhase);
        updateSessionState(cid, { last_l1_tokens: totalTokens });
        recordCompactionHistory({
          conversationId: cid,
          tier: 'L1 Auto-Archive',
          beforeTokens: totalTokens,
          afterTokens: Math.max(0, totalTokens - savedEst),
          savedTokens: savedEst,
          detail: `静默归档 ${targets.length} 个历史工具输出，归档句柄: ${refs.join(', ')}`,
        });
        recordEvent(cid, 'L1', `静默 L1 归档 ${targets.length} 个陈旧工具块（水位 ${Math.round(usedPct)}%，0 注入开销）`);

        emitOut();
        return;
      }
    }

    emitOut();
  } catch {
    process.stdout.write('{}\n');
  } finally {
    closeDb();
  }
}

main();
