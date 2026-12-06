#!/usr/bin/env node
import { applyUpdate, checkForUpdates } from '../core/updater.mjs';

const args = process.argv.slice(2);
const checkOnly = args.includes('--check');

async function main() {
  if (checkOnly) {
    const info = await checkForUpdates({ force: true, enabled: true });
    console.log(JSON.stringify(info, null, 2));
    process.exit(info.ok ? 0 : 1);
  }

  console.log('[ContextPilot] Checking latest GitHub Release...');
  const res = await applyUpdate();
  if (!res.ok) {
    console.error(`[ContextPilot] Update failed: ${res.error}`);
    if (res.releaseUrl) console.error(`[ContextPilot] Releases: ${res.releaseUrl}`);
    process.exit(1);
  }
  if (res.alreadyLatest) {
    console.log(`[ContextPilot] Already up to date (v${res.currentVersion}).`);
    return;
  }
  console.log(`[ContextPilot] Updated to v${res.updatedTo} at ${res.targetDir}`);
  console.log(`[ContextPilot] ${res.restartHint}`);
}

main();
