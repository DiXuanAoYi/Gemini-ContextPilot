import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = resolve(__dirname, '..');
const TEST_ROOT = mkdtempSync(join(tmpdir(), 'context-pilot-v180-'));
process.env.CONTEXT_PILOT_DATA_DIR = join(TEST_ROOT, 'data');
process.env.CONTEXT_PILOT_BRAIN_DIR = join(TEST_ROOT, 'brain');
process.env.CONTEXT_PILOT_CONVERSATIONS_DIR = join(TEST_ROOT, 'conversations');

import { normalizeModelBaseId, lookupModelSpec, stripModelEffortSuffixes } from '../core/model-registry.mjs';
import { estimateModelHardLimit } from '../core/model-limits.mjs';
import { estimateSessionPricing, resolveModelRate } from '../core/pricing.mjs';
import { parseRawModel } from '../core/model-discovery.mjs';
import { resolveHandoffTargetModel, extractConversationId, detectTaskPhase } from '../core/policy-engine.mjs';
import { shouldShieldCommand, compressCommandOutput } from '../core/filter.mjs';
import { planReadShield, planDuplicateReadShield, markReadShieldTriggered, consumeReadShieldNotice } from '../core/read-shield.mjs';
import { saveArchive, searchArchives, updateSessionState, getSessionState, addSavedTokens, closeDb } from '../core/archive.mjs';
import { compareSemver, isAllowedAssetUrl, parseSha256Sums, checkForUpdates, dismissUpdateVersion, syncPluginFiles } from '../core/updater.mjs';
import '../sidecars/context_pilot/ui-helpers.js';

const ui = globalThis.ContextPilotUI;

test.after(() => {
  closeDb();
  try { rmSync(TEST_ROOT, { recursive: true, force: true }); } catch {}
});

test('model-registry: compound suffixes, XSS rejection, limits & split >200K pricing', () => {
  assert.equal(stripModelEffortSuffixes('gemini-4-neon-tiered-high'), 'gemini-4-neon');
  assert.equal(normalizeModelBaseId('gemini-4-neon-tiered-high'), 'gemini-4-neon');
  assert.equal(normalizeModelBaseId('claude-opus-4-6-tiered-thinking'), 'claude-opus-4-6');
  assert.equal(normalizeModelBaseId('<img src=x onerror=alert(1)>'), '');
  assert.equal(parseRawModel('<script>alert(1)</script>'), null);
  assert.equal(parseRawModel('gemini-4-neon-tiered-high')?.baseId, 'gemini-4-neon');

  assert.equal(estimateModelHardLimit('gpt-5-4'), 1_000_000);
  assert.equal(estimateModelHardLimit('gpt-4-1'), 1_000_000);
  assert.equal(lookupModelSpec('claude-opus-4-6-tiered-high')?.spec?.defaultEffort, 'thinking');

  const rate = resolveModelRate('gemini-4-neon-tiered-high');
  assert.equal(rate.cliffInputMult, 2.0);
  assert.equal(rate.cliffOutputMult, 1.5);

  const pr = estimateSessionPricing([
    { model: 'gemini-4-neon-high', inputTokens: 250000, cacheReadTokens: 0, outputTokens: 10000 },
  ], { currency: 'USD' });
  // Input: 0.25M * 3 * 2.0 = 1.5; Output: 0.01M * 15 * 1.5 = 0.225 -> total 1.725
  assert.equal(pr.totalCostUsd, 1.725);
});

test('policy-engine: resolveHandoffTargetModel preserves effort & extractConversationId validates IDs', () => {
  assert.equal(resolveHandoffTargetModel('same', 'auto', 'gemini-4-neon-medium'), 'gemini-4-neon-medium');
  assert.equal(resolveHandoffTargetModel('claude-opus-4-6', 'high', ''), 'claude-opus-4-6-thinking');
  assert.equal(resolveHandoffTargetModel('gemini-4-neon-tiered-high', 'xhigh', ''), 'gemini-4-neon-xhigh');

  assert.equal(extractConversationId({ status: { id: 'ok' } }), '');
  assert.equal(extractConversationId({ conversation: { id: 'conv-valid-123456' } }), 'conv-valid-123456');

  // Word-boundary phase detection: "different" / "prefix" must not misfire review/debugging
  assert.equal(detectTaskPhase({ toolCounts: { write_file: 3 }, errorHits: 0, recentUsers: ['refactor different prefix layout'] }), 'coding');
});

test('filter & read-shield: word boundaries, Windows paths, ByteOffset & atomic notice', () => {
  assert.equal(shouldShieldCommand('node --inspect server.js'), false);
  assert.equal(shouldShieldCommand('node latest.js'), false);
  assert.equal(shouldShieldCommand('node test/run-tests.mjs'), true);

  // Windows drive-letter paths in search-list compression
  const winLines = Array.from({ length: 80 }, (_, i) => `C:\\Users\\dev\\proj\\src\\file${i % 3}.js:${i + 1}: match line ${'x'.repeat(40)}`).join('\n');
  const comp = compressCommandOutput('rg match src', winLines, { minBytes: 500 });
  assert.equal(comp.compressed, true);
  assert.ok(!comp.output.includes('(other)'));
  assert.ok(comp.output.includes('C:\\Users\\dev\\proj\\src\\file0.js'));

  // Exact git diff file extraction with b/ in path
  const diffLines = ['diff --git a/lib/b/foo.js b/lib/b/foo.js', '@@ -1,2 +1,2 @@', ...Array.from({ length: 80 }, (_, i) => `+const v${i} = "${'a'.repeat(40)}";`)].join('\n');
  const diffComp = compressCommandOutput('git diff', diffLines, { minBytes: 500 });
  assert.equal(diffComp.compressed, true);
  assert.ok(diffComp.output.includes('- lib/b/foo.js ('));

  // ByteOffset continuation must bypass ReadShield & DedupShield
  const bigFile = join(TEST_ROOT, 'big.txt');
  writeFileSync(bigFile, Array.from({ length: 600 }, (_, i) => `line ${i + 1}`).join('\n'));
  assert.equal(planReadShield({ Path: bigFile, ByteOffset: 4096 }, { maxLines: 400 }), null);
  assert.equal(planDuplicateReadShield('cid-byte', { Path: bigFile, ByteOffset: 4096 }), null);

  // Atomic one-shot notice per kind
  markReadShieldTriggered('cid-notice', 'dedup');
  assert.equal(consumeReadShieldNotice('cid-notice', 'dedup'), true);
  assert.equal(consumeReadShieldNotice('cid-notice', 'dedup'), false);
});

test('archive: external-content FTS5, CJK multi-term LIKE snippet & non-clobbering updateSessionState', () => {
  const cid = 'cid-fts-v180';
  const saved = saveArchive({
    conversationId: cid,
    tier: 'L0',
    category: 'tools',
    title: '中文编译日志',
    summary: '构建失败摘要',
    rawContent: '初始化模块\n数据库连接超时错误：主节点不可达\n结束',
    keptText: '摘要',
  });
  assert.ok(saved.ref.startsWith('ref#l0'));

  const hits = searchArchives('数据库 超时', { conversationId: cid });
  assert.equal(hits.length, 1);
  assert.ok(hits[0].match_snippet.includes('«'));

  // Partial updateSessionState must NOT clobber handoff_done or total_saved_tokens
  addSavedTokens(cid, 5000);
  updateSessionState(cid, { handoff_done: 1 });
  updateSessionState(cid, { last_l1_tokens: 90000 });
  const st = getSessionState(cid);
  assert.equal(st.handoff_done, 1);
  assert.ok(st.total_saved_tokens >= 5000);
  assert.equal(st.last_l1_tokens, 90000);
});

test('updater: semver, allowlist, sha256 parsing, 24h cache & stale-file sync', async () => {
  assert.equal(compareSemver('1.8.0', '1.7.1'), 1);
  assert.equal(compareSemver('v1.8.0', '1.8.0'), 0);
  assert.equal(compareSemver('1.7.1', '1.8.0'), -1);

  assert.equal(isAllowedAssetUrl('https://github.com/DiXuanAoYi/Gemini-ContextPilot/releases/download/v1.8.0/context-pilot-v1.8.0.tar.gz'), true);
  assert.equal(isAllowedAssetUrl('https://evil.example.com/context-pilot.tar.gz'), false);

  const hash = createHash('sha256').update('hello').digest('hex');
  assert.equal(parseSha256Sums(`${hash}  context-pilot-v1.8.0.tar.gz\n`, 'context-pilot-v1.8.0.tar.gz'), hash);

  let fetchCalls = 0;
  const mockFetch = async () => {
    fetchCalls++;
    return {
      ok: true,
      json: async () => ({
        tag_name: 'v9.9.9',
        html_url: 'https://github.com/DiXuanAoYi/Gemini-ContextPilot/releases/tag/v9.9.9',
        body: 'Major release',
        assets: [
          { name: 'context-pilot-v9.9.9.tar.gz', browser_download_url: 'https://github.com/DiXuanAoYi/Gemini-ContextPilot/releases/download/v9.9.9/context-pilot-v9.9.9.tar.gz' },
          { name: 'SHA256SUMS.txt', browser_download_url: 'https://github.com/DiXuanAoYi/Gemini-ContextPilot/releases/download/v9.9.9/SHA256SUMS.txt' },
        ],
      }),
    };
  };

  const info1 = await checkForUpdates({ force: true, enabled: true, fetchImpl: mockFetch });
  assert.equal(info1.ok, true);
  assert.equal(info1.hasUpdate, true);
  assert.equal(info1.latestVersion, '9.9.9');
  assert.equal(fetchCalls, 1);

  // Cached second call should not hit network
  const info2 = await checkForUpdates({ force: false, enabled: true, fetchImpl: mockFetch });
  assert.equal(info2.cached, true);
  assert.equal(fetchCalls, 1);

  dismissUpdateVersion('9.9.9');
  const info3 = await checkForUpdates({ force: false, enabled: true, fetchImpl: mockFetch });
  assert.equal(info3.dismissed, true);

  // syncPluginFiles removes stale files inside synced directories
  const fakeTarget = join(TEST_ROOT, 'fake-plugin-target');
  mkdirSync(join(fakeTarget, 'core'), { recursive: true });
  const staleFile = join(fakeTarget, 'core', 'obsolete-legacy.mjs');
  writeFileSync(staleFile, '// old');
  syncPluginFiles(PLUGIN_ROOT, fakeTarget);
  assert.equal(existsSync(staleFile), false);
  assert.equal(existsSync(join(fakeTarget, 'plugin.json')), true);
});

test('mcp-server: list_memory, unpin_memory, restore_ref cap, invalid action & dynamic version', () => {
  const pkg = JSON.parse(readFileSync(join(PLUGIN_ROOT, 'package.json'), 'utf-8'));
  const bigRef = saveArchive({
    conversationId: 'cid-mcp-v180',
    tier: 'L0',
    category: 'tools',
    title: 'huge-log',
    rawContent: Array.from({ length: 1000 }, (_, i) => `log-line-${i + 1}`).join('\n'),
    keptText: 'summary',
  }).ref;

  const reqs = [
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05' } },
    { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'context_pilot_pin_memory', arguments: { conversationId: 'cid-mcp-v180', content: 'Use SQLite WAL mode' } } },
    { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'context_pilot_list_memory', arguments: { conversationId: 'cid-mcp-v180' } } },
    { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'context_pilot_restore_ref', arguments: { conversationId: 'cid-mcp-v180', ref: bigRef, startLine: 1, endLine: 9999 } } },
    { jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'context_pilot_compact_handoff', arguments: { conversationId: 'cid-mcp-v180', action: 'bogus_action' } } },
    { jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'context_pilot_compact_handoff', arguments: { conversationId: 'cid-mcp-v180', action: 'set_phase' } } },
  ].map((r) => JSON.stringify(r)).join('\n') + '\n';

  const out = execFileSync(process.execPath, [join(PLUGIN_ROOT, 'server', 'mcp-server.mjs')], {
    input: reqs,
    env: process.env,
    encoding: 'utf-8',
  }).trim().split('\n').map((l) => JSON.parse(l));

  assert.equal(out[0].result.serverInfo.version, pkg.version);
  const listed = JSON.parse(out[2].result.content[0].text);
  assert.equal(listed.count, 1);
  const memId = listed.items[0].id;

  // restore_ref capped at 400 lines
  const restoredText = out[3].result.content[0].text;
  assert.ok(restoredText.includes('Lines 1-400 of 1000'));
  assert.ok(restoredText.includes('startLine=401'));

  // Invalid action & missing phase return isError: true
  assert.equal(out[4].result.isError, true);
  assert.equal(out[5].result.isError, true);

  // Unpin memory item
  const unpinOut = JSON.parse(execFileSync(process.execPath, [join(PLUGIN_ROOT, 'server', 'mcp-server.mjs')], {
    input: JSON.stringify({ jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'context_pilot_unpin_memory', arguments: { conversationId: 'cid-mcp-v180', id: memId } } }) + '\n',
    env: process.env,
    encoding: 'utf-8',
  }).trim());
  assert.ok(unpinOut.result.content[0].text.includes(`Unpinned memory item #${memId}`));
});

test('ui-helpers: SVG label XSS escaping & surgeon category filter', () => {
  const days = [
    { date: '2026-12-01', label: '<script>x</script>', turns: 2, totalCostUsd: 0.1, totalCostText: '$0.10', avgContextK: 50, energyPerTurnK: 20, billingMix: { cache: 10, input: 5, output: 5 } },
  ];
  const chart = ui.buildUsageChartSvg(days, { mode: 'watermark', lang: 'en', currency: 'USD' });
  assert.ok(!chart.svg.includes('<script>'));
  assert.ok(chart.svg.includes('&lt;script&gt;'));

  const filtered = ui.filterSurgeonBlocks([
    { id: '1', category: 'files', status: 'active', title: 'a.js', snippet: '' },
    { id: '2', category: 'tools', status: 'active', title: 'rg', snippet: '' },
  ], { category: 'files' });
  assert.equal(filtered.length, 1);
  assert.equal(filtered[0].id, '1');
});
