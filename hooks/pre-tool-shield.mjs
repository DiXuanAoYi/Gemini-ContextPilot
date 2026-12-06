#!/usr/bin/env node
import { join } from 'node:path';
import { loadConfig } from '../core/config.mjs';
import { shouldShieldCommand } from '../core/filter.mjs';
import { PLUGIN_ROOT } from '../core/paths.mjs';
import { planReadShield, planDuplicateReadShield, markReadShieldTriggered } from '../core/read-shield.mjs';
import { addSavedTokens, recordEvent, closeDb } from '../core/archive.mjs';

async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString('utf-8').trim();
}

async function main() {
  try {
    const raw = await readStdin();
    if (!raw) {
      process.stdout.write('{"decision":"allow"}\n');
      return;
    }
    const payload = JSON.parse(raw);
    const cid = String(payload.conversationId || 'global');
    const cfg = loadConfig(cid);
    // Pure-observation A/B baseline mode: 100% pass-through (equivalent to plugin disabled)
    if (cfg.benchmarkRole === 'baseline') {
      process.stdout.write('{"decision":"allow"}\n');
      return;
    }
    const toolName = String(payload.toolCall?.name || '').toLowerCase();
    const args = payload.toolCall?.args || {};

    // L0 Verbose Command Output Shield via PreToolUse `overwrite`
    if (cfg.l0Enabled && toolName === 'run_command') {
      const cmdLine = String(args.CommandLine || '');
      const isDaemon = Boolean(args.IsDaemon);
      if (!isDaemon && shouldShieldCommand(cmdLine)) {
        const wrapperPath = join(PLUGIN_ROOT, 'hooks', 'l0-exec-wrapper.mjs');
        const b64 = Buffer.from(cmdLine, 'utf-8').toString('base64');
        const safeCid = cid.replace(/[^a-zA-Z0-9_-]/g, '') || 'global';
        const quoteArg = (p) => (
          process.platform === 'win32'
            ? `'${p.replace(/'/g, "''")}'`
            : `'${p.replace(/'/g, "'\\''")}'`
        );
        const nodeBin = process.execPath ? (process.platform === 'win32' ? `& ${quoteArg(process.execPath)}` : quoteArg(process.execPath)) : 'node';
        const wrapped = `${nodeBin} ${quoteArg(wrapperPath)} --b64 ${b64} --cid ${safeCid}`;
        process.stdout.write(JSON.stringify({
          decision: 'allow',
          overwrite: { CommandLine: wrapped },
        }) + '\n');
        return;
      }
    }

    // Duplicate Full-Read Pre-Shield: clamp unchanged duplicate full reads BEFORE they enter context
    if (cfg.l0DedupReads && (toolName === 'read_file' || toolName === 'view_file')) {
      const dupPlan = planDuplicateReadShield(cid, args);
      if (dupPlan) {
        try {
          addSavedTokens(cid, dupPlan.savedTokens);
          markReadShieldTriggered(cid, 'dedup');
          const targetPath = String(args.Path || args.AbsolutePath || '');
          recordEvent(cid, 'DEDUP', `重复全量读事前拦截：${targetPath.split(/[\\/]/).pop()} 未变更（第 ${dupPlan.readCount} 次），仅放行 1-${dupPlan.shownEnd} 行（省约 ${(dupPlan.savedTokens / 1000).toFixed(1)}K）`);
        } catch {}
        process.stdout.write(JSON.stringify({
          decision: 'allow',
          reason: dupPlan.reason,
          overwrite: dupPlan.overwrite,
        }) + '\n');
        return;
      }
    }

    // Read Shield: truncate oversized read_file / view_file calls BEFORE they enter the context (explicit small ranges untouched)
    if (cfg.readShield && (toolName === 'read_file' || toolName === 'view_file')) {
      const plan = planReadShield(args, { maxLines: cfg.readShieldMaxLines });
      if (plan) {
        try {
          addSavedTokens(cid, plan.savedTokens);
          markReadShieldTriggered(cid);
          const targetPath = String(args.Path || args.AbsolutePath || '');
          recordEvent(cid, 'READ', `读文件护盾：${targetPath.split(/[\\/]/).pop()} 共 ${plan.totalLines} 行，仅放行 ${plan.shownStart}-${plan.shownEnd} 行（源头少进约 ${(plan.savedTokens / 1000).toFixed(1)}K）`);
        } catch {}
        process.stdout.write(JSON.stringify({
          decision: 'allow',
          reason: plan.reason,
          overwrite: plan.overwrite,
        }) + '\n');
        return;
      }
    }

    process.stdout.write('{"decision":"allow"}\n');
  } catch {
    process.stdout.write('{"decision":"allow"}\n');
  } finally {
    closeDb();
  }
}

main();
