#!/usr/bin/env node
import { existsSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const TARGET_ROOT = join(homedir(), '.gemini', 'config', 'plugins', 'context-pilot');

if (existsSync(TARGET_ROOT)) {
  rmSync(TARGET_ROOT, { recursive: true, force: true });
  console.log(`[ContextPilot] Uninstalled plugin from: ${TARGET_ROOT}`);
} else {
  console.log(`[ContextPilot] Plugin not found at: ${TARGET_ROOT}`);
}
