#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { platform } from 'node:os';
import { saveArchive, recordEvent, closeDb } from '../core/archive.mjs';
import { loadConfig } from '../core/config.mjs';
import { compressCommandOutput } from '../core/filter.mjs';

function parseArgs(argv) {
  let b64 = '';
  let cid = 'global';
  for (let i = 2; i < argv.length; i++) {
    if (argv[i] === '--b64' && argv[i + 1]) { b64 = argv[++i]; continue; }
    if (argv[i] === '--cid' && argv[i + 1]) { cid = argv[++i]; continue; }
  }
  return { b64, cid };
}

function fmtBytes(b) {
  if (b >= 1024 * 1024) return (b / (1024 * 1024)).toFixed(1) + 'MB';
  if (b >= 1024) return (b / 1024).toFixed(1) + 'KB';
  return `${b}B`;
}

async function main() {
  const { b64, cid } = parseArgs(process.argv);
  if (!b64) {
    process.stderr.write('[ContextPilot L0] Missing --b64 command payload\n');
    process.exit(1);
  }

  let originalCmd = '';
  try {
    originalCmd = Buffer.from(b64, 'base64').toString('utf-8');
  } catch (err) {
    process.stderr.write(`[ContextPilot L0] Invalid base64 command: ${err.message}\n`);
    process.exit(1);
  }

  const isWin = platform() === 'win32';
  const psScript = [
    "$ProgressPreference = 'SilentlyContinue'",
    '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
    '$OutputEncoding = [System.Text.Encoding]::UTF8',
    '$LASTEXITCODE = $null',
    originalCmd,
    'if ($null -ne $LASTEXITCODE) { exit $LASTEXITCODE }',
    'if (-not $?) { exit 1 }',
    '',
  ].join('\n');
  const child = isWin
    ? spawn('powershell.exe', [
        '-NoProfile',
        '-NonInteractive',
        '-EncodedCommand',
        Buffer.from(psScript, 'utf16le').toString('base64'),
      ], {
        cwd: process.cwd(),
        env: process.env,
        stdio: ['inherit', 'pipe', 'pipe'],
      })
    : spawn('/bin/sh', ['-c', originalCmd], {
        cwd: process.cwd(),
        env: process.env,
        stdio: ['inherit', 'pipe', 'pipe'],
      });

  const MAX_CAPTURE_BYTES = 10 * 1024 * 1024;
  const chunks = [];
  const errChunks = [];
  let stdoutBytes = 0;
  let stderrBytes = 0;
  let truncatedCapture = false;
  child.stdout.on('data', (d) => {
    if (stdoutBytes < MAX_CAPTURE_BYTES) {
      const remain = MAX_CAPTURE_BYTES - stdoutBytes;
      if (d.length <= remain) {
        chunks.push(d);
      } else {
        chunks.push(d.subarray(0, remain));
        truncatedCapture = true;
      }
      stdoutBytes += d.length;
    } else {
      truncatedCapture = true;
    }
  });
  child.stderr.on('data', (d) => {
    if (stderrBytes < MAX_CAPTURE_BYTES) {
      const remain = MAX_CAPTURE_BYTES - stderrBytes;
      if (d.length <= remain) {
        errChunks.push(d);
      } else {
        errChunks.push(d.subarray(0, remain));
        truncatedCapture = true;
      }
      stderrBytes += d.length;
    } else {
      truncatedCapture = true;
    }
  });

  const exitCode = await new Promise((resolve) => {
    child.on('error', (err) => {
      errChunks.push(Buffer.from(String(err.message || err) + '\n'));
      resolve(1);
    });
    child.on('close', (code, signal) => resolve(code ?? (signal ? 128 : 1)));
  });

  const truncateNote = '\n[ContextPilot L0] Output exceeded 10MB capture cap; remaining tail was drained and omitted.\n';
  const stdoutStr = Buffer.concat(chunks).toString('utf-8').replace(/\uFFFD+$/, '');
  const stderrStr = Buffer.concat(errChunks).toString('utf-8').replace(/\uFFFD+$/, '');
  let combined = stderrStr ? `${stdoutStr}${stdoutStr && !stdoutStr.endsWith('\n') ? '\n' : ''}${stderrStr}` : stdoutStr;
  if (truncatedCapture) {
    combined += truncateNote;
  }

  try {
    const effectiveCid = cid || process.env.ANTIGRAVITY_CONVERSATION_ID || 'global';
    const cfg = loadConfig(effectiveCid);
    const res = compressCommandOutput(originalCmd, combined, { minBytes: cfg.l0MinBytes });
    if (res.compressed) {
      const saved = saveArchive({
        conversationId: effectiveCid,
        tier: 'L0',
        category: 'tools',
        title: `cmd: ${originalCmd.slice(0, 72)}`,
        summary: res.output.slice(0, 360),
        rawContent: combined,
        keptText: res.output,
      });
      recordEvent(
        effectiveCid,
        'L0',
        `拦截命令输出 "${originalCmd.slice(0, 42)}": ${fmtBytes(res.origBytes)} → ${fmtBytes(res.keptBytes)} (-${saved.ratioPct}%) [${saved.ref}]`
      );
      const exitTag = exitCode !== 0 ? ` | exit=${exitCode}` : '';
      process.stdout.write(
        `${res.output}\n\n[ContextPilot L0] ${fmtBytes(res.origBytes)} -> ${fmtBytes(res.keptBytes)} (-${saved.ratioPct}%)${exitTag} | Full raw output archived at ${saved.ref} (recall via context_pilot_restore_ref or context_pilot_search_archive)\n`
      );
      closeDb();
      process.exit(exitCode);
      return;
    }
  } catch {
    // Graceful fallback: emit exact raw output untouched
  }

  if (stdoutStr) process.stdout.write(stdoutStr);
  if (stderrStr) process.stderr.write(stderrStr);
  if (truncatedCapture) process.stderr.write(truncateNote);
  closeDb();
  process.exit(exitCode);
}

main();
