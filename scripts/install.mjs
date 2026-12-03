#!/usr/bin/env node
import { cpSync, existsSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const SRC_ROOT = resolve(__dirname, '..');
const TARGET_ROOT = join(homedir(), '.gemini', 'config', 'plugins', 'context-pilot');

const COPY_ENTRIES = [
  'plugin.json',
  'package.json',
  'README.md',
  'LICENSE',
  'CHANGELOG.md',
  'mcp_config.json',
  'hooks.json',
  'assets',
  'rules',
  'skills',
  'core',
  'hooks',
  'server',
  'sidecars',
];

function install() {
  mkdirSync(TARGET_ROOT, { recursive: true });
  for (const entry of COPY_ENTRIES) {
    const src = join(SRC_ROOT, entry);
    const dst = join(TARGET_ROOT, entry);
    if (!existsSync(src)) continue;
    cpSync(src, dst, { recursive: true, force: true });
  }
  console.log(`[ContextPilot] Installed plugin to: ${TARGET_ROOT}`);
}

install();
