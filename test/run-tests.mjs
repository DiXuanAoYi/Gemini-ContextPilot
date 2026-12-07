import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { connect } from 'node:net';
import { mkdtempSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = resolve(__dirname, '..');
const TMP_ROOT = mkdtempSync(join(tmpdir(), 'context-pilot-test-'));
const TEST_DATA_DIR = join(TMP_ROOT, 'data');
const TEST_BRAIN_DIR = join(TMP_ROOT, 'brain');

process.env.CONTEXT_PILOT_DATA_DIR = TEST_DATA_DIR;
// Hermetic: never inherit a live host's conversation/RPC identity
for (const k of Object.keys(process.env)) if (k.startsWith('ANTIGRAVITY_')) delete process.env[k];
process.env.CONTEXT_PILOT_BRAIN_DIR = TEST_BRAIN_DIR;
process.env.PLUGIN_ROOT = PLUGIN_ROOT;
process.env.PLUGIN_DATA = TEST_DATA_DIR;

const {
  loadConfig,
  loadGlobalConfig,
  saveConfig,
  resetSessionConfig,
  resetSessionCap,
  hasSessionOverride,
  hasSessionCapOverride,
  inheritSessionConfig,
  PRESET_MAX_TOKENS,
  DEFAULT_GLOBAL_MAX_TOKENS,
  DEFAULT_INITIAL_SESSION_MAX_TOKENS,
  parseTokenCeiling,
} = await import('../core/config.mjs');
const {
  saveArchive,
  searchArchives,
  getArchiveByRef,
  estimateTokens,
  addMemoryItem,
  listMemoryItems,
  recordFileRead,
  claimAutoHandoff,
  inheritSessionMemory,
  saveTaskState,
  getTaskState,
  inheritRelayState,
  pruneArchives,
  deleteMemoryItem,
  getDb,
  getSessionState,
  updateSessionState,
  listEvents,
  closeDb,
} = await import('../core/archive.mjs');
const { shouldShieldCommand, compressCommandOutput } = await import('../core/filter.mjs');
const { readTranscriptUsage, analyzeTranscript } = await import('../core/telemetry.mjs');
const {
  detectTaskPhase,
  computeDynamicScore,
  buildDryRunPlan,
  buildHandoffBrief,
  buildGuidedCompactCommand,
  resolveHandoffModel,
  extractConversationId,
} = await import('../core/policy-engine.mjs');

let passed = 0;
async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    console.error(`  ✗ ${name}`);
    console.error(err);
    process.exitCode = 1;
  }
}

console.log('Running ContextPilot Test Suite...\n');

// 1. Config persistence & 200K/500K/1M + custom ceiling parsing + initial 256K global / 200K session default
await test('Config defaults (256K global / 200K initial session), presets & custom token ceiling input', () => {
  const globalCfg = loadGlobalConfig();
  assert.deepEqual(PRESET_MAX_TOKENS, [200000, 500000, 1000000]);
  assert.equal(DEFAULT_GLOBAL_MAX_TOKENS, 256000);
  assert.equal(DEFAULT_INITIAL_SESSION_MAX_TOKENS, 200000);
  assert.equal(globalCfg.maxTokens, 256000);
  assert.equal(globalCfg.autoSilent, true);
  assert.equal(globalCfg.l0Enabled, true);
  assert.equal(globalCfg.l3Pct, 90);

  // First-time untouched session starts at 200K while global baseline is 256K
  const freshSessionCfg = loadConfig('conv-fresh-init');
  assert.equal(freshSessionCfg.maxTokens, 200000);
  assert.equal(hasSessionCapOverride('conv-fresh-init'), true);
  assert.equal(hasSessionOverride('conv-fresh-init'), true);

  // Cap-only reset restores session cap to 256K without snapping back to 200K, while preserving other overrides
  saveConfig({ l3Pct: 86 }, { conversationId: 'conv-fresh-init', scope: 'session' });
  const capResetCfg = resetSessionCap('conv-fresh-init');
  assert.equal(capResetCfg.maxTokens, 256000);
  assert.equal(capResetCfg.l3Pct, 86);
  assert.equal(hasSessionCapOverride('conv-fresh-init'), false);
  assert.equal(hasSessionOverride('conv-fresh-init'), true);

  // Full session reset restores both cap (256K) and all policy overrides
  const fullResetCfg = resetSessionConfig('conv-fresh-init');
  assert.equal(fullResetCfg.maxTokens, 256000);
  assert.equal(fullResetCfg.l3Pct, 90);
  assert.equal(hasSessionCapOverride('conv-fresh-init'), false);
  assert.equal(hasSessionOverride('conv-fresh-init'), false);

  assert.equal(parseTokenCeiling('500k'), 500000);
  assert.equal(parseTokenCeiling('1.5M'), 1500000);
  assert.equal(parseTokenCeiling('128000'), 128000);
  assert.equal(parseTokenCeiling('320'), 320000);
  assert.equal(parseTokenCeiling('invalid'), null);

  const customSaved = saveConfig({ maxTokens: '350k' });
  assert.equal(customSaved.maxTokens, 350000);

  const dbg = saveConfig({ phase: 'debugging', maxTokens: 200000 });
  assert.equal(dbg.phase, 'debugging');
  assert.equal(dbg.l1Pct, 55);
  assert.equal(dbg.keepRecentTurns, 4);

  saveConfig({ phase: 'coding', autoDetectPhase: true, maxTokens: 200000 });
});

// 1b. Two-layer per-session config isolation, scope toggle & L3 handoff inheritance (Option A)
await test('Per-session config isolation, global sync, reset & L3 handoff inheritance', () => {
  const base = loadConfig();
  assert.equal(base.scopeToSession, true);
  assert.equal(base.maxTokens, 200000);

  // Default scopeToSession=true: modifying conv-iso-A must NOT affect conv-iso-B or global defaults
  const cfgA = saveConfig({ maxTokens: '500k', l3Pct: 88, autoSilent: false }, { conversationId: 'conv-iso-A' });
  assert.equal(cfgA.maxTokens, 500000);
  assert.equal(cfgA.l3Pct, 88);
  assert.equal(cfgA.autoSilent, false);
  assert.equal(hasSessionOverride('conv-iso-A'), true);

  const cfgB = loadConfig('conv-iso-B');
  assert.equal(cfgB.maxTokens, 200000);
  assert.equal(cfgB.l3Pct, 90);
  assert.equal(cfgB.autoSilent, true);
  assert.equal(hasSessionOverride('conv-iso-B'), false);
  assert.equal(loadConfig().maxTokens, 200000);

  // Option A: L3 handoff inherits parent session's isolated config onto new child session
  assert.equal(inheritSessionConfig('conv-iso-A', 'conv-iso-child'), true);
  const cfgChild = loadConfig('conv-iso-child');
  assert.equal(cfgChild.maxTokens, 500000);
  assert.equal(cfgChild.l3Pct, 88);
  assert.equal(cfgChild.autoSilent, false);
  assert.equal(hasSessionOverride('conv-iso-child'), true);

  // Resetting conv-iso-A restores global defaults cleanly without affecting conv-iso-child
  const resetA = resetSessionConfig('conv-iso-A');
  assert.equal(resetA.maxTokens, 200000);
  assert.equal(resetA.autoSilent, true);
  assert.equal(hasSessionOverride('conv-iso-A'), false);
  assert.equal(loadConfig('conv-iso-child').maxTokens, 500000);

  // Explicit global scope updates global defaults & un-overridden sessions, while isolated child stays isolated
  saveConfig({ maxTokens: 1000000 }, { conversationId: 'conv-iso-B', scope: 'global' });
  assert.equal(loadConfig().maxTokens, 1000000);
  assert.equal(loadConfig('conv-iso-B').maxTokens, 1000000);
  assert.equal(loadConfig('conv-iso-child').maxTokens, 500000);

  // Restore global ceiling to 200K for subsequent tests
  saveConfig({ maxTokens: 200000 }, { scope: 'global' });
  resetSessionConfig('conv-iso-child');
});

// 2. SQLite FTS5 reversible archive & memory vault
await test('SQLite FTS5 archive, BM25 search, line-sliced restore & file dedup', () => {
  const raw = Array.from({ length: 120 }, (_, i) => `Line ${i + 1}: ${i === 42 ? 'CRITICAL JwtRotationError in auth-service.ts:91' : 'verbose build ok'}`).join('\n');
  const saved = saveArchive({
    conversationId: 'conv-1',
    tier: 'L0',
    category: 'tools',
    title: 'cmd: npm test',
    summary: '1 failure: JwtRotationError',
    rawContent: raw,
    keptText: '1 failure: JwtRotationError',
  });
  assert.ok(saved.ref.startsWith('ref#l0'));
  assert.ok(saved.ratioPct >= 80);

  const hits = searchArchives('JwtRotationError', { conversationId: 'conv-1' });
  assert.equal(hits.length, 1);
  assert.equal(hits[0].ref, saved.ref);

  const restored = getArchiveByRef(saved.ref, { startLine: 40, endLine: 46 });
  assert.ok(restored.content.includes('JwtRotationError'));
  assert.equal(restored.totalLines, 120);

  const mem = addMemoryItem('conv-1', { kind: '决策', tag: '架构', content: 'Always keep L0 FTS5 lossless' });
  assert.ok(mem.id > 0);
  assert.equal(listMemoryItems('conv-1').length, 1);

  const r1 = recordFileRead('conv-1', '/src/a.ts', 'sha-abc', 2000, 1);
  const r2 = recordFileRead('conv-1', '/src/a.ts', 'sha-abc', 2000, 3);
  assert.equal(r1.unchanged, false);
  assert.equal(r2.unchanged, true);
  assert.equal(r2.readCount, 2);

  // CJK substring fallback search must work AND respect conversationId filter
  saveArchive({
    conversationId: 'conv-cjk',
    tier: 'L1',
    category: 'tools',
    title: '可逆归档检索测试',
    summary: '包含中文子串检索校验',
    rawContent: '这里是可逆归档检索测试原文内容',
    keptText: '摘要',
  });
  assert.equal(searchArchives('归档', { conversationId: 'conv-cjk' }).length, 1);
  assert.equal(searchArchives('归档', { conversationId: 'conv-other' }).length, 0);
});

// 2b. Atomic single-shot handoff claim & response ID extractor (prevents infinite new-chat storms)
await test('Atomic claimAutoHandoff single-shot lock, global cooldown & extractConversationId', () => {
  assert.equal(claimAutoHandoff('conv-atomic-1', { cooldownMs: 15000 }), true);
  assert.equal(claimAutoHandoff('conv-atomic-1', { cooldownMs: 0 }), false);
  assert.equal(getSessionState('conv-atomic-1').handoff_done, 1);

  // Global cooldown blocks immediate burst across conversations
  assert.equal(claimAutoHandoff('conv-atomic-2', { cooldownMs: 15000 }), false);
  // With cooldown disabled (e.g. after 15s), another distinct conversation can claim once
  assert.equal(claimAutoHandoff('conv-atomic-2', { cooldownMs: 0 }), true);
  assert.equal(claimAutoHandoff('conv-atomic-2', { cooldownMs: 0 }), false);

  // Clear dummy handoff timestamps so subsequent L3 integration tests aren't throttled by 15s global cooldown
  updateSessionState('conv-atomic-1', { handoff_at: 0 });
  updateSessionState('conv-atomic-2', { handoff_at: 0 });

  assert.equal(extractConversationId({ conversationId: 'cid-11111111' }), 'cid-11111111');
  assert.equal(extractConversationId({ conversation: { id: 'cid-22222222' } }), 'cid-22222222');
  assert.equal(extractConversationId({ response: { startConversation: { conversationId: 'cid-33333333' } } }), 'cid-33333333');
  assert.equal(extractConversationId('cid-44444444'), 'cid-44444444');
  assert.equal(extractConversationId({}), '');
  assert.equal(extractConversationId(null), '');
});

// 3. L0 filter matcher & compressor
await test('L0 Pre-Window Shield command matching & noise compression', () => {
  assert.equal(shouldShieldCommand('npm test'), true);
  assert.equal(shouldShieldCommand('pytest -v'), true);
  assert.equal(shouldShieldCommand('cargo test'), true);
  assert.equal(shouldShieldCommand('git diff'), true);
  assert.equal(shouldShieldCommand('npm test | grep fail'), false); // skip piped commands
  assert.equal(shouldShieldCommand('echo hello'), false);

  const noisyTests = [
    ...Array.from({ length: 180 }, (_, i) => `  ✓ tests/unit/case_${i}.spec.ts (12ms)`),
    '  FAIL tests/auth/jwt.spec.ts',
    '  AssertionError: expected 200 to be 401',
    '    at rotateToken (src/auth/jwt.ts:44:12)',
    'Test Files  1 failed | 180 passed (181)',
  ].join('\n');

  const out = compressCommandOutput('npx vitest', noisyTests, { minBytes: 1000 });
  assert.equal(out.compressed, true);
  assert.ok(out.output.includes('AssertionError: expected 200 to be 401'));
  assert.ok(out.output.includes('Test Files  1 failed'));
  assert.ok(out.keptBytes < out.origBytes * 0.25);
});

// 4. Transcript telemetry & dynamic scoring
const MOCK_CID = 'conv-auto-test';
const MOCK_TRANSCRIPT_DIR = join(TEST_BRAIN_DIR, MOCK_CID, '.system_generated', 'logs');
const MOCK_TRANSCRIPT = join(MOCK_TRANSCRIPT_DIR, 'transcript.jsonl');

await test('Transcript telemetry parser, phase detection, 4D scoring & Dry-Run plan', () => {
  execFileSync(process.execPath, ['-e', `import('node:fs').then(fs => fs.mkdirSync(${JSON.stringify(MOCK_TRANSCRIPT_DIR)}, { recursive: true }))`]);
  const bigToolOutput = 'ERROR: Test suite failed\n' + 'verbose log line '.repeat(400);
  const lines = [
    JSON.stringify({ step_index: 0, source: 'USER_EXPLICIT', type: 'USER_INPUT', content: '<USER_REQUEST>Fix the auth crash and run tests</USER_REQUEST>' }),
    JSON.stringify({ step_index: 1, source: 'MODEL', type: 'PLANNER_RESPONSE', model: 'gemini-4-neon-high', input_tokens: 18000, cache_read_tokens: 0, output_tokens: 400, tool_calls: [{ name: 'read_file', args: { Path: 'src/auth.ts' } }] }),
    JSON.stringify({ step_index: 2, source: 'MODEL', type: 'GENERIC', content: 'export function verifyToken() { /* ... */ }\n'.repeat(180) }),
    JSON.stringify({ step_index: 3, source: 'MODEL', type: 'PLANNER_RESPONSE', model: 'gemini-4-neon-high', input_tokens: 24000, cache_read_tokens: 112000, output_tokens: 600, tool_calls: [{ name: 'run_command', args: { CommandLine: 'npm test' } }, { name: 'edit_file', args: { Path: 'src/auth.ts' } }] }),
    JSON.stringify({ step_index: 4, source: 'MODEL', type: 'GENERIC', content: bigToolOutput }),
    JSON.stringify({ step_index: 5, source: 'MODEL', type: 'GENERIC', content: 'File edited successfully.' }),
    JSON.stringify({ step_index: 6, source: 'USER_EXPLICIT', type: 'USER_INPUT', content: '<USER_REQUEST>Still seeing an error in token refresh</USER_REQUEST>' }),
    JSON.stringify({ step_index: 7, source: 'MODEL', type: 'PLANNER_RESPONSE', model: 'gemini-4-neon-high', input_tokens: 16000, cache_read_tokens: 192000, output_tokens: 550, content: 'Identified root cause in refresh mutex lock.', tool_calls: [] }),
  ];
  writeFileSync(MOCK_TRANSCRIPT, lines.join('\n') + '\n', 'utf-8');

  const { usage } = readTranscriptUsage(MOCK_CID, MOCK_TRANSCRIPT);
  assert.equal(usage.totalTokens, 208000);
  assert.ok(usage.cacheRatio > 90);
  assert.equal(usage.stepIndex, 7);

  const analysis = analyzeTranscript(MOCK_CID, { explicitTranscriptPath: MOCK_TRANSCRIPT, totalTokensHint: usage.totalTokens });
  assert.ok(analysis.blocks.length >= 6);
  assert.ok(analysis.modifiedFiles.includes('src/auth.ts'));

  const phase = detectTaskPhase(analysis);
  assert.equal(phase, 'debugging');

  const plan = buildDryRunPlan(analysis.blocks, loadConfig(), 92.5, phase);
  assert.equal(plan.targetTier, 'L3');
  assert.ok(plan.totalSaved > 0);

  const brief = buildHandoffBrief(MOCK_CID, 'Auth Crash Fix', analysis, phase, 'zh');
  assert.ok(brief.includes('src/auth.ts'));
  assert.ok(brief.includes('不要去读取原会话的 `transcript.jsonl`'));

  const guided = buildGuidedCompactCommand(MOCK_CID, analysis, loadConfig(), phase);
  assert.ok(guided.startsWith('/compact '));
});

// 5. Hook subprocess tests: PreToolUse overwrite + PreInvocation Full-Auto Silent L3 Handoff!
await test('PreToolUse hook rewrites verbose command with base64 L0 wrapper', () => {
  const input = JSON.stringify({
    conversationId: MOCK_CID,
    hookEventName: 'PreToolUse',
    toolCall: { id: 't1', name: 'run_command', args: { CommandLine: 'npm test' } },
  });
  const out = execFileSync(process.execPath, [join(PLUGIN_ROOT, 'hooks', 'pre-tool-shield.mjs')], {
    input,
    env: process.env,
    encoding: 'utf-8',
  });
  const parsed = JSON.parse(out.trim());
  assert.equal(parsed.decision, 'allow');
  assert.ok(parsed.overwrite.CommandLine.includes('l0-exec-wrapper.mjs'));
  assert.ok(parsed.overwrite.CommandLine.includes('--b64'));
});

await test('PreInvocation hook auto-triggers L1 masking & L2 folding with hysteresis guard', async () => {
  const cidL12 = 'conv-l12-test';
  const dir = join(TEST_BRAIN_DIR, cidL12, '.system_generated', 'logs');
  execFileSync(process.execPath, ['-e', `import('node:fs').then(fs => fs.mkdirSync(${JSON.stringify(dir)}, { recursive: true }))`]);
  const tp = join(dir, 'transcript.jsonl');

  const writeMockAtTokens = (cacheRead) => {
    const rows = [
      JSON.stringify({ step_index: 0, source: 'USER_EXPLICIT', type: 'USER_INPUT', content: '<USER_REQUEST>Build plugin architecture</USER_REQUEST>' }),
      JSON.stringify({ step_index: 1, source: 'MODEL', type: 'PLANNER_RESPONSE', model: 'gemini-4-neon-high', input_tokens: 15000, cache_read_tokens: 0, output_tokens: 300, tool_calls: [{ name: 'run_command', args: { CommandLine: 'npm test' } }] }),
      JSON.stringify({ step_index: 2, source: 'MODEL', type: 'GENERIC', content: 'PASS old test log '.repeat(300) }),
      JSON.stringify({ step_index: 3, source: 'USER_EXPLICIT', type: 'USER_INPUT', content: '<USER_REQUEST>Turn 2</USER_REQUEST>' }),
      JSON.stringify({ step_index: 4, source: 'USER_EXPLICIT', type: 'USER_INPUT', content: '<USER_REQUEST>Turn 3</USER_REQUEST>' }),
      JSON.stringify({ step_index: 5, source: 'USER_EXPLICIT', type: 'USER_INPUT', content: '<USER_REQUEST>Turn 4</USER_REQUEST>' }),
      JSON.stringify({ step_index: 6, source: 'USER_EXPLICIT', type: 'USER_INPUT', content: '<USER_REQUEST>Turn 5</USER_REQUEST>' }),
      JSON.stringify({ step_index: 7, source: 'MODEL', type: 'PLANNER_RESPONSE', model: 'gemini-4-neon-high', input_tokens: 12000, cache_read_tokens: cacheRead, output_tokens: 300, content: 'Implemented step 5', tool_calls: [] }),
    ];
    writeFileSync(tp, rows.join('\n') + '\n', 'utf-8');
  };

  // L1 trigger at 54% (108K / 200K): silent zero-injection archive (no reverse token bloat)
  writeMockAtTokens(96000);
  const runGuard = () => execFileSync(process.execPath, [join(PLUGIN_ROOT, 'hooks', 'pre-invocation-guard.mjs')], {
    input: JSON.stringify({ conversationId: cidL12, transcriptPath: tp, hookEventName: 'PreInvocation' }),
    env: process.env,
    encoding: 'utf-8',
  });
  const l1Out = JSON.parse(runGuard().trim());
  assert.equal(l1Out.injectSteps, undefined);
  assert.equal(getSessionState(cidL12).last_l1_tokens, 108000);

  // Same watermark immediately again -> hysteresis suppresses duplicate L1 archive
  const eventsBeforeRepeat = listEvents(cidL12, 50).length;
  const l1Repeat = JSON.parse(runGuard().trim());
  assert.equal(l1Repeat.injectSteps, undefined);
  assert.equal(listEvents(cidL12, 50).length, eventsBeforeRepeat);

  // L2 trigger at 75% (150K / 200K): silent zero-injection archive + checkpoint update
  writeMockAtTokens(138000);
  const l2Out = JSON.parse(runGuard().trim());
  assert.equal(l2Out.injectSteps, undefined);
  assert.equal(getSessionState(cidL12).last_l2_tokens, 150000);

  // Simulate /compact shrinking tokens to 60K, then growing back to 112K -> L1 hysteresis resets and triggers again
  writeMockAtTokens(48000); // 60K total
  runGuard();
  assert.equal(getSessionState(cidL12).last_l1_tokens, 0);
  writeMockAtTokens(100000); // 112K total (56%)
  // Add a fresh unmasked tool output block so L1 has a target to archive
  const rowsExtra = [
    JSON.stringify({ step_index: 0, source: 'USER_EXPLICIT', type: 'USER_INPUT', content: '<USER_REQUEST>After compact</USER_REQUEST>' }),
    JSON.stringify({ step_index: 1, source: 'MODEL', type: 'PLANNER_RESPONSE', model: 'gemini-4-neon-high', input_tokens: 12000, cache_read_tokens: 100000, output_tokens: 300, tool_calls: [{ name: 'run_command', args: { CommandLine: 'npm test' } }] }),
    JSON.stringify({ step_index: 99, source: 'MODEL', type: 'GENERIC', content: 'PASS post-compact test log '.repeat(260) }),
    JSON.stringify({ step_index: 100, source: 'USER_EXPLICIT', type: 'USER_INPUT', content: '<USER_REQUEST>T1</USER_REQUEST>' }),
    JSON.stringify({ step_index: 101, source: 'USER_EXPLICIT', type: 'USER_INPUT', content: '<USER_REQUEST>T2</USER_REQUEST>' }),
    JSON.stringify({ step_index: 102, source: 'USER_EXPLICIT', type: 'USER_INPUT', content: '<USER_REQUEST>T3</USER_REQUEST>' }),
    JSON.stringify({ step_index: 103, source: 'USER_EXPLICIT', type: 'USER_INPUT', content: '<USER_REQUEST>T4</USER_REQUEST>' }),
    JSON.stringify({ step_index: 104, source: 'MODEL', type: 'PLANNER_RESPONSE', model: 'gemini-4-neon-high', input_tokens: 12000, cache_read_tokens: 100000, output_tokens: 300, content: 'Done', tool_calls: [] }),
  ];
  writeFileSync(tp, rowsExtra.join('\n') + '\n', 'utf-8');
  const l1AfterCompact = JSON.parse(runGuard().trim());
  assert.equal(l1AfterCompact.injectSteps, undefined);
  assert.equal(getSessionState(cidL12).last_l1_tokens, 112000);
});

await test('PreInvocation hook auto-triggers silent L3 clean handoff via ConversationService', async () => {
  // Some sandboxes forbid loopback connections from child processes; skip (not fail) in that case.
  const loopbackOk = await new Promise((resolve) => {
    const probe = createServer((_, res) => res.end('ok'));
    probe.listen(0, '127.0.0.1', () => {
      const s = connect(probe.address().port, '127.0.0.1');
      s.on('connect', () => { s.destroy(); probe.close(); resolve(true); });
      s.on('error', () => { probe.close(); resolve(false); });
    });
  });
  const childLoopbackOk = loopbackOk && await new Promise((resolve) => {
    const probe = createServer((_, res) => res.end('ok'));
    probe.listen(0, '127.0.0.1', () => {
      const child = spawn(process.execPath, ['-e', `require('net').connect(${probe.address().port},'127.0.0.1').on('connect',()=>process.exit(0)).on('error',()=>process.exit(1))`]);
      child.on('close', (code) => { probe.close(); resolve(code === 0); });
    });
  });
  if (!childLoopbackOk) {
    console.log('    (skipped: loopback networking unavailable in this environment)');
    return;
  }

  let receivedBody = null;
  const server = createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      receivedBody = JSON.parse(Buffer.concat(chunks).toString('utf-8'));
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ conversation: { id: 'new-clean-cid-999' } }));
    });
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();

  try {
    const input = JSON.stringify({
      conversationId: MOCK_CID,
      transcriptPath: MOCK_TRANSCRIPT,
      hookEventName: 'PreInvocation',
      invocationNum: 8,
    });
    const runHookAsync = (extraEnv) => new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [join(PLUGIN_ROOT, 'hooks', 'pre-invocation-guard.mjs')], {
        env: { ...process.env, ...extraEnv },
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      const chunks = [];
      child.stdout.on('data', (c) => chunks.push(c));
      child.on('error', reject);
      child.on('close', () => resolve(Buffer.concat(chunks).toString('utf-8')));
      child.stdin.end(input);
    });

    // Give MOCK_CID an isolated session ceiling (220K) + explicit handoff mode so we also verify Option A inheritance onto new-clean-cid-999
    saveConfig({ maxTokens: 220000, l3Pct: 80, l3Mode: 'handoff' }, { conversationId: MOCK_CID, scope: 'session' });

    const out = await runHookAsync({
      ANTIGRAVITY_LS_ADDRESS: `127.0.0.1:${port}`,
      ANTIGRAVITY_CSRF_TOKEN: 'test-csrf',
      ANTIGRAVITY_PROJECT_ID: 'proj-1',
    });
    const parsed = JSON.parse(out.trim());
    assert.ok(Array.isArray(parsed.injectSteps));
    assert.ok(parsed.injectSteps[0].systemMessage.metadata.user_markdown.includes('conversation://new-clean-cid-999'));
    assert.ok(receivedBody.prompt[0].text.includes('ContextPilot'));
    assert.equal(loadConfig('new-clean-cid-999').maxTokens, 220000);
    assert.equal(hasSessionOverride('new-clean-cid-999'), true);

    // Second invocation must respect single-shot recursion guard and NOT create duplicate handoff!
    receivedBody = null;
    const out2 = await runHookAsync({
      ANTIGRAVITY_LS_ADDRESS: `127.0.0.1:${port}`,
      ANTIGRAVITY_CSRF_TOKEN: 'test-csrf',
    });
    assert.equal(receivedBody, null);
    assert.ok(out2.trim().startsWith('{'));
  } finally {
    server.close();
  }
});

await test('L0 exec wrapper compresses noisy output, avoids CLIXML stderr, archives to FTS5, and preserves exit code', async () => {
  const tmpJs = join(TMP_ROOT, 'noisy-mock.mjs');
  writeFileSync(tmpJs, 'for (let i=0;i<160;i++) console.log("  ✓ test_" + i + ".spec.ts"); console.log("FAIL auth.spec.ts: AssertionError"); process.exit(2);\n');
  const cmd = `node "${tmpJs}"`;
  const b64 = Buffer.from(cmd, 'utf-8').toString('base64');
  const res = await new Promise((resolve) => {
    const child = spawn(process.execPath, [join(PLUGIN_ROOT, 'hooks', 'l0-exec-wrapper.mjs'), '--b64', b64, '--cid', 'conv-wrap'], {
      env: process.env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const out = [];
    const err = [];
    child.stdout.on('data', (c) => out.push(c));
    child.stderr.on('data', (c) => err.push(c));
    child.on('close', (code) => resolve({ code, stdout: Buffer.concat(out).toString('utf-8'), stderr: Buffer.concat(err).toString('utf-8') }));
  });
  assert.equal(res.code, 2);
  assert.ok(res.stdout.includes('FAIL auth.spec.ts: AssertionError'));
  assert.ok(res.stdout.includes('[ContextPilot L0]'));
  assert.ok(res.stdout.includes('ref#l0'));
  assert.equal(res.stderr.includes('CLIXML'), false);

  // Also test short passthrough command produces zero CLIXML stderr
  const shortB64 = Buffer.from('echo ok-clean', 'utf-8').toString('base64');
  const shortRes = await new Promise((resolve) => {
    const child = spawn(process.execPath, [join(PLUGIN_ROOT, 'hooks', 'l0-exec-wrapper.mjs'), '--b64', shortB64, '--cid', 'conv-wrap'], {
      env: process.env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const out = [];
    const err = [];
    child.stdout.on('data', (c) => out.push(c));
    child.stderr.on('data', (c) => err.push(c));
    child.on('close', (code) => resolve({ code, stdout: Buffer.concat(out).toString('utf-8'), stderr: Buffer.concat(err).toString('utf-8') }));
  });
  assert.equal(shortRes.code, 0);
  assert.ok(shortRes.stdout.includes('ok-clean'));
  assert.equal(shortRes.stderr.includes('CLIXML'), false);
});

await test('PostToolUse ignores ranged file reads for DEDUP and flags duplicate full reads', () => {
  const sampleFile = join(TMP_ROOT, 'sample.txt');
  writeFileSync(sampleFile, 'hello world\n'.repeat(20), 'utf-8');
  const runPost = (args) => execFileSync(process.execPath, [join(PLUGIN_ROOT, 'hooks', 'post-tool-indexer.mjs')], {
    input: JSON.stringify({
      conversationId: 'conv-dedup-test',
      hookEventName: 'PostToolUse',
      stepIdx: 1,
      toolCall: { id: 'r1', name: 'read_file', args },
    }),
    env: process.env,
    encoding: 'utf-8',
  });
  runPost({ Path: sampleFile, StartLine: 1, EndLine: 5 });
  runPost({ Path: sampleFile, StartLine: 6, EndLine: 10 });
  assert.equal(listEvents('conv-dedup-test', 10).filter((e) => e.tier === 'DEDUP').length, 0);

  runPost({ Path: sampleFile });
  runPost({ Path: sampleFile });
  assert.equal(listEvents('conv-dedup-test', 10).filter((e) => e.tier === 'DEDUP').length, 1);
});

// 6. MCP Server JSON-RPC 2.0 end-to-end test
await test('MCP stdio server handles initialize, tools/list, and tools/call cleanly', async () => {
  const child = spawn(process.execPath, [join(PLUGIN_ROOT, 'server', 'mcp-server.mjs')], {
    env: process.env,
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  const responses = [];
  let buf = '';
  child.stdout.on('data', (d) => {
    buf += d.toString('utf-8');
    let idx;
    while ((idx = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, idx).trim();
      buf = buf.slice(idx + 1);
      if (line) responses.push(JSON.parse(line));
    }
  });

  const sendReq = (obj) => child.stdin.write(JSON.stringify(obj) + '\n');
  sendReq({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05' } });
  sendReq({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} });
  sendReq({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'context_pilot_search_archive', arguments: { query: 'JwtRotationError' } } });
  sendReq({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'context_pilot_status', arguments: { conversationId: MOCK_CID } } });
  child.stdin.end();

  await new Promise((resolve) => child.on('close', resolve));

  assert.equal(responses.length, 4);
  assert.equal(responses[0].result.serverInfo.name, 'context-pilot');
  assert.equal(responses[1].result.tools.length, 8);
  assert.ok(responses[1].result.tools.some((t) => t.name === 'context_pilot_save_task_state'));
  assert.ok(responses[2].result.content[0].text.includes('JwtRotationError'));
  assert.ok(responses[3].result.content[0].text.includes('"totalTokens": 208000'));
});

// 7. Syntax checks on Sidecar frontend & backend
await test('Syntax verification on Sidecar main.mjs, ui-helpers.js & app.js', () => {
  execFileSync(process.execPath, ['--check', join(PLUGIN_ROOT, 'sidecars', 'context_pilot', 'main.mjs')]);
  execFileSync(process.execPath, ['--check', join(PLUGIN_ROOT, 'sidecars', 'context_pilot', 'ui-helpers.js')]);
  execFileSync(process.execPath, ['--check', join(PLUGIN_ROOT, 'sidecars', 'context_pilot', 'app.js')]);
  assert.ok(existsSync(join(PLUGIN_ROOT, 'sidecars', 'context_pilot', 'sidecar.json')));
});

// 8. Robustness: ref uniqueness, retention, memory isolation
await test('Archive refs are 8-hex unique, retention prunes old rows, memory delete is session-scoped', () => {
  const refs = new Set();
  for (let i = 0; i < 300; i++) refs.add(saveArchive({ conversationId: 'conv-ref', tier: 'L0', rawContent: `line ${i}` }).ref);
  assert.equal(refs.size, 300);
  assert.ok([...refs].every((r) => /^ref#l0[0-9a-f]{8}/.test(r)));

  const old = saveArchive({ conversationId: 'conv-ref', tier: 'L1', rawContent: 'ancient-unique-token' });
  getDb().prepare('UPDATE archives SET created_at = ? WHERE ref = ?').run(Date.now() - 90 * 86400000, old.ref);
  assert.ok(pruneArchives({ maxAgeDays: 30, maxRows: 5000 }) >= 1);
  assert.equal(getArchiveByRef(old.ref), null);
  assert.equal(searchArchives('ancient-unique-token', { conversationId: 'conv-ref' }).length, 0);

  const m = addMemoryItem('conv-mem-a', { content: 'isolated invariant' });
  deleteMemoryItem(m.id, 'conv-mem-b'); // another session must not be able to delete it
  assert.equal(listMemoryItems('conv-mem-a').some((x) => x.id === m.id), true);
  deleteMemoryItem(m.id, 'conv-mem-a');
  assert.equal(listMemoryItems('conv-mem-a').some((x) => x.id === m.id), false);
});

// 9. Sidecar auto-handoff core (extracted so it is testable without the sidecar SDK)
await test('Auto-handoff core: eligibility, single-shot, no cross-session cooldown, failure lock', async () => {
  const { isAutoHandoffEligible, runAutoHandoff } = await import('../core/auto-handoff.mjs');
  const defaultCfg = loadConfig('');
  assert.equal(defaultCfg.l3Mode, 'in-session');
  const cfg = { ...defaultCfg, l3Mode: 'handoff' };
  const mk = (cid, over = {}) => ({ cfg, totalTokens: 190000, percent: 95, sessionState: getSessionState(cid), running: false, stepCount: 10, ...over });

  assert.equal(isAutoHandoffEligible(mk('ah-1', { running: true })), false);
  assert.equal(isAutoHandoffEligible(mk('ah-1', { percent: 10 })), false);
  assert.equal(isAutoHandoffEligible(mk('ah-1', { stepCount: 2 })), false);

  let calls = 0;
  const perform = async () => { calls++; return { newConversationId: 'ah-new' }; };
  const r1 = await runAutoHandoff({ cid: 'ah-1', eligibility: mk('ah-1'), totalTokens: 190000, percent: 95, perform });
  assert.equal(r1.triggered, true);
  // second call: state now handoff_done=1 -> not eligible
  const r2 = await runAutoHandoff({ cid: 'ah-1', eligibility: mk('ah-1'), totalTokens: 190000, percent: 95, perform });
  assert.equal(r2.triggered, false);
  // another session immediately after must NOT be blocked by a global cooldown
  const r3 = await runAutoHandoff({ cid: 'ah-2', eligibility: mk('ah-2'), totalTokens: 190000, percent: 95, perform });
  assert.equal(r3.triggered, true);
  assert.equal(calls, 2);

  // failure keeps the lock (ambiguous RPC must never loop)
  const r4 = await runAutoHandoff({ cid: 'ah-3', eligibility: mk('ah-3'), totalTokens: 190000, percent: 95, perform: async () => { throw new Error('boom'); } });
  assert.equal(r4.triggered, false);
  assert.equal(getSessionState('ah-3').handoff_done, 1);
});

// 10. Read Shield (hybrid compression: truncate before entering context)
await test('Read Shield truncates oversized reads via PreToolUse overwrite, spares small ranges/binaries/disabled', async () => {
  const { planReadShield } = await import('../core/read-shield.mjs');
  const big = join(TMP_ROOT, 'big.txt');
  writeFileSync(big, Array.from({ length: 1000 }, (_, i) => `row ${i + 1}`).join('\n'), 'utf-8');

  // no range -> limited to first 400 lines
  let plan = planReadShield({ Path: big }, { maxLines: 400 });
  assert.deepEqual(plan.overwrite, { StartLine: 1, EndLine: 400 });
  assert.ok(plan.savedTokens > 0 && plan.reason.includes('1000 lines'));
  // oversized explicit range keeps its start
  plan = planReadShield({ Path: big, StartLine: 300, EndLine: 900 }, { maxLines: 400 });
  assert.deepEqual(plan.overwrite, { StartLine: 300, EndLine: 699 });
  // reasonable explicit range untouched
  assert.equal(planReadShield({ Path: big, StartLine: 10, EndLine: 200 }, { maxLines: 400 }), null);
  // missing file / binary ext / NUL bytes untouched
  assert.equal(planReadShield({ Path: join(TMP_ROOT, 'nope.txt') }), null);
  assert.equal(planReadShield({ Path: join(TMP_ROOT, 'x.png') }), null);
  const bin = join(TMP_ROOT, 'blob.dat');
  writeFileSync(bin, Buffer.concat([Buffer.from([0, 1, 2]), Buffer.from('a\n'.repeat(2000))]));
  assert.equal(planReadShield({ Path: bin }), null);

  const runShield = (cid, args) => JSON.parse(execFileSync(process.execPath, [join(PLUGIN_ROOT, 'hooks', 'pre-tool-shield.mjs')], {
    input: JSON.stringify({ conversationId: cid, toolCall: { name: 'read_file', args } }),
    env: process.env,
  }).toString().trim());

  const out = runShield('conv-read-1', { Path: big });
  assert.equal(out.decision, 'allow');
  assert.equal(out.overwrite.EndLine, 400);
  assert.ok(getSessionState('conv-read-1').total_saved_tokens > 0);

  // One-time model-facing notice via PreInvocation: fires once, then never again
  const runGuardFor = (cid) => execFileSync(process.execPath, [join(PLUGIN_ROOT, 'hooks', 'pre-invocation-guard.mjs')], {
    input: JSON.stringify({ conversationId: cid, hookEventName: 'PreInvocation', invocationNum: 1 }),
    env: process.env,
  }).toString().trim();
  const notice1 = JSON.parse(runGuardFor('conv-read-1'));
  assert.ok(notice1.injectSteps[0].systemMessage.systemMessage.includes('ReadShield'));
  assert.equal(runGuardFor('conv-read-1'), '{}');
  assert.equal(runGuardFor('conv-never-truncated'), '{}');

  // per-session opt-out
  saveConfig({ readShield: false }, { conversationId: 'conv-read-2', scope: 'session' });
  assert.equal(runShield('conv-read-2', { Path: big }).overwrite, undefined);
  // configurable threshold
  saveConfig({ readShieldMaxLines: 100 }, { conversationId: 'conv-read-3', scope: 'session' });
  assert.equal(runShield('conv-read-3', { Path: big, StartLine: 1, EndLine: 200 }).overwrite.EndLine, 100);
});

// 11. Sidecar UI behavior tests (phase badge highlighting, vibrant green running pill, surgeon filter)
await test('Sidecar UI helpers: phase highlight badges, vibrant green running pill & surgeon filtering', async () => {
  await import('../sidecars/context_pilot/ui-helpers.js');
  const ui = globalThis.ContextPilotUI;

  const presets = {
    research: { nameZh: '深度探索', nameEn: 'Research' },
    coding: { nameZh: '核心编码', nameEn: 'Coding' },
    debugging: { nameZh: '故障排查', nameEn: 'Debugging' },
    review: { nameZh: '架构评审', nameEn: 'Review' },
  };
  for (const ph of ['research', 'coding', 'debugging', 'review']) {
    const zh = ui.computePhaseBadge({ activePhase: ph, phasePresets: presets }, 'zh');
    assert.equal(zh.text, presets[ph].nameZh);
    assert.equal(zh.className, `phase-badge phase-${ph}`);
    const en = ui.computePhaseBadge({ activePhase: ph, phasePresets: presets }, 'en');
    assert.equal(en.text, presets[ph].nameEn);
  }

  const dictZh = { running: '运行中', levels: { green: '安全', yellow: 'L1 预警', orange: 'L3 临界', red: '近强压上限' } };
  // Running keeps watermark prefix AND level color (e.g. "L1 预警 · 运行中" in yellow)
  const runningYellow = ui.computeStatusPill({ running: true, level: 'yellow' }, dictZh);
  assert.equal(runningYellow.text, 'L1 预警 · 运行中');
  assert.equal(runningYellow.className, 'pill yellow');
  const runningRed = ui.computeStatusPill({ running: true, level: 'red' }, dictZh);
  assert.equal(runningRed.text, '近强压上限 · 运行中');
  assert.equal(runningRed.className, 'pill red');
  const idleRed = ui.computeStatusPill({ running: false, level: 'red' }, dictZh);
  assert.equal(idleRed.text, '近强压上限');
  assert.equal(idleRed.className, 'pill red');

  assert.equal(ui.parseCustomCeiling('320k'), 320000);
  assert.equal(ui.parseCustomCeiling('1.5M'), 1500000);
  assert.equal(ui.fmtCap(500000), '500K');
  assert.equal(ui.nextMaxTier(200000), 500000);
  assert.equal(ui.nextMaxTier(1000000), 200000);

  const blocks = [
    { id: '1', stepIndex: 10, tokens: 1200, score: 65, status: 'active', pinned: false, title: 'auth.ts', snippet: 'jwt', category: 'files' },
    { id: '2', stepIndex: 25, tokens: 8500, score: 20, status: 'masked', pinned: false, title: 'npm test', snippet: 'passed', category: 'tools' },
    { id: '3', stepIndex: 40, tokens: 3400, score: 90, status: 'active', pinned: true, title: 'invariant', snippet: 'lock', category: 'chat' },
  ];
  assert.equal(ui.filterSurgeonBlocks(blocks, { filter: 'pinned' }).length, 1);
  assert.equal(ui.filterSurgeonBlocks(blocks, { filter: 'masked' }).length, 1);
  assert.equal(ui.filterSurgeonBlocks(blocks, { query: 'jwt' }).length, 1);
  assert.deepEqual(ui.sortSurgeonBlocks(blocks, 'tokens').map((b) => b.id), ['2', '3', '1']);
  assert.deepEqual(ui.sortSurgeonBlocks(blocks, 'score').map((b) => b.id), ['2', '1', '3']);
  assert.deepEqual(ui.sortSurgeonBlocks(blocks, 'recent').map((b) => b.id), ['3', '2', '1']);

  // Handoff banner visibility: hidden when no real target exists or in-session /compact mode
  assert.equal(ui.shouldShowHandoffBanner({ config: { l3Mode: 'handoff' }, handoffNewCid: 'abc12345', handoffTargetExists: true }), true);
  assert.equal(ui.shouldShowHandoffBanner({ config: { l3Mode: 'handoff' }, handoffNewCid: 'abc12345', handoffTargetExists: false }), false);
  assert.equal(ui.shouldShowHandoffBanner({ config: { l3Mode: 'handoff' }, handoffDone: true, handoffNewCid: '' }), false);
  assert.equal(ui.shouldShowHandoffBanner({ config: { l3Mode: 'in-session' }, handoffNewCid: 'abc12345', handoffTargetExists: true }), false);

  // Over-limit actionable notice when L3 won't auto-fire
  const noticeInSession = ui.computeOverLimitNotice({ totalTokens: 350000, maxTokens: 300000, percent: 116.7, config: { l3Pct: 85, l3Mode: 'in-session', autoSilent: true, l3Enabled: true } }, 'zh');
  assert.equal(noticeInSession?.reason, 'in-session');
  assert.equal(noticeInSession?.action, 'copy-compact');
  const noticeLocked = ui.computeOverLimitNotice({ totalTokens: 350000, maxTokens: 300000, percent: 116.7, handoffDone: true, config: { l3Pct: 85, l3Mode: 'handoff', autoSilent: true, l3Enabled: true } }, 'zh');
  assert.equal(noticeLocked?.reason, 'locked');
  assert.equal(noticeLocked?.action, 'handoff');
  assert.equal(ui.computeOverLimitNotice({ totalTokens: 100000, maxTokens: 300000, percent: 33.3, config: { l3Pct: 85, l3Mode: 'in-session' } }, 'zh'), null);
});

// 12. Security boundary (session-scoped archive ref), expanded L0 shield, BPE token estimator & loopback-free L3
await test('Archive ref session isolation, expanded L0 search/list shield, view_file, BPE tokens & loopback-free L3', async () => {
  // Security: session A archive cannot be read with session B conversationId, while global is readable
  const aRef = saveArchive({ conversationId: 'conv-sec-a', tier: 'L0', title: 'secret-a', rawContent: 'alpha secret' }).ref;
  const gRef = saveArchive({ conversationId: 'global', tier: 'L0', title: 'shared', rawContent: 'global shared' }).ref;
  assert.ok(getArchiveByRef(aRef, { conversationId: 'conv-sec-a' }));
  assert.equal(getArchiveByRef(aRef, { conversationId: 'conv-sec-b' }), null);
  assert.ok(getArchiveByRef(gRef, { conversationId: 'conv-sec-b' }));

  // Expanded L0 commands: rg / grep / find / tree / Get-ChildItem / docker logs / kubectl logs
  for (const cmd of ['rg TODO src/', 'grep -rn foo .', 'find . -name *.ts', 'tree src', 'Get-ChildItem -Recurse', 'docker logs web', 'kubectl logs pod-1']) {
    assert.equal(shouldShieldCommand(cmd), true, `should shield: ${cmd}`);
  }
  const bigSearch = Array.from({ length: 120 }, (_, i) => `src/mod_${i % 6}.ts:${i + 1}: const token_${i} = handleRequest(${i});`).join('\n');
  const compSearch = compressCommandOutput('rg handleRequest src/', bigSearch, { minBytes: 500 });
  assert.equal(compSearch.compressed, true);
  assert.equal(compSearch.kind, 'search-list');
  assert.ok(compSearch.output.includes('Search/List Summary: 120 lines'));

  // view_file (AbsolutePath) works in Read Shield
  const { planReadShield } = await import('../core/read-shield.mjs');
  const big2 = join(TMP_ROOT, 'big-view.txt');
  writeFileSync(big2, Array.from({ length: 600 }, (_, i) => `v ${i}`).join('\n'), 'utf-8');
  const vp = planReadShield({ AbsolutePath: big2 }, { maxLines: 400 });
  assert.deepEqual(vp.overwrite, { StartLine: 1, EndLine: 400 });

  // BPE-aware token estimator: JSON punctuation denser than indented whitespace
  const jsonDense = '{"a":1,"b":[2,3,4],"c":{"d":true,"e":false}}'.repeat(10);
  const spacesSameLen = ' '.repeat(jsonDense.length);
  assert.ok(estimateTokens(jsonDense) > estimateTokens(spacesSameLen) * 2);
  const zhSample = '动态上下文压缩与水位仪测试文本';
  assert.ok(estimateTokens(zhSample) >= 8 && estimateTokens(zhSample) <= 16);

  // Loopback-free L3 PreInvocation verification (in-session mode + no-LS-RPC warning mode)
  const l3Cid = 'conv-l3-noloop';
  saveConfig({ maxTokens: 200000, l3Pct: 80, l3Mode: 'in-session' }, { conversationId: l3Cid, scope: 'session' });
  const l3Out = JSON.parse(execFileSync(process.execPath, [join(PLUGIN_ROOT, 'hooks', 'pre-invocation-guard.mjs')], {
    input: JSON.stringify({ conversationId: l3Cid, transcriptPath: MOCK_TRANSCRIPT, hookEventName: 'PreInvocation', invocationNum: 8 }),
    env: process.env,
  }).toString().trim());
  assert.ok(l3Out.injectSteps[0].systemMessage.metadata.user_markdown.includes('/compact'));
  // in-session mode records l3_warned_at (one-shot) WITHOUT consuming handoff_done so switching to handoff later works
  assert.equal(getSessionState(l3Cid).handoff_done, 0);
  assert.ok(getSessionState(l3Cid).l3_warned_at > 0);
  const l3Out2 = JSON.parse(execFileSync(process.execPath, [join(PLUGIN_ROOT, 'hooks', 'pre-invocation-guard.mjs')], {
    input: JSON.stringify({ conversationId: l3Cid, transcriptPath: MOCK_TRANSCRIPT, hookEventName: 'PreInvocation', invocationNum: 9 }),
    env: process.env,
  }).toString().trim());
  assert.equal(l3Out2.injectSteps, undefined);
});

// 13. v1.4.0: Atomic FS, Native DB protobuf + compaction awareness, Pricing, Model limits, Cache anomaly & Sparkline
await test('v1.4.0: atomic FS, native DB protobuf & /compact awareness, pricing, model limits, cache anomaly & sparkline', async () => {
  const { atomicWriteJson } = await import('../core/atomic-fs.mjs');
  const { estimateSessionPricing } = await import('../core/pricing.mjs');
  const { checkCeilingAgainstModel } = await import('../core/model-limits.mjs');
  const { detectCacheAnomaly } = await import('../core/telemetry.mjs');
  const { readNativeConversationDb, apportionCounts } = await import('../core/native-db.mjs');
  const { DatabaseSync } = await import('node:sqlite');
  const { readdirSync, mkdirSync } = await import('node:fs');

  // 1) Atomic write leaves no stray .tmp files
  const atomicDir = join(TMP_ROOT, 'atomic');
  const atomicPath = join(atomicDir, 'cfg.json');
  atomicWriteJson(atomicPath, { ok: true, v: 1 });
  atomicWriteJson(atomicPath, { ok: true, v: 2 });
  assert.deepEqual(readdirSync(atomicDir), ['cfg.json']);

  // 2) Largest-remainder apportionment preserves exact sum
  const app = apportionCounts([1, 1, 1], 100);
  assert.equal(app.reduce((a, b) => a + b, 0), 100);

  // 3) Synthetic native conversations/<cid>.db with protobuf gen_metadata + /compact checkpoint step
  const convDir = join(TMP_ROOT, 'conversations');
  mkdirSync(convDir, { recursive: true });
  process.env.CONTEXT_PILOT_CONVERSATIONS_DIR = convDir;
  const encVarint = (n) => {
    const out = [];
    let v = BigInt(n);
    while (v >= 0x80n) { out.push(Number((v & 0x7fn) | 0x80n)); v >>= 7n; }
    out.push(Number(v));
    return Buffer.from(out);
  };
  const pbVarint = (field, val) => Buffer.concat([encVarint((field << 3) | 0), encVarint(val)]);
  const pbBytes = (field, buf) => Buffer.concat([encVarint((field << 3) | 2), encVarint(buf.length), buf]);
  const pbStr = (field, s) => pbBytes(field, Buffer.from(s, 'utf-8'));

  const usageMsg = Buffer.concat([pbVarint(2, 20000), pbVarint(3, 1200), pbVarint(5, 160000)]);
  const durStream = Buffer.concat([pbVarint(1, 10), pbVarint(2, 0)]); // 10s -> 120 tok/s
  const grpSys = Buffer.concat([pbStr(1, 'System Prompt'), pbVarint(4, 15000)]);
  const grpChat = Buffer.concat([pbStr(1, 'Chat Messages'), pbVarint(4, 165000)]);
  const breakdown = Buffer.concat([pbBytes(1, grpSys), pbBytes(1, grpChat)]);
  const ctxMeta = Buffer.concat([pbVarint(1, 180000), pbBytes(3, breakdown), pbVarint(4, 1000000)]);
  const startMeta = pbBytes(10, ctxMeta);
  const chatMeta = Buffer.concat([pbVarint(3, 1533), pbBytes(4, usageMsg), pbBytes(9, startMeta), pbBytes(12, durStream), pbStr(21, 'gemini-4-neon-medium')]);
  const genBlob = Buffer.concat([pbBytes(1, chatMeta), pbVarint(2, 5)]);
  const cpPayload = pbBytes(30, pbStr(5, 'Compacted summary of previous debugging turns.'));

  const ndb = new DatabaseSync(join(convDir, 'conv-native-1.db'));
  ndb.exec('CREATE TABLE gen_metadata (idx INTEGER PRIMARY KEY, data BLOB); CREATE TABLE steps (idx INTEGER PRIMARY KEY, step_type INTEGER, status INTEGER, metadata BLOB, step_payload BLOB);');
  ndb.prepare('INSERT INTO gen_metadata (idx, data) VALUES (?, ?)').run(0, genBlob);
  ndb.prepare('INSERT INTO steps (idx, step_type, status, metadata, step_payload) VALUES (?, ?, ?, ?, ?)').run(6, 23, 3, Buffer.alloc(0), cpPayload);
  ndb.close();

  const native = readNativeConversationDb('conv-native-1');
  assert.ok(native);
  assert.equal(native.reportedMaxTokens, 1000000);
  assert.equal(native.compactionCount, 1);
  assert.equal(native.compactedPending, true);
  assert.ok(native.effectiveTotalTokens < 180000);
  assert.equal(native.latestTurn.tps, 120);
  assert.ok(native.nativeCategories.system > 0);

  // 4) Pricing & KV-Cache savings (including >200K 2x multiplier)
  const pr = estimateSessionPricing([
    { model: 'gemini-4-neon-medium', inputTokens: 10000, cacheReadTokens: 100000, outputTokens: 2000 },
    { model: 'gemini-4-neon-medium', inputTokens: 20000, cacheReadTokens: 210000, outputTokens: 2000 }, // >200K -> 2x
  ], { currency: 'USD' });
  assert.equal(pr.over200kTurns, 1);
  assert.ok(pr.totalCostUsd > 0 && pr.cacheSavingsUsd > 0);
  assert.ok(pr.totalCostText.startsWith('$'));

  // 5) Model physical ceiling check
  const claudeOver = checkCeilingAgainstModel(1000000, { modelName: 'claude-sonnet-5-5' });
  assert.equal(claudeOver.hardLimit, 200000);
  assert.equal(claudeOver.exceedsHardLimit, true);
  const geminiOk = checkCeilingAgainstModel(500000, { modelName: 'gemini-4-neon' });
  assert.equal(geminiOk.exceedsHardLimit, false);

  // 6) Short-interval KV-Cache anomaly detection (ignores long TTL gap & post-compaction)
  const baseTs = Date.now();
  const anom = detectCacheAnomaly([
    { stepIndex: 1, totalTokens: 60000, cacheRatio: 92, timestampMs: baseTs },
    { stepIndex: 2, totalTokens: 65000, cacheRatio: 18, timestampMs: baseTs + 30000 },
  ]);
  assert.equal(anom.detected, true);
  assert.equal(anom.latest.dropPct, 74);

  const ttlExpired = detectCacheAnomaly([
    { stepIndex: 1, totalTokens: 60000, cacheRatio: 92, timestampMs: baseTs },
    { stepIndex: 2, totalTokens: 65000, cacheRatio: 18, timestampMs: baseTs + 10 * 60 * 1000 },
  ]);
  assert.equal(ttlExpired.detected, false);

  // 7) Sparkline SVG helper
  const ui = globalThis.ContextPilotUI;
  const svg = ui.buildSparklineSvg([
    { totalTokens: 40000, cacheReadTokens: 30000 },
    { totalTokens: 120000, cacheReadTokens: 100000 },
  ], 200000);
  assert.ok(svg.startsWith('<svg') && svg.includes('<polyline') && svg.includes('stroke-dasharray'));
});

// 14. v1.5.0: Exact 6-way native breakdown, Top Hogs, Duplicate-read pre-shield, Branch handoff & Usage summary
await test('v1.5.0: 6-way native breakdown, top hogs, duplicate-read pre-shield, branch handoff & usage summary', async () => {
  const { reconcileNativeBreakdown } = await import('../core/telemetry.mjs');
  const { planDuplicateReadShield } = await import('../core/read-shield.mjs');
  const { getLocalUsageSummary } = await import('../core/usage-summary.mjs');
  const { createHash } = await import('node:crypto');

  // 1) Reconcile native stepTokens with transcript block categories -> files/tools/chat/system/mcp separated accurately
  const mockAnalysis = {
    blocks: [
      { id: 's0', stepIndex: 0, category: 'chat', title: '用户指令', tokens: 200, immutable: false, pinned: false, status: 'active' },
      { id: 's2', stepIndex: 2, category: 'files', title: 'read_file: src/big.ts', tokens: 500, immutable: false, pinned: false, status: 'active' },
      { id: 's4', stepIndex: 4, category: 'tools', title: 'run_command: npm test', tokens: 300, immutable: false, pinned: false, status: 'active' },
    ],
    allStepCategories: { 1: 'files', 2: 'files', 4: 'tools' },
    categories: { system: 1000, mcp: 1000, chat: 200, files: 500, tools: 300, pinned: 0 },
  };
  const mockUsage = {
    totalTokens: 48000,
    nativeBaseOverhead: { system: 5000, mcp: 12000, other: 500 },
    stepTokens: [
      { stepIndex: 0, kind: 'USER_INPUT', tokens: 1200 },
      { stepIndex: 1, kind: 'GENERIC', tokens: 1000 }, // earlier step outside blocks -> resolved via allStepCategories as files
      { stepIndex: 2, kind: 'GENERIC', tokens: 18000 },
      { stepIndex: 4, kind: 'GENERIC', tokens: 9000 },
      { stepIndex: 5, kind: 'SYSTEM_MESSAGE', tokens: 400 },
      { stepIndex: 99, kind: 'CHECKPOINT', tokens: 600 },
    ],
  };
  const rec = reconcileNativeBreakdown(mockAnalysis, mockUsage);
  assert.equal(rec.categories.system, 5400);
  assert.equal(rec.categories.mcp, 12000);
  assert.equal(rec.categories.summary, 600);
  assert.equal(rec.categories.chat, 1200);
  assert.equal(rec.categories.files, 19000);
  assert.equal(rec.categories.tools, 9000);
  assert.equal(rec.categories.other, 800); // 500 base other + 300 residual = 800 (sum == 48000)
  assert.equal(rec.topHogs[0].title, 'read_file: src/big.ts');
  assert.equal(rec.topHogs[0].tokens, 18000);

  // 2) Duplicate full-read pre-shield clamps unchanged re-reads to 30 lines, spares ranged reads & modified files
  const dupFile = join(TMP_ROOT, 'dup-target.ts');
  const dupContent = Array.from({ length: 180 }, (_, i) => `export const line_${i} = ${i};`).join('\n');
  writeFileSync(dupFile, dupContent, 'utf-8');
  const sha = createHash('sha256').update(Buffer.from(dupContent, 'utf-8')).digest('hex');
  recordFileRead('conv-dup-pre', dupFile, sha, Buffer.byteLength(dupContent), 1);

  const dupPlan = planDuplicateReadShield('conv-dup-pre', { Path: dupFile });
  assert.ok(dupPlan);
  assert.deepEqual(dupPlan.overwrite, { StartLine: 1, EndLine: 30 });
  assert.ok(dupPlan.savedTokens > 0);
  // Explicit range untouched
  assert.equal(planDuplicateReadShield('conv-dup-pre', { Path: dupFile, StartLine: 40, EndLine: 90 }), null);
  // Modified file untouched
  writeFileSync(dupFile, dupContent + '\nexport const changed = true;\n', 'utf-8');
  assert.equal(planDuplicateReadShield('conv-dup-pre', { Path: dupFile }), null);

  // 3) Branch handoff brief includes custom focusGoal
  const branchBrief = buildHandoffBrief(MOCK_CID, 'Auth Work', mockAnalysis, 'debugging', 'zh', 200000, { focusGoal: '只聚焦修登录超时' });
  assert.ok(branchBrief.includes('本次分支聚焦目标'));
  assert.ok(branchBrief.includes('只聚焦修登录超时'));

  // 4) Local usage summary aggregates synthetic conv-native-1.db from test #13
  const summary = getLocalUsageSummary({ currency: 'CNY', cacheTtlMs: 0 });
  assert.ok(summary.week.sessions >= 1);
  assert.ok(summary.week.turns >= 1);
  assert.ok(summary.week.totalCostText.startsWith('¥'));
});

await test('L0 & L3 hardening: expanded shields, JSON summary, path-normalized dedup, compactedPending guard & memory/model inheritance', async () => {
  const { planDuplicateReadShield } = await import('../core/read-shield.mjs');
  const { isAutoHandoffEligible } = await import('../core/auto-handoff.mjs');
  const { createHash } = await import('node:crypto');

  // 1) Expanded L0 command shield patterns + JSON dump summarizer
  assert.equal(shouldShieldCommand('git -C ./repo diff HEAD~1'), true);
  assert.equal(shouldShieldCommand('Get-Content ./server.log'), true);
  assert.equal(shouldShieldCommand('curl https://api.example.com/items'), true);
  assert.equal(shouldShieldCommand('gh pr diff 42'), true);
  assert.equal(shouldShieldCommand('node test/run-tests.mjs'), true);
  const bigJson = JSON.stringify(Array.from({ length: 120 }, (_, i) => ({ id: i, name: `item-${i}`, payload: 'x'.repeat(40) })));
  const jRes = compressCommandOutput('curl https://api.example.com/items', bigJson, { minBytes: 500 });
  assert.equal(jRes.compressed, true);
  assert.ok(jRes.output.includes('JSON Array Summary: 120 items'));

  // 2) Dedup shield: normalized path lookup + huge line-1 range clamp vs small range spare
  const f = join(TMP_ROOT, 'CaseMixedFile.js');
  const body = Array.from({ length: 320 }, (_, i) => `const v${i} = ${i};`).join('\n');
  writeFileSync(f, body, 'utf-8');
  const sha = createHash('sha256').update(Buffer.from(body, 'utf-8')).digest('hex');
  const variantPath = process.platform === 'win32' ? f.toLowerCase() : `${TMP_ROOT}/./CaseMixedFile.js`;
  recordFileRead('conv-l0-hard', variantPath, sha, Buffer.byteLength(body), 1);
  // Query with original canonical path (verifies case-insensitive dedup on Windows & normalized path on POSIX)
  const hitFull = planDuplicateReadShield('conv-l0-hard', { Path: f });
  assert.ok(hitFull);
  assert.deepEqual(hitFull.overwrite, { StartLine: 1, EndLine: 30 });
  // Huge StartLine=1 range (>=250 lines) also clamped
  const hitHugeRange = planDuplicateReadShield('conv-l0-hard', { Path: f, StartLine: 1, EndLine: 320 });
  assert.ok(hitHugeRange);
  // Small targeted range (<250 lines) and mid-file range untouched
  assert.equal(planDuplicateReadShield('conv-l0-hard', { Path: f, StartLine: 1, EndLine: 80 }), null);
  assert.equal(planDuplicateReadShield('conv-l0-hard', { Path: f, StartLine: 100, EndLine: 320 }), null);

  // 3) L3 compactedPending prevents misfire right after /compact
  const baseElig = {
    cfg: { autoSilent: true, l3Enabled: true, l3Mode: 'handoff', l3Pct: 80 },
    totalTokens: 170000,
    percent: 85,
    sessionState: { handoff_done: 0 },
    running: false,
    stepCount: 10,
  };
  assert.equal(isAutoHandoffEligible({ ...baseElig, compactedPending: false }), true);
  assert.equal(isAutoHandoffEligible({ ...baseElig, compactedPending: true }), false);

  // 4) Model tier resolution & cross-session memory vault inheritance
  assert.equal(resolveHandoffModel('gemini-2.5-flash-lite'), 'flash_lite');
  assert.equal(resolveHandoffModel('gemini-3-flash'), 'flash');
  assert.equal(resolveHandoffModel('gemini-3.1-pro-high'), 'pro');
  assert.equal(resolveHandoffModel('claude-opus-4-6'), 'pro');
  assert.equal(resolveHandoffModel(''), 'pro');

  addMemoryItem('conv-parent-mem', { kind: 'decision', tag: 'arch', content: 'Always keep zero npm deps' });
  addMemoryItem('conv-parent-mem', { kind: 'constraint', tag: 'ui', content: 'Language toggle stays rightmost' });
  const copied1 = inheritSessionMemory('conv-parent-mem', 'conv-child-mem');
  assert.equal(copied1, 2);
  // Idempotent on second call
  const copied2 = inheritSessionMemory('conv-parent-mem', 'conv-child-mem');
  assert.equal(copied2, 0);
  const childMem = listMemoryItems('conv-child-mem', 10);
  assert.ok(childMem.some((m) => m.content === 'Always keep zero npm deps'));
});

// 22. Security, FTS5, Config Whitelist, Small-Session Telemetry & MCP Robustness Audit
await test('Audit regression: config whitelist/clamp, FTS5 hyphen/LIKE escape, small-session scale, shell guard & MCP errors', async () => {
  const { saveConfig, loadConfig } = await import('../core/config.mjs');
  const { shouldShieldCommand } = await import('../core/filter.mjs');
  const { getCheckpointPath } = await import('../core/paths.mjs');
  const { analyzeTranscript } = await import('../core/telemetry.mjs');
  const { saveArchive, searchArchives, getArchiveByRef } = await import('../core/archive.mjs');

  // 1) Config whitelist blocks arbitrary keys & clamp enforces l1 < l2 < l3 even on NaN
  saveConfig({ l1Pct: 75, l2Pct: 'not-a-num', l3Pct: 'bad', hysteresisStepPct: 'abc', evilKey: 123 }, { conversationId: 'conv-audit-cfg', scope: 'session' });
  const auditCfg = loadConfig('conv-audit-cfg');
  assert.equal(auditCfg.evilKey, undefined);
  assert.ok(auditCfg.l2Pct >= auditCfg.l1Pct + 5, `l2Pct (${auditCfg.l2Pct}) must be >= l1Pct+5`);
  assert.ok(auditCfg.l3Pct >= auditCfg.l2Pct + 4, `l3Pct (${auditCfg.l3Pct}) must be >= l2Pct+4`);
  assert.ok(Number.isFinite(auditCfg.hysteresisStepPct) && auditCfg.hysteresisStepPct >= 2);

  // 2) FTS5 hyphenated/colon search & LIKE wildcard escaping + out-of-range getArchiveByRef
  const arch = saveArchive({
    conversationId: 'conv-audit-fts',
    tier: 'L0',
    title: 'pre-tool-shield.mjs:42',
    rawContent: 'line1 pre-tool-shield check\nline2 normal text\n',
    keptText: 'summary',
  });
  const hitHyphen = searchArchives('pre-tool-shield', { conversationId: 'conv-audit-fts' });
  assert.ok(hitHyphen.some((r) => r.ref === arch.ref), 'hyphenated FTS5 query should match');
  const hitWildcard = searchArchives('%_%', { conversationId: 'conv-audit-fts' });
  assert.equal(hitWildcard.length, 0, 'raw LIKE wildcards must be escaped');
  const clampedSlice = getArchiveByRef(arch.ref, { startLine: 9999, endLine: 10050, conversationId: 'conv-audit-fts' });
  assert.ok(clampedSlice && clampedSlice.startLine <= clampedSlice.endLine);

  // 3) getCheckpointPath with punctuation-only cid falls back to default.md
  assert.ok(getCheckpointPath('...///').endsWith('default.md'));

  // 4) UNSAFE_SHELL_RE rejects subexpression $(...) and CR \r
  assert.equal(shouldShieldCommand('git status $(whoami)'), false);
  assert.equal(shouldShieldCommand('git status\rwhoami'), false);

  // 5) analyzeTranscript with small totalTokensHint (< 6000) never produces negative scale or inflated system overhead
  const smallAnalysis = analyzeTranscript('conv-small-hint', { explicitPath: MOCK_TRANSCRIPT, totalTokensHint: 2500 });
  assert.ok(smallAnalysis.categories.system + smallAnalysis.categories.mcp <= 2500);
  assert.ok(smallAnalysis.blocks.every((b) => b.tokens >= 0));

  // 6) MCP server handles invalid JSON (-32700), non-object JSON (-32600), and empty pin_memory cleanly
  const mcpIn = [
    '{broken json',
    'null',
    JSON.stringify({ jsonrpc: '2.0', id: 99, method: 'tools/call', params: { name: 'context_pilot_pin_memory', arguments: { content: '   ' } } }),
  ].join('\n') + '\n';
  const mcpOut = execFileSync(process.execPath, [join(PLUGIN_ROOT, 'server', 'mcp-server.mjs')], {
    input: mcpIn,
    env: process.env,
  }).toString().trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(mcpOut[0].error.code, -32700);
  assert.equal(mcpOut[1].error.code, -32600);
  assert.equal(mcpOut[2].result.isError, true);

  // 7) 7-day daily usage summary & 3-mode dual-axis SVG chart builder
  const { getLocalUsageSummary } = await import('../core/usage-summary.mjs');
  const uiMod = await import('../sidecars/context_pilot/ui-helpers.js');
  const uiHelpers = uiMod.default || globalThis.ContextPilotUI;
  const summary = getLocalUsageSummary({ currency: 'CNY', cacheTtlMs: 0, warnThreshold: 160000 });
  assert.equal(summary.days.length, 7);
  assert.ok(summary.prev6 && typeof summary.prev6.energyPerTurnK === 'number');
  assert.ok(summary.today && typeof summary.today.energyPerTurnK === 'number');
  for (const mode of ['energy', 'cost', 'watermark']) {
    const chart = uiHelpers.buildUsageChartSvg(summary.days, { mode, lang: 'zh', currency: 'CNY', warnThreshold: 160000 });
    assert.ok(chart && chart.svg.includes('<svg') && chart.svg.includes('uc-hit'));
  }
});

// 23. Scheme A/B/C stacked charts & pure-observation A/B baseline bypass
await test('Scheme A/B/C stacked charts & pure-observation A/B baseline bypass', async () => {
  const { getLocalUsageSummary, invalidateUsageSummaryCache } = await import('../core/usage-summary.mjs');
  const uiMod = await import('../sidecars/context_pilot/ui-helpers.js');
  const uiHelpers = uiMod.default || globalThis.ContextPilotUI;

  // 1) Pure-observation baseline session bypasses PreToolUse shield completely
  const baseCid = 'conv-ab-baseline-test';
  saveConfig({ benchmarkRole: 'baseline', l0Enabled: true }, { conversationId: baseCid, scope: 'session' });
  assert.equal(loadConfig(baseCid).benchmarkRole, 'baseline');
  const hookOut = execFileSync(process.execPath, [join(PLUGIN_ROOT, 'hooks', 'pre-tool-shield.mjs')], {
    input: JSON.stringify({ conversationId: baseCid, toolCall: { name: 'run_command', args: { CommandLine: 'npm test' } } }),
    env: process.env,
  }).toString().trim();
  const parsedHook = JSON.parse(hookOut);
  assert.equal(parsedHook.decision, 'allow');
  assert.equal(parsedHook.overwrite, undefined);

  // 2) Usage summary exposes Scheme B (sessionBreakdown), Scheme A (tokenMix) & Scheme C (abSummary)
  invalidateUsageSummaryCache();
  const summary = getLocalUsageSummary({ currency: 'CNY', cacheTtlMs: 0, warnThreshold: 160000 });
  assert.ok(Array.isArray(summary.days) && summary.days.length === 7);
  assert.ok(summary.days.every((d) => Array.isArray(d.sessionBreakdown) && d.tokenMix && typeof d.tokenMix.cacheEqPct === 'number'));
  assert.ok(summary.abSummary && Array.isArray(summary.abSummary.sessions));
  assert.ok(summary.abSummary.autoGroups?.baseline?.categories?.pcts);
  assert.ok(summary.abSummary.autoGroups?.shielded?.categories?.pcts);

  // 3) Stacked SVG builders for Tab 1 (Scheme C A/B), Tab 2 (Scheme B), Tab 3 (Scheme A)
  const cCost = uiHelpers.buildUsageChartSvg(summary.days, { mode: 'cost', lang: 'zh', currency: 'CNY' });
  assert.ok(cCost && Array.isArray(cCost.legendItems) && cCost.legendItems.length === 5);
  const cWm = uiHelpers.buildUsageChartSvg(summary.days, { mode: 'watermark', lang: 'zh', currency: 'CNY', warnThreshold: 160000 });
  assert.ok(cWm && Array.isArray(cWm.legendItems) && cWm.legendItems.length === 4);

  const abSvg = uiHelpers.buildAbComparisonSvg(
    { avgContextK: 160, energyPerTurnK: 50, costPerTurnUsd: 0.2, categories: { pcts: { system: 10, chat: 20, files: 30, tools: 40 } } },
    { avgContextK: 80, energyPerTurnK: 25, costPerTurnUsd: 0.1, categories: { pcts: { system: 20, chat: 50, files: 15, tools: 15 } } },
    { lang: 'zh' }
  );
  assert.ok(abSvg && abSvg.svg.includes('<svg') && abSvg.legendItems.length === 4);
  assert.equal(abSvg.deltas.ctxPct, -50);
  assert.equal(abSvg.deltas.energyPct, -50);
  assert.equal(abSvg.deltas.costPct, -50);
  assert.equal(abSvg.deltas.noiseDiffPts, -40);
});

await test('v1.7.0: KV-Cache shatter stop-loss, idle TTL risk & cross-model handoff target', async () => {
  const { detectCacheAnomaly, detectCacheTtlRisk } = await import('../core/telemetry.mjs');
  const { resolveHandoffModel } = await import('../core/policy-engine.mjs');

  // 1) High-context cache drop -> stopLossRecommended = true
  const dropHigh = detectCacheAnomaly([
    { stepIndex: 10, totalTokens: 96000, cacheRatio: 88, timestampMs: 1_000_000, model: 'gemini-2.5-pro' },
    { stepIndex: 11, totalTokens: 102000, cacheRatio: 18, timestampMs: 1_060_000, model: 'gemini-2.5-pro' },
  ]);
  assert.equal(dropHigh.detected, true);
  assert.equal(dropHigh.reason, 'cache_drop');
  assert.equal(dropHigh.stopLossRecommended, true);

  // 2) Low-context cache drop -> detected but stopLossRecommended = false
  const dropLow = detectCacheAnomaly([
    { stepIndex: 2, totalTokens: 28000, cacheRatio: 80, timestampMs: 1_000_000, model: 'gemini-2.5-pro' },
    { stepIndex: 3, totalTokens: 32000, cacheRatio: 20, timestampMs: 1_050_000, model: 'gemini-2.5-pro' },
  ]);
  assert.equal(dropLow.detected, true);
  assert.equal(dropLow.stopLossRecommended, false);

  // 3) Mid-session model switch -> reason = 'model_switch' even past normal maxGapMs
  const switched = detectCacheAnomaly([
    { stepIndex: 8, totalTokens: 120000, cacheRatio: 90, timestampMs: 1_000_000, model: 'gemini-2.5-pro' },
    { stepIndex: 9, totalTokens: 124000, cacheRatio: 5, timestampMs: 1_700_000, model: 'gemini-2.5-flash' },
  ]);
  assert.equal(switched.detected, true);
  assert.equal(switched.reason, 'model_switch');
  assert.equal(switched.stopLossRecommended, true);

  // 4) Idle TTL risk tiers
  assert.equal(detectCacheTtlRisk({ totalTokens: 120000, idleSec: 600, running: true }).atRisk, false);
  assert.equal(detectCacheTtlRisk({ totalTokens: 60000, idleSec: 600, running: false }).atRisk, false);
  assert.equal(detectCacheTtlRisk({ totalTokens: 120000, idleSec: 120, running: false }).atRisk, false);
  const ttlWarn = detectCacheTtlRisk({ totalTokens: 115000, idleSec: 360, running: false });
  assert.equal(ttlWarn.atRisk, true);
  assert.equal(ttlWarn.severity, 'warn');
  assert.equal(ttlWarn.idleMin, 6);
  const ttlHigh = detectCacheTtlRisk({ totalTokens: 170000, idleSec: 660, running: false });
  assert.equal(ttlHigh.atRisk, true);
  assert.equal(ttlHigh.severity, 'high');

  // 5) Cross-model handoff target resolution
  assert.equal(resolveHandoffModel('pro'), 'pro');
  assert.equal(resolveHandoffModel('flash'), 'flash');
  assert.equal(resolveHandoffModel('flash_lite'), 'flash_lite');
});

await test('Safe-Boundary Handoff (Soft Wrap-up -> Stop Hook), Task State & Auto-Relay cap', async () => {
  const relayCid = 'conv-safe-relay-1';
  const relayDir = join(TEST_BRAIN_DIR, relayCid, '.system_generated', 'logs');
  execFileSync(process.execPath, ['-e', `import('node:fs').then(fs => fs.mkdirSync(${JSON.stringify(relayDir)}, { recursive: true }))`]);
  const relayTp = join(relayDir, 'transcript.jsonl');

  // 166K / 200K = 83% (between soft ceiling 80% and hard breaker 88%)
  const rows = [
    JSON.stringify({ step_index: 0, source: 'USER_EXPLICIT', type: 'USER_INPUT', content: '<USER_REQUEST>Implement multi-step migration</USER_REQUEST>' }),
    JSON.stringify({ step_index: 1, source: 'MODEL', type: 'PLANNER_RESPONSE', model: 'gemini-4-neon-high', input_tokens: 16000, cache_read_tokens: 150000, output_tokens: 400, tool_calls: [{ name: 'edit_file', args: { Path: 'src/migrate.ts' } }] }),
    JSON.stringify({ step_index: 2, source: 'MODEL', type: 'GENERIC', content: 'Edited src/migrate.ts' }),
    JSON.stringify({ step_index: 3, source: 'USER_EXPLICIT', type: 'USER_INPUT', content: '<USER_REQUEST>Continue step 2</USER_REQUEST>' }),
    JSON.stringify({ step_index: 4, source: 'USER_EXPLICIT', type: 'USER_INPUT', content: '<USER_REQUEST>Continue step 3</USER_REQUEST>' }),
    JSON.stringify({ step_index: 5, source: 'USER_EXPLICIT', type: 'USER_INPUT', content: '<USER_REQUEST>Continue step 4</USER_REQUEST>' }),
    JSON.stringify({ step_index: 6, source: 'MODEL', type: 'PLANNER_RESPONSE', model: 'gemini-4-neon-high', input_tokens: 16000, cache_read_tokens: 150000, output_tokens: 400, content: 'Step 4 done, moving to step 5.', tool_calls: [] }),
  ];
  writeFileSync(relayTp, rows.join('\n') + '\n', 'utf-8');

  // Save structured task state & verify retrieval
  saveTaskState(relayCid, {
    goal: 'Complete database schema migration',
    completed: ['Add v2 tables', 'Migrate user rows'],
    remaining: ['Run integrity verifier', 'Update API handlers'],
    verification: 'npm test (pending)',
  });
  const ts = getTaskState(relayCid);
  assert.equal(ts.goal, 'Complete database schema migration');
  assert.equal(ts.remaining.length, 2);

  // Verify Auto-Relay brief & safety cap fallback
  const analysis = analyzeTranscript(relayCid, { explicitTranscriptPath: relayTp, totalTokensHint: 166000 });
  const relayBrief = buildHandoffBrief(relayCid, 'Migration Task', analysis, 'coding', 'zh', 200000, {
    autoRelay: true,
    relayDepth: 0,
    maxRelayDepth: 3,
    skipGit: true,
  });
  assert.ok(relayBrief.includes('Run integrity verifier'));
  assert.ok(relayBrief.includes('自动接力指令（第 1/3 棒）'));
  assert.ok(relayBrief.includes('不要停下来等待用户确认'));

  const cappedBrief = buildHandoffBrief(relayCid, 'Migration Task', analysis, 'coding', 'zh', 200000, {
    autoRelay: true,
    relayDepth: 3,
    maxRelayDepth: 3,
    skipGit: true,
  });
  assert.ok(cappedBrief.includes('已达到长任务自动接力安全上限（3/3 棒）'));
  assert.ok(!cappedBrief.includes('不要停下来等待用户确认'));

  // Test two-stage Soft Wrap-up (PreInvocation) -> Stop Hook Atomic Handoff via mock LS RPC
  const childLoopbackOk = await new Promise((resolve) => {
    const probe = createServer((_, res) => res.end('ok'));
    probe.listen(0, '127.0.0.1', () => {
      const child = spawn(process.execPath, ['-e', `require('net').connect(${probe.address().port},'127.0.0.1').on('connect',()=>process.exit(0)).on('error',()=>process.exit(1))`]);
      child.on('close', (code) => { probe.close(); resolve(code === 0); });
    });
  });
  if (!childLoopbackOk) {
    console.log('    (skipped Stop-hook RPC subtest: loopback networking unavailable)');
    return;
  }

  let receivedBody = null;
  const server = createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      receivedBody = JSON.parse(Buffer.concat(chunks).toString('utf-8'));
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ conversation: { id: 'relay-child-cid-777' } }));
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();

  try {
    saveConfig(
      { maxTokens: 200000, l3Pct: 80, l3Mode: 'handoff', safeBoundaryHandoff: true, hardBufferPct: 8, autoRelay: true, maxRelayDepth: 3 },
      { conversationId: relayCid, scope: 'session' }
    );

    const runScript = (scriptRel, stdinObj) => new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [join(PLUGIN_ROOT, scriptRel)], {
        env: {
          ...process.env,
          ANTIGRAVITY_LS_ADDRESS: `127.0.0.1:${port}`,
          ANTIGRAVITY_CSRF_TOKEN: 'test-csrf',
        },
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      const chunks = [];
      child.stdout.on('data', (c) => chunks.push(c));
      child.on('error', reject);
      child.on('close', () => resolve(Buffer.concat(chunks).toString('utf-8')));
      child.stdin.end(JSON.stringify(stdinObj));
    });

    // Stage 1: PreInvocation at 83% (soft ceiling) must NOT call CreateConversation; must inject Safe Wrap-up!
    const preOut = JSON.parse((await runScript('hooks/pre-invocation-guard.mjs', {
      conversationId: relayCid,
      transcriptPath: relayTp,
      hookEventName: 'PreInvocation',
    })).trim());
    assert.equal(receivedBody, null);
    assert.ok(preOut.injectSteps?.[0]?.systemMessage?.systemMessage?.includes('[ContextPilot L3 Safe Wrap-up]'));
    assert.ok(getSessionState(relayCid).l3_wrap_up_at > 0);
    assert.equal(getSessionState(relayCid).handoff_done, 0);

    // Stage 2: Stop hook fires once old turn is idle -> atomically creates relay-child-cid-777 & inherits relay state!
    const stopOut = JSON.parse((await runScript('hooks/session-lifecycle.mjs', {
      conversationId: relayCid,
      transcriptPath: relayTp,
      hookEventName: 'Stop',
    })).trim());
    assert.equal(stopOut.decision, 'stop');
    assert.ok(receivedBody && receivedBody.prompt[0].text.includes('自动接力指令（第 1/3 棒）'));
    assert.ok(receivedBody.prompt[0].text.includes('Run integrity verifier'));
    assert.equal(getSessionState(relayCid).handoff_done, 1);
    assert.equal(getSessionState(relayCid).handoff_new_cid, 'relay-child-cid-777');
    assert.equal(getSessionState('relay-child-cid-777').relay_depth, 1);
    assert.equal(getTaskState('relay-child-cid-777')?.goal, 'Complete database schema migration');
    assert.equal(loadConfig('relay-child-cid-777').autoRelay, true);
  } finally {
    server.close();
  }
});

await test('26. Ascending context ceiling cycle (500K practical cap for 512K host + future auto-expansion)', async () => {
  const { checkCeilingAgainstModel, DEFAULT_HOST_MAX_TOKENS, DEFAULT_HOST_PRACTICAL_CAP } = await import('../core/model-limits.mjs');
  const ui = globalThis.ContextPilotUI;
  assert.equal(DEFAULT_HOST_MAX_TOKENS, 512000);
  assert.equal(DEFAULT_HOST_PRACTICAL_CAP, 500000);

  // 1) Current Antigravity 512K host limit on a 1M-capable model -> practical cycle cap 500K
  const hostCapped = checkCeilingAgainstModel(1000000, { modelName: 'gemini-4-neon' });
  assert.equal(hostCapped.hardLimit, 512000);
  assert.equal(hostCapped.practicalCycleCap, 500000);
  assert.equal(hostCapped.source, 'host-cap');
  assert.equal(hostCapped.hostExpanded, false);
  assert.equal(hostCapped.exceedsHardLimit, true);
  assert.equal(hostCapped.recommendedCeiling, 500000);

  // Ascending cycle under 500K practical cap: 256K -> 500K -> 200K, 320K -> 500K -> 200K
  assert.deepEqual(ui.buildCycleTiers({ modelLimit: hostCapped }), [200000, 500000]);
  assert.equal(ui.nextMaxTier(256000, { modelLimit: hostCapped }), 500000);
  assert.equal(ui.nextMaxTier(320000, { modelLimit: hostCapped }), 500000);
  assert.equal(ui.nextMaxTier(500000, { modelLimit: hostCapped }), 200000);
  assert.equal(ui.nextMaxTier(200000, { modelLimit: hostCapped }), 500000);

  // 2) Future-proof auto-expansion: when Antigravity raises host limit to 1M (or 1MiB) in runtime telemetry
  const expanded1M = checkCeilingAgainstModel(1000000, { modelName: 'gemini-4-neon', reportedMaxTokens: 1048576 });
  assert.equal(expanded1M.source, 'runtime');
  assert.equal(expanded1M.hostExpanded, true);
  assert.equal(expanded1M.practicalCycleCap, 1000000);
  assert.equal(expanded1M.exceedsHardLimit, false);
  assert.deepEqual(ui.buildCycleTiers({ modelLimit: expanded1M }), [200000, 500000, 1000000]);
  assert.equal(ui.nextMaxTier(256000, { modelLimit: expanded1M }), 500000);
  assert.equal(ui.nextMaxTier(500000, { modelLimit: expanded1M }), 1000000);
  assert.equal(ui.nextMaxTier(1000000, { modelLimit: expanded1M }), 200000);

  // 2M future expansion automatically appends 2M tier
  const expanded2M = checkCeilingAgainstModel(1000000, { modelName: 'gemini-4-neon', reportedMaxTokens: 2000000 });
  assert.deepEqual(ui.buildCycleTiers({ modelLimit: expanded2M }), [200000, 500000, 1000000, 2000000]);
  assert.equal(ui.nextMaxTier(1000000, { modelLimit: expanded2M }), 2000000);
  assert.equal(ui.nextMaxTier(2000000, { modelLimit: expanded2M }), 200000);

  // 3) Smaller model physical limit (e.g. 400K GPT-5 or 128K model) stays within model limit
  const gpt5Lim = checkCeilingAgainstModel(256000, { modelName: 'gpt-5' });
  assert.equal(gpt5Lim.hardLimit, 400000);
  assert.equal(gpt5Lim.practicalCycleCap, 400000);
  assert.deepEqual(ui.buildCycleTiers({ modelLimit: gpt5Lim }), [200000, 400000]);
  assert.equal(ui.nextMaxTier(256000, { modelLimit: gpt5Lim }), 400000);
  assert.equal(ui.nextMaxTier(400000, { modelLimit: gpt5Lim }), 200000);

  const small128 = checkCeilingAgainstModel(256000, { modelName: 'deepseek-v3' });
  assert.deepEqual(ui.buildCycleTiers({ modelLimit: small128 }), [128000]);
  assert.equal(ui.nextMaxTier(256000, { modelLimit: small128 }), 128000);
});

await test('27. L3 handoff auto-enables autoRelay by default + Usage Guide drawer markup', async () => {
  const { readFileSync } = await import('node:fs');
  const { join } = await import('node:path');
  const guideCid = 'conv-l3-relay-default-27';

  // Default session starts in 'in-session' mode with l3Pct = 90, maxRelayDepth = 5, autoRelay = false
  const initCfg = loadConfig(guideCid);
  assert.equal(initCfg.l3Mode, 'in-session');
  assert.equal(initCfg.l3Pct, 90);
  assert.equal(initCfg.maxRelayDepth, 5);
  assert.equal(initCfg.autoRelay, false);

  // Switching to 'handoff' automatically defaults autoRelay = true
  saveConfig({ l3Mode: 'handoff' }, { conversationId: guideCid, scope: 'session' });
  const handoffCfg = loadConfig(guideCid);
  assert.equal(handoffCfg.l3Mode, 'handoff');
  assert.equal(handoffCfg.autoRelay, true);

  // User can still explicitly uncheck autoRelay while keeping handoff mode
  saveConfig({ autoRelay: false }, { conversationId: guideCid, scope: 'session' });
  const manualOffCfg = loadConfig(guideCid);
  assert.equal(manualOffCfg.l3Mode, 'handoff');
  assert.equal(manualOffCfg.autoRelay, false);

  // Verify Theme button is left of Guide button (without ? icon), and Guide is left of EN toggle
  assert.equal(initCfg.darkTheme, 'obsidian');
  saveConfig({ darkTheme: 'slate' }, { scope: 'global' });
  assert.equal(loadConfig(guideCid).darkTheme, 'slate');
  saveConfig({ darkTheme: 'obsidian' }, { scope: 'global' });

  const html = readFileSync(new URL('../sidecars/context_pilot/index.html', import.meta.url), 'utf-8');
  const themeIdx = html.indexOf('id="themeToggleBtn"');
  const helpIdx = html.indexOf('id="helpGuideBtn"');
  const langIdx = html.indexOf('id="langBtn"');
  assert.ok(themeIdx > 0 && helpIdx > themeIdx && langIdx > helpIdx, 'themeToggleBtn -> helpGuideBtn -> langBtn order');
  assert.ok(!html.includes('class="help-q"'), 'Guide button should not have ? prefix');
  assert.ok(html.includes('id="guideDrawer"'));
  assert.ok(html.includes('data-gsec="basics"'));
  assert.ok(html.includes('data-gsec="actions"'));
  assert.ok(html.includes('data-gsec="l3"'));
});

closeDb();
rmSync(TMP_ROOT, { recursive: true, force: true });
console.log(`\nAll ${passed} tests completed.`);
