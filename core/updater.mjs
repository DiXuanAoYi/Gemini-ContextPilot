// Zero-dependency GitHub Releases update checker & safe one-click updater
// - 24h cached read-only check against GitHub Releases API (with raw package.json fallback)
// - Strict GitHub origin allowlist + SHA-256 verification before extracting
// - Preserves plugin_data/context-pilot (user config, SQLite archives & pinned memory) untouched
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { atomicWriteJson } from './atomic-fs.mjs';
import { getDataDir, PLUGIN_ROOT } from './paths.mjs';

export const REPO_SLUG = 'DiXuanAoYi/Gemini-ContextPilot';
export const RELEASES_API_URL = `https://api.github.com/repos/${REPO_SLUG}/releases/latest`;
export const RAW_PKG_URL = `https://raw.githubusercontent.com/${REPO_SLUG}/main/package.json`;
export const RELEASES_PAGE_URL = `https://github.com/${REPO_SLUG}/releases`;
export const UPDATE_CHECK_TTL_MS = 24 * 60 * 60 * 1000;

export const PLUGIN_COPY_ENTRIES = [
  'plugin.json',
  'package.json',
  'README.md',
  'README.en.md',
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
  'scripts',
];

const ALLOWED_ASSET_ORIGINS = [
  `https://github.com/${REPO_SLUG}/releases/download/`,
  'https://objects.githubusercontent.com/',
  'https://release-assets.githubusercontent.com/',
];

export function isAllowedAssetUrl(url) {
  const s = String(url || '').trim();
  return ALLOWED_ASSET_ORIGINS.some((prefix) => s.startsWith(prefix));
}

export function parseSemver(v) {
  const clean = String(v || '').trim().replace(/^v/i, '').split('-')[0];
  const m = clean.match(/^(\d+)\.(\d+)\.(\d+)$/);
  if (!m) return null;
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

export function compareSemver(a, b) {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) return 0;
  for (let i = 0; i < 3; i++) {
    if (pa[i] > pb[i]) return 1;
    if (pa[i] < pb[i]) return -1;
  }
  return 0;
}

export function getInstalledVersion(rootDir = PLUGIN_ROOT) {
  try {
    const pkg = JSON.parse(readFileSync(join(rootDir, 'package.json'), 'utf-8'));
    return String(pkg?.version || '0.0.0').replace(/^v/i, '');
  } catch {
    return '0.0.0';
  }
}

function getCachePath() {
  return join(getDataDir(), 'update-check.json');
}

export function readUpdateCache() {
  const p = getCachePath();
  if (!existsSync(p)) return {};
  try {
    const parsed = JSON.parse(readFileSync(p, 'utf-8'));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

export function dismissUpdateVersion(version) {
  const v = String(version || '').trim().replace(/^v/i, '');
  const cur = readUpdateCache();
  atomicWriteJson(getCachePath(), { ...cur, dismissedVersion: v });
  return { ok: true, dismissedVersion: v };
}

export async function checkForUpdates({ force = false, enabled = true, fetchImpl = globalThis.fetch } = {}) {
  const currentVersion = getInstalledVersion();
  const cache = readUpdateCache();

  if (!enabled) {
    return {
      ok: true,
      enabled: false,
      currentVersion,
      latestVersion: currentVersion,
      hasUpdate: false,
      dismissed: false,
      releaseUrl: RELEASES_PAGE_URL,
      checkedAt: cache.checkedAt || 0,
    };
  }

  const now = Date.now();
  if (!force && cache.checkedAt && now - cache.checkedAt < UPDATE_CHECK_TTL_MS && cache.latestVersion) {
    const hasUpdate = compareSemver(cache.latestVersion, currentVersion) > 0;
    return {
      ok: true,
      enabled: true,
      cached: true,
      currentVersion,
      latestVersion: cache.latestVersion,
      hasUpdate,
      dismissed: Boolean(hasUpdate && cache.dismissedVersion === cache.latestVersion),
      releaseUrl: cache.releaseUrl || RELEASES_PAGE_URL,
      releaseNotes: cache.releaseNotes || '',
      assetUrl: cache.assetUrl || '',
      sha256Url: cache.sha256Url || '',
      checkedAt: cache.checkedAt,
    };
  }

  let latestVersion = '';
  let releaseUrl = RELEASES_PAGE_URL;
  let releaseNotes = '';
  let assetUrl = '';
  let sha256Url = '';

  const headers = {
    'User-Agent': `ContextPilot/${currentVersion}`,
    Accept: 'application/vnd.github+json',
  };

  try {
    const res = await fetchImpl(RELEASES_API_URL, {
      headers,
      signal: AbortSignal.timeout(6000),
    });
    if (res.ok) {
      const rel = await res.json();
      latestVersion = String(rel?.tag_name || '').replace(/^v/i, '').trim();
      releaseUrl = String(rel?.html_url || RELEASES_PAGE_URL);
      releaseNotes = String(rel?.body || '').slice(0, 600);
      const assets = Array.isArray(rel?.assets) ? rel.assets : [];
      const tarAsset = assets.find((a) => /^context-pilot-v.*\.tar\.gz$/i.test(String(a?.name || '')));
      const shaAsset = assets.find((a) => /^SHA256SUMS\.txt$/i.test(String(a?.name || '')));
      if (tarAsset?.browser_download_url && isAllowedAssetUrl(tarAsset.browser_download_url)) {
        assetUrl = String(tarAsset.browser_download_url);
      }
      if (shaAsset?.browser_download_url && isAllowedAssetUrl(shaAsset.browser_download_url)) {
        sha256Url = String(shaAsset.browser_download_url);
      }
    }
  } catch {
    // Fall through to raw package.json fallback
  }

  if (!latestVersion) {
    try {
      const res = await fetchImpl(RAW_PKG_URL, {
        headers: { 'User-Agent': `ContextPilot/${currentVersion}` },
        signal: AbortSignal.timeout(6000),
      });
      if (res.ok) {
        const pkg = await res.json();
        latestVersion = String(pkg?.version || '').replace(/^v/i, '').trim();
      }
    } catch {
      // Offline or unreachable
    }
  }

  if (!latestVersion) {
    return {
      ok: false,
      enabled: true,
      currentVersion,
      latestVersion: cache.latestVersion || currentVersion,
      hasUpdate: false,
      dismissed: false,
      releaseUrl: cache.releaseUrl || RELEASES_PAGE_URL,
      error: 'Unable to reach GitHub Releases',
      checkedAt: cache.checkedAt || 0,
    };
  }

  const nextCache = {
    checkedAt: now,
    latestVersion,
    releaseUrl,
    releaseNotes,
    assetUrl,
    sha256Url,
    dismissedVersion: cache.dismissedVersion || '',
  };
  try {
    atomicWriteJson(getCachePath(), nextCache);
  } catch {}

  const hasUpdate = compareSemver(latestVersion, currentVersion) > 0;
  return {
    ok: true,
    enabled: true,
    cached: false,
    currentVersion,
    latestVersion,
    hasUpdate,
    dismissed: Boolean(hasUpdate && nextCache.dismissedVersion === latestVersion),
    releaseUrl,
    releaseNotes,
    assetUrl,
    sha256Url,
    checkedAt: now,
  };
}

export function parseSha256Sums(text, targetFileName) {
  const lines = String(text || '').split(/\r?\n/);
  for (const line of lines) {
    const m = line.trim().match(/^([a-fA-F0-9]{64})\s+\*?(.+)$/);
    if (!m) continue;
    if (basename(m[2].trim()) === basename(targetFileName)) {
      return m[1].toLowerCase();
    }
  }
  return '';
}

export function syncPluginFiles(srcDir, targetDir) {
  mkdirSync(targetDir, { recursive: true });
  for (const entry of PLUGIN_COPY_ENTRIES) {
    const src = join(srcDir, entry);
    const dst = join(targetDir, entry);
    if (!existsSync(src)) continue;
    // Remove stale directory contents first so deleted/renamed files don't linger across upgrades
    if (existsSync(dst)) {
      try { rmSync(dst, { recursive: true, force: true }); } catch {}
    }
    cpSync(src, dst, { recursive: true, force: true });
  }
}

export async function applyUpdate({
  targetDir = join(homedir(), '.gemini', 'config', 'plugins', 'context-pilot'),
  assetUrl = '',
  sha256Url = '',
  latestVersion = '',
  fetchImpl = globalThis.fetch,
} = {}) {
  let effectiveAsset = assetUrl;
  let effectiveSha = sha256Url;
  let effectiveVer = latestVersion;

  if (!effectiveAsset) {
    const info = await checkForUpdates({ force: true, enabled: true, fetchImpl });
    if (!info.ok) return { ok: false, error: info.error || 'Update check failed' };
    if (!info.hasUpdate) {
      return { ok: true, alreadyLatest: true, currentVersion: info.currentVersion, latestVersion: info.latestVersion };
    }
    effectiveAsset = info.assetUrl;
    effectiveSha = info.sha256Url;
    effectiveVer = info.latestVersion;
  }

  if (!effectiveAsset) {
    return {
      ok: false,
      error: 'Release archive asset not found yet. Please update manually from GitHub Releases.',
      releaseUrl: RELEASES_PAGE_URL,
    };
  }
  if (!isAllowedAssetUrl(effectiveAsset)) {
    return { ok: false, error: 'Refused untrusted update download URL.' };
  }
  if (effectiveSha && !isAllowedAssetUrl(effectiveSha)) {
    return { ok: false, error: 'Refused untrusted SHA256SUMS URL.' };
  }

  const workDir = mkdtempSync(join(tmpdir(), 'context-pilot-update-'));
  try {
    const archiveName = basename(new URL(effectiveAsset).pathname) || 'context-pilot.tar.gz';
    const archivePath = join(workDir, archiveName);
    const res = await fetchImpl(effectiveAsset, {
      headers: { 'User-Agent': `ContextPilot/${getInstalledVersion()}` },
      signal: AbortSignal.timeout(30000),
    });
    if (!res.ok) return { ok: false, error: `Failed to download release archive (HTTP ${res.status})` };
    const buf = Buffer.from(await res.arrayBuffer());
    writeFileSync(archivePath, buf);

    if (effectiveSha) {
      const shaRes = await fetchImpl(effectiveSha, {
        headers: { 'User-Agent': `ContextPilot/${getInstalledVersion()}` },
        signal: AbortSignal.timeout(10000),
      });
      if (!shaRes.ok) {
        return { ok: false, error: `Failed to download SHA256SUMS.txt (HTTP ${shaRes.status})` };
      }
      const expected = parseSha256Sums(await shaRes.text(), archiveName);
      if (!expected) {
        return { ok: false, error: `SHA-256 entry for ${archiveName} not found in SHA256SUMS.txt` };
      }
      const actual = createHash('sha256').update(buf).digest('hex').toLowerCase();
      if (actual !== expected) {
        return { ok: false, error: `SHA-256 mismatch (expected ${expected.slice(0, 12)}..., got ${actual.slice(0, 12)}...)` };
      }
    }

    const extractDir = join(workDir, 'extracted');
    mkdirSync(extractDir, { recursive: true });
    execFileSync('tar', ['-xzf', archivePath, '-C', extractDir], { stdio: 'pipe' });

    // Support both flat archive and single top-level folder archive
    let payloadDir = extractDir;
    if (!existsSync(join(payloadDir, 'plugin.json'))) {
      const nested = join(extractDir, 'context-pilot');
      if (existsSync(join(nested, 'plugin.json'))) payloadDir = nested;
    }
    if (!existsSync(join(payloadDir, 'plugin.json')) || !existsSync(join(payloadDir, 'package.json'))) {
      return { ok: false, error: 'Downloaded archive is missing plugin.json or package.json' };
    }

    const newVer = getInstalledVersion(payloadDir);
    syncPluginFiles(payloadDir, targetDir);

    return {
      ok: true,
      updatedTo: newVer || effectiveVer,
      targetDir,
      restartHint: 'Toggle ContextPilot off/on in Plugins Manager or reload the sidecar to apply the update.',
    };
  } catch (err) {
    return { ok: false, error: err?.message || 'Failed to apply update' };
  } finally {
    try { rmSync(workDir, { recursive: true, force: true }); } catch {}
  }
}
