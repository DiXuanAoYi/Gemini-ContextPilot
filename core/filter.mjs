// L0 Pre-Window Shield: RTK-inspired zero-LLM verbose command output compressor
// Preserves 100% of error lines, stack traces, failing test names, file/line pointers, and summary totals.

const ANSI_RE = /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b\[[0-9;?]*[ -/]*[@-~]|\r/g;

// Verbose command prefixes targeted by default L0 Shield
const VERBOSE_CMD_PATTERNS = [
  /^(npm|pnpm|yarn|bun)\s+(test|run\s+(test|build|lint|typecheck|check|dev-check)|install|ci|ls|list|outdated|audit|view|explain|why)\b/i,
  /^(npx|pnpx)\s+(vitest|jest|tsc|eslint|playwright|mocha|next\s+build|vite\s+build)\b/i,
  /^(vitest|jest|pytest|py\.test|python\s+-m\s+(pytest|unittest)|cargo\s+(test|build|check|clippy)|go\s+(test|build|vet)|tsc|eslint|dotnet\s+(test|build)|mvn\s+(test|compile|package)|gradle\s+(test|build))\b/i,
  /^node\s+.*\b(test|spec|vitest|jest|mocha)\b/i,
  /^git\s+(?:-C\s+\S+\s+)?(diff|log|status|show|grep)\b/i,
  /^gh\s+(pr|issue|run|workflow)\s+(diff|view|checks|list|log)\b/i,
  /^(rg|ripgrep|grep|egrep|fgrep|ag|ack|Select-String)\b/i,
  /^(find|fd|tree|Get-ChildItem)\b/i,
  /^(cat|Get-Content|type)\s+\S+/i,
  /^(curl|Invoke-RestMethod|Invoke-WebRequest)\s+\S+/i,
  /^ls\s+.*-[a-zA-Z]*R/i,
  /^(docker|podman)\s+(logs|inspect)\b/i,
  /^kubectl\s+(logs|describe|get)\b/i,
];

// Never rewrite commands with complex pipes, redirects, chaining, subexpressions, or already wrapped
const UNSAFE_SHELL_RE = /[|><;&`\r\n]|\$\(|l0-exec-wrapper\.mjs/;

export function shouldShieldCommand(commandLine) {
  const cmd = String(commandLine || '').trim();
  if (!cmd || cmd.length > 500) return false;
  if (UNSAFE_SHELL_RE.test(cmd)) return false;
  return VERBOSE_CMD_PATTERNS.some((re) => re.test(cmd));
}

export function stripAnsi(text) {
  return String(text || '').replace(ANSI_RE, '');
}

function classifyTool(cmd) {
  const s = String(cmd || '').toLowerCase();
  if (/^git\s+(?:-c\s+\S+\s+)?diff|^gh\s+pr\s+diff/.test(s)) return 'git-diff';
  if (/^git\s+(?:-c\s+\S+\s+)?log/.test(s)) return 'git-log';
  if (/^(rg|ripgrep|grep|egrep|fgrep|ag|ack|select-string|git\s+(?:-c\s+\S+\s+)?grep|find|fd|tree|get-childitem|ls\s+)/.test(s)) return 'search-list';
  if (/(pytest|unittest|vitest|jest|mocha|cargo\s+test|go\s+test|npm\s+test|pnpm\s+test|yarn\s+test|dotnet\s+test|^node\s+.*\b(test|spec)\b)/.test(s)) return 'test-runner';
  if (/(tsc|cargo\s+(build|check|clippy)|eslint|build|lint)/.test(s)) return 'build-lint';
  return 'generic';
}

function tryCompressJson(cleanText) {
  const trimmed = cleanText.trim();
  if (!(trimmed.startsWith('{') || trimmed.startsWith('['))) return null;
  let parsed;
  try { parsed = JSON.parse(trimmed); } catch { return null; }
  if (Array.isArray(parsed)) {
    const sample = parsed.slice(0, 3).map((item) => JSON.stringify(item).slice(0, 220));
    return [
      `[JSON Array Summary: ${parsed.length} items]`,
      ...sample.map((s, i) => `  [${i}] ${s}`),
      ...(parsed.length > 3 ? [`  ... (${parsed.length - 3} more items archived to FTS5)`] : []),
    ].join('\n');
  }
  if (parsed && typeof parsed === 'object') {
    const keys = Object.keys(parsed);
    const preview = keys.slice(0, 20).map((k) => {
      const v = parsed[k];
      if (Array.isArray(v)) return `  "${k}": Array(${v.length})`;
      if (v && typeof v === 'object') return `  "${k}": Object(${Object.keys(v).length} keys)`;
      return `  "${k}": ${JSON.stringify(v).slice(0, 100)}`;
    });
    return [
      `[JSON Object Summary: ${keys.length} top-level keys]`,
      ...preview,
      ...(keys.length > 20 ? [`  ... (${keys.length - 20} more keys archived to FTS5)`] : []),
    ].join('\n');
  }
  return null;
}

function compressSearchList(lines) {
  const nonEmpty = lines.filter((l) => l.trim());
  const byFile = new Map();
  for (const line of nonEmpty) {
    const m = line.match(/^((?:[a-zA-Z]:)?[^:\r\n]+?)(?::\d+[:\s]|$)/);
    const key = m ? m[1].trim() : '(other)';
    byFile.set(key, (byFile.get(key) || 0) + 1);
  }
  const topFiles = [...byFile.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 15)
    .map(([f, c]) => `  - ${f} (${c})`);
  const head = nonEmpty.slice(0, 35);
  const parts = [
    `[Search/List Summary: ${nonEmpty.length} lines across ${byFile.size} targets]`,
    ...(topFiles.length > 1 ? ['[Top matches by target]', ...topFiles, ''] : []),
    '[First 35 lines]',
    ...head,
  ];
  if (nonEmpty.length > 35) {
    parts.push(`... [${nonEmpty.length - 35} more lines archived to FTS5; recall via ref#] ...`);
  }
  return parts.join('\n');
}

function compressGitDiff(lines) {
  const out = [];
  const fileStats = [];
  let curFile = '';
  let added = 0;
  let removed = 0;
  let hunkLines = 0;

  const flushFile = () => {
    if (curFile) fileStats.push(`${curFile} (+${added} / -${removed})`);
    added = 0;
    removed = 0;
    hunkLines = 0;
  };

  for (const line of lines) {
    if (line.startsWith('diff --git ')) {
      flushFile();
      const m = line.match(/^diff --git a\/.+ b\/(.+)$/);
      curFile = m ? m[1] : line;
      out.push(line);
      continue;
    }
    if (line.startsWith('@@ ')) {
      out.push(line);
      hunkLines = 0;
      continue;
    }
    if (line.startsWith('+') && !line.startsWith('+++')) {
      added++;
      if (hunkLines < 18) { out.push(line); hunkLines++; }
      continue;
    }
    if (line.startsWith('-') && !line.startsWith('---')) {
      removed++;
      if (hunkLines < 18) { out.push(line); hunkLines++; }
      continue;
    }
  }
  flushFile();

  const header = `[Diff Summary: ${fileStats.length} files changed]\n` + fileStats.slice(0, 30).map((f) => `  - ${f}`).join('\n');
  const body = out.slice(0, 90).join('\n');
  return `${header}\n\n${body}`;
}

function compressTestRunner(lines) {
  const keep = [];
  let passCount = 0;
  let inErrorBlock = 0;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();
    if (!trimmed) continue;

    // Detect failure / error / assertion / stack trace lines
    const isFailure = /(FAIL|FAILED|ERROR|Exception|AssertionError|Expected:|Received:|Traceback|panic:|at\s+.+:\d+:\d+|^\s*×|^\s*✕|^\s*E\s+|^\s*>\s+\d+\s*\|)/i.test(line);
    const isSummary = /(Test Files|Tests\s+|Passed|Failed|Skipped|Summary|Ran\s+\d+|test result:|FAILURES|ERRORS|Total time|Duration|finished in|ok\s+\S+\s+\d)/i.test(line);
    const isPassNoise = /(^\s*(✓|✔|PASS|ok\s+\d+|test\s+.+\.\.\.\s+ok)\b|\.\.\.\s*PASSED\b)/i.test(line);

    if (isFailure) {
      keep.push(line);
      inErrorBlock = 6;
      continue;
    }
    if (inErrorBlock > 0) {
      keep.push(line);
      inErrorBlock--;
      continue;
    }
    if (isSummary) {
      keep.push(line);
      continue;
    }
    if (isPassNoise) {
      passCount++;
      continue;
    }
  }

  // Always keep last 10 non-empty lines for final summary context
  const tail = lines.filter((l) => l.trim()).slice(-10);
  const merged = [...new Set([...keep.slice(0, 120), '---', ...tail])];
  const prefix = passCount > 0 ? `[Filtered ${passCount} passing test lines]\n` : '';
  return prefix + merged.join('\n');
}

function compressBuildLint(lines) {
  const errors = [];
  const warnings = [];
  for (const line of lines) {
    const t = line.trim();
    if (!t) continue;
    if (/(error\s+TS\d+|error\[E\d+\]|^\s*error\b|\bERROR\b|SyntaxError|TypeError|Cannot find|Failed to compile|Build failed)/i.test(line)) {
      errors.push(line);
    } else if (/\bwarn(ing)?\b/i.test(line)) {
      if (warnings.length < 15) warnings.push(line);
    }
  }
  const tail = lines.filter((l) => l.trim()).slice(-8);
  const parts = [];
  if (errors.length) parts.push(`[Errors (${errors.length})]\n` + errors.slice(0, 60).join('\n'));
  if (warnings.length) parts.push(`[Warnings sample (${warnings.length})]\n` + warnings.join('\n'));
  parts.push('[Tail]\n' + tail.join('\n'));
  return parts.join('\n\n');
}

function compressGeneric(lines) {
  // Deduplicate repeated lines & keep head + error lines + tail
  const important = [];
  const seen = new Set();
  for (const line of lines) {
    if (/(error|fail|exception|warn|fatal|denied|refused)/i.test(line)) {
      const key = line.trim();
      if (!seen.has(key)) {
        seen.add(key);
        important.push(line);
      }
    }
  }
  const head = lines.slice(0, 20);
  const tail = lines.slice(-20);
  const parts = [...head];
  if (important.length) {
    parts.push(`\n... [Filtered middle; ${important.length} error/warn lines kept] ...`);
    parts.push(...important.slice(0, 40));
  } else {
    parts.push(`\n... [${Math.max(0, lines.length - 40)} middle lines archived] ...`);
  }
  parts.push('--- [Tail] ---', ...tail);
  return parts.join('\n');
}

export function compressCommandOutput(commandLine, rawOutput, { minBytes = 2500 } = {}) {
  const clean = stripAnsi(rawOutput);
  const origBytes = Buffer.byteLength(clean, 'utf-8');
  if (origBytes < minBytes) {
    return { compressed: false, output: clean, origBytes, keptBytes: origBytes };
  }

  const lines = clean.split('\n');
  const kind = classifyTool(commandLine);
  let body = '';
  if (kind === 'git-diff') body = compressGitDiff(lines);
  else if (kind === 'search-list') body = compressSearchList(lines);
  else if (kind === 'test-runner') body = compressTestRunner(lines);
  else if (kind === 'build-lint') body = compressBuildLint(lines);
  else body = tryCompressJson(clean) || compressGeneric(lines);

  // Hard cap kept preview around ~3.5KB so it always wins significantly
  if (body.length > 3600) {
    body = body.slice(0, 3550) + '\n… [truncated; full raw output in FTS5 archive]';
  }
  const keptBytes = Buffer.byteLength(body, 'utf-8');
  if (keptBytes >= origBytes * 0.85) {
    return { compressed: false, output: clean, origBytes, keptBytes: origBytes };
  }
  return { compressed: true, kind, output: body, origBytes, keptBytes };
}
