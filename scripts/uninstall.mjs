#!/usr/bin/env node
import { existsSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { getDataDir } from '../core/paths.mjs';

function parseArgs(argv) {
  let targetRoot = process.env.CONTEXT_PILOT_TARGET_DIR
    ? resolve(process.env.CONTEXT_PILOT_TARGET_DIR)
    : join(homedir(), '.gemini', 'config', 'plugins', 'context-pilot');
  let purge = false;
  for (let i = 2; i < argv.length; i++) {
    if (argv[i] === '--target' && argv[i + 1]) targetRoot = resolve(argv[++i]);
    if (argv[i] === '--purge') purge = true;
  }
  return { targetRoot, purge };
}

const { targetRoot, purge } = parseArgs(process.argv);
const dataDir = getDataDir();

if (existsSync(targetRoot)) {
  rmSync(targetRoot, { recursive: true, force: true });
  console.log(`[ContextPilot] Uninstalled plugin from: ${targetRoot}`);
} else {
  console.log(`[ContextPilot] Plugin not found at: ${targetRoot}`);
}

if (purge) {
  if (existsSync(dataDir)) {
    rmSync(dataDir, { recursive: true, force: true });
    console.log(`[ContextPilot] Purged plugin data directory: ${dataDir}`);
  } else {
    console.log(`[ContextPilot] Plugin data directory not found: ${dataDir}`);
  }
} else if (existsSync(dataDir)) {
  console.log(`[ContextPilot] Preserved user config & FTS5 archives at: ${dataDir}`);
  console.log('[ContextPilot] Run "npm run uninstall-plugin -- --purge" to remove stored data too.');
}
