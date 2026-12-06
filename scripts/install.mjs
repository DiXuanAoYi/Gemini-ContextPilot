#!/usr/bin/env node
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { syncPluginFiles } from '../core/updater.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const SRC_ROOT = resolve(__dirname, '..');

function assertNodeVersion() {
  const [major, minor] = process.versions.node.split('.').map(Number);
  if (major < 22 || (major === 22 && minor < 5)) {
    console.error(`[ContextPilot] Node.js >= 22.5.0 is required (for built-in node:sqlite). Current: v${process.versions.node}`);
    process.exit(1);
  }
}

function parseTargetArg(argv) {
  for (let i = 2; i < argv.length; i++) {
    if (argv[i] === '--target' && argv[i + 1]) return resolve(argv[i + 1]);
  }
  return process.env.CONTEXT_PILOT_TARGET_DIR
    ? resolve(process.env.CONTEXT_PILOT_TARGET_DIR)
    : join(homedir(), '.gemini', 'config', 'plugins', 'context-pilot');
}

function install() {
  assertNodeVersion();
  const targetRoot = parseTargetArg(process.argv);
  syncPluginFiles(SRC_ROOT, targetRoot);
  console.log(`[ContextPilot] Installed plugin to: ${targetRoot}`);
  console.log('[ContextPilot] Enable "ContextPilot" in Antigravity Plugins Manager to activate.');
}

install();
