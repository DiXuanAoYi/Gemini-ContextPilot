#!/usr/bin/env node
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { loadConfig, PHASE_PRESETS, formatTokenCap, inheritSessionConfig } from '../core/config.mjs';
import {
  getSessionState,
  updateSessionState,
  claimAutoHandoff,
  inheritSessionMemory,
  saveArchive,
  setBlockOverride,
  recordEvent,
  recordCompactionHistory,
  closeDb,
} from '../core/archive.mjs';
import { readTranscriptUsage, analyzeTranscript, queryConversationMeta } from '../core/telemetry.mjs';
import { consumeReadShieldNotice } from '../core/read-shield.mjs';
import {
  detectTaskPhase,
  buildDryRunPlan,
  writeCheckpointMarkdown,
  buildHandoffBrief,
  buildGuidedCompactCommand,
  resolveHandoffTargetModel,
  extractConversationId,
} from '../core/policy-engine.mjs';

async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString('utf-8').trim();
}

async function createCleanHandoffConversation(prompt, { title, projectId, model = 'pro' }) {
  const addr = (process.env.ANTIGRAVITY_LS_ADDRESS || '').trim();
  const csrf = (process.env.ANTIGRAVITY_CSRF_TOKEN || '').trim();
  if (!addr || !csrf) return { ok: false, error: 'Missing LS address or CSRF token' };

  let host = '';
  let port = 80;
  let isHttps = false;
  try {
    const parsed = new URL(addr.includes('://') ? addr : `http://${addr}`);
    isHttps = parsed.protocol === 'https:';
    host = parsed.hostname;
    port = Number(parsed.port || (isHttps ? 443 : 80));
  } catch {
    return { ok: false, error: 'Invalid LS address' };
  }
  if (!host || !port) return { ok: false, error: 'Invalid LS address' };

  const body = {
    title: title ? `${title} · 续接` : 'ContextPilot Clean Handoff',
    model: model || 'pro',
    tags: ['context-pilot-handoff'],
    prompt: [{ text: prompt }],
  };
  if (projectId) body.projectId = projectId;
  const payloadStr = JSON.stringify(body);
  const reqFn = isHttps ? httpsRequest : httpRequest;

  return new Promise((resolve) => {
    const req = reqFn(
      {
        hostname: host,
        port,
        path: '/product.v1.ConversationService/CreateConversation',
        method: 'POST',
        timeout: 6000,
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(payloadStr),
          'Connect-Protocol-Version': '1',
          'x-antigravity-csrf-token': csrf,
        },
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          if (res.statusCode < 200 || res.statusCode >= 300) {
            resolve({ ok: false, error: `HTTP ${res.statusCode}` });
            return;
          }
          try {
            const json = JSON.parse(Buffer.concat(chunks).toString('utf-8'));
            const newCid = extractConversationId(json);
            resolve(newCid ? { ok: true, newConversationId: newCid } : { ok: false, error: 'Empty conversation id' });
          } catch {
            resolve({ ok: false, error: 'Invalid JSON response' });
          }
        });
      }
    );
    req.on('timeout', () => { req.destroy(); resolve({ ok: false, error: 'Timeout' }); });
    req.on('error', (err) => resolve({ ok: false, error: err?.message || 'Request failed' }));
    req.write(payloadStr);
    req.end();
  });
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

    // -------- L3: Full-Auto Silent Clean Handoff (>= l3Pct, atomic single-shot!) --------
    if (cfg.l3Enabled && usedPct >= cfg.l3Pct && !usage.compactedPending && !state.handoff_done && (usage.stepIndex || 0) >= 6) {
      const hasLsRpc = Boolean((process.env.ANTIGRAVITY_LS_ADDRESS || '').trim() && (process.env.ANTIGRAVITY_CSRF_TOKEN || '').trim());

      if (cfg.l3Mode === 'handoff' && hasLsRpc) {
        const retryBlocked = state.l3_rpc_backoff_until && Date.now() < state.l3_rpc_backoff_until;
        if (!retryBlocked && claimAutoHandoff(cid)) {
          const brief = buildHandoffBrief(cid, title, analysis, activePhase, cfg.lang, maxTokens);
          const projectId = process.env.ANTIGRAVITY_PROJECT_ID || meta?.project_id || '';
          const handoffModel = resolveHandoffTargetModel('same', 'auto', usage.model);
          const created = await createCleanHandoffConversation(brief, { title, projectId, model: handoffModel });

          if (created.ok && created.newConversationId) {
            inheritSessionConfig(cid, created.newConversationId);
            const migratedMem = inheritSessionMemory(cid, created.newConversationId);
            updateSessionState(cid, {
              handoff_done: 1,
              handoff_new_cid: created.newConversationId,
              handoff_at: Date.now(),
              l3_rpc_backoff_until: 0,
            });
            const afterTok = Math.round(totalTokens * 0.05);
            recordCompactionHistory({
              conversationId: cid,
              tier: 'L3 Auto-Handoff',
              beforeTokens: totalTokens,
              afterTokens: afterTok,
              savedTokens: Math.max(0, totalTokens - afterTok),
              detail: `触及 ${Math.round(usedPct)}% 水位，已全自动静默创建 0-Token 无损交接新会话${migratedMem > 0 ? `（继承 ${migratedMem} 条锁定记忆）` : ''}`,
              newConversationId: created.newConversationId,
            });
            recordEvent(cid, 'L3', `全自动触发 L3 无损交接 (${Math.round(usedPct)}% / ${(totalTokens / 1000).toFixed(1)}K) → 新会话 ${created.newConversationId.slice(0, 8)}`);

            const cliffNote = maxTokens <= 200000 ? '已避开 200K 费率翻倍区' : `已达 ${capLabel} 上限红线`;
            injectSteps.push({
              systemMessage: {
                systemMessage: `[ContextPilot L3 Auto-Handoff] Context reached ${Math.round(usedPct)}% (${totalTokens} tokens). A clean continuation session (${created.newConversationId}) has already been created with the structured checkpoint. Keep your current response brief and remind the user they can seamlessly continue in the fresh session.`,
                metadata: {
                  user_markdown: `> ⚡ **ContextPilot L3 全自动无损交接已触发**（当前水位 **${Math.round(usedPct)}% · ${(totalTokens / 1000).toFixed(1)}K**，${cliffNote}）\n> 已提取核心决策、修改文件与 FTS5 归档句柄并创建 0-Token 纯净新会话：[立即切换到新会话继续](conversation://${created.newConversationId})`,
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
          writeCheckpointMarkdown(cid, title, analysis, activePhase);
          updateSessionState(cid, { l3_warned_at: Date.now() });
          recordEvent(cid, 'L3', `水位达 ${Math.round(usedPct)}%，已落盘 CHECKPOINT.md（待侧边栏空闲时自动无损交接）`);
          injectSteps.push({
            systemMessage: {
              systemMessage: `[ContextPilot L3] Context reached ${Math.round(usedPct)}% (${totalTokens} tokens). Structured checkpoint saved; keep output concise to avoid hitting the ${capLabel} ceiling.`,
            },
          });
          emitOut();
          return;
        }
      } else if (!l3WarnedAt) {
        writeCheckpointMarkdown(cid, title, analysis, activePhase);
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
