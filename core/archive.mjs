import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs';
import { platform } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { getArchiveDbPath, getDataDir } from './paths.mjs';

let cachedDb = null;
let cachedDbPath = '';

function ensureSchema(db) {
  db.exec(`
    PRAGMA busy_timeout = 3000;
    PRAGMA journal_mode = WAL;

    CREATE TABLE IF NOT EXISTS archives (
      ref TEXT PRIMARY KEY,
      conversation_id TEXT NOT NULL,
      tier TEXT NOT NULL,
      category TEXT NOT NULL,
      title TEXT NOT NULL,
      summary TEXT NOT NULL,
      raw_content TEXT NOT NULL,
      orig_bytes INTEGER NOT NULL,
      kept_bytes INTEGER NOT NULL,
      orig_tokens INTEGER NOT NULL,
      kept_tokens INTEGER NOT NULL,
      sha256 TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS block_overrides (
      conversation_id TEXT NOT NULL,
      block_id TEXT NOT NULL,
      pinned INTEGER NOT NULL DEFAULT 0,
      masked INTEGER NOT NULL DEFAULT 0,
      ref TEXT DEFAULT '',
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (conversation_id, block_id)
    );

    CREATE TABLE IF NOT EXISTS memory_vault (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      conversation_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      tag TEXT NOT NULL,
      content TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS file_reads (
      conversation_id TEXT NOT NULL,
      file_path TEXT NOT NULL,
      sha256 TEXT NOT NULL,
      bytes INTEGER NOT NULL,
      read_count INTEGER NOT NULL DEFAULT 1,
      last_step INTEGER NOT NULL DEFAULT 0,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (conversation_id, file_path)
    );

    CREATE TABLE IF NOT EXISTS session_state (
      conversation_id TEXT PRIMARY KEY,
      last_l1_tokens INTEGER NOT NULL DEFAULT 0,
      last_l2_tokens INTEGER NOT NULL DEFAULT 0,
      handoff_done INTEGER NOT NULL DEFAULT 0,
      handoff_new_cid TEXT NOT NULL DEFAULT '',
      handoff_at INTEGER NOT NULL DEFAULT 0,
      l3_warned_at INTEGER NOT NULL DEFAULT 0,
      l3_wrap_up_at INTEGER NOT NULL DEFAULT 0,
      l3_rpc_backoff_until INTEGER NOT NULL DEFAULT 0,
      relay_depth INTEGER NOT NULL DEFAULT 0,
      task_state_json TEXT NOT NULL DEFAULT '',
      total_saved_tokens INTEGER NOT NULL DEFAULT 0,
      archived_tokens INTEGER NOT NULL DEFAULT 0,
      detected_phase TEXT NOT NULL DEFAULT '',
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      conversation_id TEXT NOT NULL,
      tier TEXT NOT NULL,
      message TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS compaction_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      conversation_id TEXT NOT NULL,
      tier TEXT NOT NULL,
      before_tokens INTEGER NOT NULL,
      after_tokens INTEGER NOT NULL,
      saved_tokens INTEGER NOT NULL,
      detail TEXT NOT NULL,
      new_conversation_id TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_archives_cid_ts ON archives(conversation_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_archives_ts ON archives(created_at);
    CREATE INDEX IF NOT EXISTS idx_memory_cid_ts ON memory_vault(conversation_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_events_ts ON events(created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_events_cid_ts ON events(conversation_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_compact_cid_ts ON compaction_history(conversation_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_file_reads_ts ON file_reads(updated_at);
  `);

  // Safe schema migration for existing archive.db files
  const cols = db.prepare('PRAGMA table_info(session_state)').all();
  if (!cols.some((c) => c.name === 'l3_warned_at')) {
    db.exec('ALTER TABLE session_state ADD COLUMN l3_warned_at INTEGER NOT NULL DEFAULT 0;');
  }
  if (!cols.some((c) => c.name === 'l3_wrap_up_at')) {
    db.exec('ALTER TABLE session_state ADD COLUMN l3_wrap_up_at INTEGER NOT NULL DEFAULT 0;');
  }
  if (!cols.some((c) => c.name === 'l3_rpc_backoff_until')) {
    db.exec('ALTER TABLE session_state ADD COLUMN l3_rpc_backoff_until INTEGER NOT NULL DEFAULT 0;');
  }
  if (!cols.some((c) => c.name === 'relay_depth')) {
    db.exec('ALTER TABLE session_state ADD COLUMN relay_depth INTEGER NOT NULL DEFAULT 0;');
  }
  if (!cols.some((c) => c.name === 'task_state_json')) {
    db.exec("ALTER TABLE session_state ADD COLUMN task_state_json TEXT NOT NULL DEFAULT '';");
  }
  if (!cols.some((c) => c.name === 'archived_tokens')) {
    db.exec('ALTER TABLE session_state ADD COLUMN archived_tokens INTEGER NOT NULL DEFAULT 0;');
  }

  // External-content FTS5 table migration (halves storage & avoids full-scan deletes)
  const ftsMeta = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'archives_fts'").get();
  if (!ftsMeta || !String(ftsMeta.sql || '').includes("content='archives'")) {
    db.exec(`
      DROP TRIGGER IF EXISTS archives_fts_ai;
      DROP TRIGGER IF EXISTS archives_fts_ad;
      DROP TRIGGER IF EXISTS archives_fts_au;
      DROP TABLE IF EXISTS archives_fts;

      CREATE VIRTUAL TABLE archives_fts USING fts5(
        title,
        summary,
        raw_content,
        content='archives',
        content_rowid='rowid',
        tokenize = 'unicode61'
      );

      CREATE TRIGGER archives_fts_ai AFTER INSERT ON archives BEGIN
        INSERT INTO archives_fts(rowid, title, summary, raw_content)
        VALUES (new.rowid, new.title, new.summary, new.raw_content);
      END;

      CREATE TRIGGER archives_fts_ad AFTER DELETE ON archives BEGIN
        INSERT INTO archives_fts(archives_fts, rowid, title, summary, raw_content)
        VALUES ('delete', old.rowid, old.title, old.summary, old.raw_content);
      END;

      CREATE TRIGGER archives_fts_au AFTER UPDATE ON archives BEGIN
        INSERT INTO archives_fts(archives_fts, rowid, title, summary, raw_content)
        VALUES ('delete', old.rowid, old.title, old.summary, old.raw_content);
        INSERT INTO archives_fts(rowid, title, summary, raw_content)
        VALUES (new.rowid, new.title, new.summary, new.raw_content);
      END;

      INSERT INTO archives_fts(archives_fts) VALUES('rebuild');
    `);
  }
}

export function getDb() {
  const dbPath = getArchiveDbPath();
  if (cachedDb && cachedDbPath === dbPath) return cachedDb;
  if (cachedDb) {
    try { cachedDb.close(); } catch {}
  }
  mkdirSync(dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  ensureSchema(db);
  cachedDb = db;
  cachedDbPath = dbPath;
  return db;
}

export function closeDb() {
  if (cachedDb) {
    try { cachedDb.close(); } catch {}
    cachedDb = null;
    cachedDbPath = '';
  }
}

// BPE-aware zero-dependency token estimator (distinguishes CJK, words, digits, code symbols & indentation)
export function estimateTokens(text) {
  const s = String(text || '');
  if (!s) return 0;
  let tokens = 0;
  let i = 0;
  const n = s.length;
  while (i < n) {
    const code = s.charCodeAt(i);
    // CJK Unified Ideographs & full-width punctuation
    if ((code >= 0x4e00 && code <= 0x9fff) || (code >= 0x3000 && code <= 0x303f) || (code >= 0xff00 && code <= 0xffef)) {
      tokens += 0.68;
      i++;
      continue;
    }
    // ASCII letters run (words / identifiers)
    if ((code >= 65 && code <= 90) || (code >= 97 && code <= 122) || code === 95) {
      let j = i + 1;
      while (j < n) {
        const c = s.charCodeAt(j);
        if ((c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95) j++;
        else break;
      }
      const len = j - i;
      tokens += len <= 4 ? 1 : len / 4.1;
      i = j;
      continue;
    }
    // Digit runs (BPE groups 1-3 digits per token)
    if (code >= 48 && code <= 57) {
      let j = i + 1;
      while (j < n && s.charCodeAt(j) >= 48 && s.charCodeAt(j) <= 57) j++;
      tokens += Math.ceil((j - i) / 2.8);
      i = j;
      continue;
    }
    // Whitespace runs (indents merge efficiently in BPE)
    if (code <= 32) {
      let j = i + 1;
      while (j < n && s.charCodeAt(j) <= 32) j++;
      tokens += Math.max(0.25, (j - i) / 4.5);
      i = j;
      continue;
    }
    // Code punctuation & other symbols
    tokens += 0.72;
    i++;
  }
  return Math.max(1, Math.round(tokens));
}

export function makeRef(prefix, content) {
  const hash = createHash('sha256').update(String(content || '') + ':' + Date.now() + ':' + Math.random()).digest('hex').slice(0, 8);
  return `ref#${prefix}${hash}`;
}

function makeUniqueRef(db, prefix, content) {
  // INSERT OR REPLACE would silently destroy an existing "lossless" archive on handle collision, so probe first.
  const probe = db.prepare('SELECT 1 FROM archives WHERE ref = ? LIMIT 1');
  for (let i = 0; i < 8; i++) {
    const candidate = makeRef(prefix, content);
    if (!probe.get(candidate)) return candidate;
  }
  return `${makeRef(prefix, content)}${Date.now().toString(36)}`;
}

// Retention: keep the archive DB bounded. Pinned memory is never touched.
export function pruneArchives({ maxAgeDays = 30, maxRows = 5000 } = {}) {
  const db = getDb();
  const cutoff = Date.now() - maxAgeDays * 86400000;
  const del = (where, ...params) => {
    return Number(db.prepare(`DELETE FROM archives WHERE ${where}`).run(...params).changes || 0);
  };
  let removed = 0;
  db.exec('BEGIN IMMEDIATE');
  try {
    removed = del('created_at < ?', cutoff);
    const total = Number(db.prepare('SELECT COUNT(*) AS n FROM archives').get().n || 0);
    if (total > maxRows) {
      removed += del(
        'ref IN (SELECT ref FROM archives ORDER BY created_at ASC LIMIT ?)',
        total - maxRows
      );
    }
    db.prepare('DELETE FROM compaction_history WHERE created_at < ?').run(cutoff);
    db.prepare('DELETE FROM file_reads WHERE updated_at < ?').run(cutoff);
    db.prepare('DELETE FROM block_overrides WHERE updated_at < ? AND pinned = 0').run(cutoff);
    db.prepare('DELETE FROM session_state WHERE updated_at < ?').run(cutoff);
    db.exec('COMMIT');
  } catch (err) {
    try { db.exec('ROLLBACK'); } catch {}
    throw err;
  }

  // Also prune stale read-shield marker files
  try {
    const shieldDir = join(getDataDir(), 'read-shield');
    if (existsSync(shieldDir)) {
      for (const name of readdirSync(shieldDir)) {
        const fp = join(shieldDir, name);
        try {
          if (statSync(fp).mtimeMs < cutoff) rmSync(fp, { force: true });
        } catch {}
      }
    }
  } catch {}

  return removed;
}

export function saveArchive({
  conversationId = 'global',
  tier = 'L0',
  category = 'tools',
  title = 'Untitled output',
  summary = '',
  rawContent = '',
  keptText = '',
  ref = '',
}) {
  const db = getDb();
  const raw = String(rawContent || '');
  const kept = String(keptText || summary || '');
  const sha = createHash('sha256').update(raw).digest('hex');
  const origBytes = Buffer.byteLength(raw, 'utf-8');
  const keptBytes = Buffer.byteLength(kept, 'utf-8');
  const origTokens = estimateTokens(raw);
  const keptTokens = estimateTokens(kept);
  const now = Date.now();

  let finalRef = ref;
  let existed = false;
  db.exec('BEGIN IMMEDIATE');
  try {
    if (!finalRef) {
      finalRef = makeUniqueRef(db, tier.toLowerCase().slice(0, 2), raw);
    } else {
      existed = Boolean(db.prepare('SELECT 1 FROM archives WHERE ref = ? LIMIT 1').get(finalRef));
    }
    const insertMain = db.prepare(`
      INSERT OR REPLACE INTO archives
      (ref, conversation_id, tier, category, title, summary, raw_content, orig_bytes, kept_bytes, orig_tokens, kept_tokens, sha256, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    insertMain.run(finalRef, conversationId, tier, category, title, summary || kept.slice(0, 400), raw, origBytes, keptBytes, origTokens, keptTokens, sha, now);
    db.exec('COMMIT');
  } catch (err) {
    try { db.exec('ROLLBACK'); } catch {}
    throw err;
  }

  const saved = Math.max(0, origTokens - keptTokens);
  if (saved > 0 && !existed) {
    const isTrueShield = /^l0|read|dedup/i.test(String(tier || ''));
    if (isTrueShield) {
      addSavedTokens(conversationId, saved);
    } else {
      addArchivedTokens(conversationId, saved);
    }
  }

  return {
    ref: finalRef,
    origBytes,
    keptBytes,
    origTokens,
    keptTokens,
    savedTokens: saved,
    ratioPct: origTokens > 0 ? Math.round((saved / origTokens) * 100) : 0,
  };
}

function sanitizeFtsQuery(query) {
  const tokens = String(query || '')
    .replace(/["'*^():{}\[\]\\/+~=-]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (!tokens.length) return '';
  return tokens.map((t) => `"${t}"*`).join(' OR ');
}

function escapeLike(str) {
  return String(str || '').replace(/[\\%_]/g, (m) => `\\${m}`);
}

function buildLikeSnippet(text, terms) {
  const s = String(text || '');
  if (!s) return '';
  const lower = s.toLowerCase();
  let hitIdx = -1;
  let hitTerm = '';
  for (const t of terms) {
    const idx = lower.indexOf(t.toLowerCase());
    if (idx !== -1 && (hitIdx === -1 || idx < hitIdx)) {
      hitIdx = idx;
      hitTerm = s.slice(idx, idx + t.length);
    }
  }
  if (hitIdx === -1) return s.slice(0, 140);
  const start = Math.max(0, hitIdx - 45);
  const end = Math.min(s.length, hitIdx + hitTerm.length + 75);
  const prefix = start > 0 ? '… ' : '';
  const suffix = end < s.length ? ' …' : '';
  const seg = s.slice(start, end);
  const rel = hitIdx - start;
  return `${prefix}${seg.slice(0, rel)}«${seg.slice(rel, rel + hitTerm.length)}»${seg.slice(rel + hitTerm.length)}${suffix}`;
}

export function searchArchives(query, { conversationId = '', limit = 20 } = {}) {
  const db = getDb();
  const safeLimit = Math.max(1, Math.min(100, Number(limit) || 20));
  const ftsQ = sanitizeFtsQuery(query);

  if (!ftsQ) {
    const sql = conversationId
      ? `SELECT ref, conversation_id, tier, category, title, summary, orig_bytes, kept_bytes, orig_tokens, kept_tokens, created_at
         FROM archives WHERE conversation_id = ? OR conversation_id = 'global'
         ORDER BY created_at DESC LIMIT ?`
      : `SELECT ref, conversation_id, tier, category, title, summary, orig_bytes, kept_bytes, orig_tokens, kept_tokens, created_at
         FROM archives ORDER BY created_at DESC LIMIT ?`;
    return conversationId ? db.prepare(sql).all(conversationId, safeLimit) : db.prepare(sql).all(safeLimit);
  }

  const likeFallback = () => {
    const rawQ = String(query || '').trim();
    const terms = rawQ.split(/\s+/).filter(Boolean).slice(0, 5);
    const clauses = terms.map(() => `(title LIKE ? ESCAPE '\\' OR summary LIKE ? ESCAPE '\\' OR raw_content LIKE ? ESCAPE '\\')`);
    const likeParams = [];
    for (const t of terms) {
      const p = `%${escapeLike(t)}%`;
      likeParams.push(p, p, p);
    }
    const whereScope = conversationId ? `(conversation_id = ? OR conversation_id = 'global') AND ` : '';
    const sql = `
      SELECT ref, conversation_id, tier, category, title, summary, raw_content, orig_bytes, kept_bytes, orig_tokens, kept_tokens, created_at
      FROM archives
      WHERE ${whereScope}${clauses.join(' AND ')}
      ORDER BY created_at DESC LIMIT ?
    `;
    const params = conversationId ? [conversationId, ...likeParams, safeLimit] : [...likeParams, safeLimit];
    const rows = db.prepare(sql).all(...params);
    return rows.map(({ raw_content, ...rest }) => ({
      ...rest,
      match_snippet: buildLikeSnippet(raw_content || rest.summary || rest.title, terms),
    }));
  };

  try {
    const sql = conversationId
      ? `SELECT a.ref, a.conversation_id, a.tier, a.category, a.title, a.summary,
                a.orig_bytes, a.kept_bytes, a.orig_tokens, a.kept_tokens, a.created_at,
                snippet(archives_fts, 2, '«', '»', ' … ', 24) AS match_snippet
         FROM archives_fts
         JOIN archives a ON a.rowid = archives_fts.rowid
         WHERE archives_fts MATCH ? AND (a.conversation_id = ? OR a.conversation_id = 'global')
         ORDER BY bm25(archives_fts)
         LIMIT ?`
      : `SELECT a.ref, a.conversation_id, a.tier, a.category, a.title, a.summary,
                a.orig_bytes, a.kept_bytes, a.orig_tokens, a.kept_tokens, a.created_at,
                snippet(archives_fts, 2, '«', '»', ' … ', 24) AS match_snippet
         FROM archives_fts
         JOIN archives a ON a.rowid = archives_fts.rowid
         WHERE archives_fts MATCH ?
         ORDER BY bm25(archives_fts)
         LIMIT ?`;
    const rows = conversationId
      ? db.prepare(sql).all(ftsQ, conversationId, safeLimit)
      : db.prepare(sql).all(ftsQ, safeLimit);
    return rows.length > 0 ? rows : likeFallback();
  } catch {
    return likeFallback();
  }
}

export function getArchiveByRef(ref, { startLine = 1, endLine = 200, conversationId = '' } = {}) {
  const db = getDb();
  const cleanRef = String(ref || '').trim();
  const safeCid = String(conversationId || '').trim();
  const row = safeCid
    ? db.prepare("SELECT * FROM archives WHERE ref = ? AND (conversation_id = ? OR conversation_id = 'global') LIMIT 1").get(cleanRef, safeCid)
    : db.prepare('SELECT * FROM archives WHERE ref = ? LIMIT 1').get(cleanRef);
  if (!row) return null;
  const allLines = String(row.raw_content || '').split('\n');
  const s = Math.min(allLines.length, Math.max(1, Number(startLine) || 1));
  const e = Math.min(allLines.length, Math.max(s, Number(endLine) || (s + 199)));
  const slice = allLines.slice(s - 1, e).join('\n');
  return {
    ref: row.ref,
    conversationId: row.conversation_id,
    tier: row.tier,
    category: row.category,
    title: row.title,
    summary: row.summary,
    origBytes: row.orig_bytes,
    keptBytes: row.kept_bytes,
    origTokens: row.orig_tokens,
    keptTokens: row.kept_tokens,
    totalLines: allLines.length,
    startLine: s,
    endLine: e,
    content: slice,
    createdAt: row.created_at,
  };
}

export function setBlockOverride(conversationId, blockId, { pinned, masked, ref }) {
  const db = getDb();
  const now = Date.now();
  db.exec('BEGIN IMMEDIATE');
  try {
    const existing = db.prepare('SELECT * FROM block_overrides WHERE conversation_id = ? AND block_id = ?').get(conversationId, blockId);
    const nextPinned = pinned !== undefined ? (pinned ? 1 : 0) : (existing?.pinned || 0);
    const nextMasked = masked !== undefined ? (masked ? 1 : 0) : (existing?.masked || 0);
    const nextRef = ref !== undefined ? String(ref) : (existing?.ref || '');
    db.prepare(`
      INSERT INTO block_overrides (conversation_id, block_id, pinned, masked, ref, updated_at)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(conversation_id, block_id) DO UPDATE SET
        pinned = excluded.pinned,
        masked = excluded.masked,
        ref = excluded.ref,
        updated_at = excluded.updated_at
    `).run(conversationId, blockId, nextPinned, nextMasked, nextRef, now);
    db.exec('COMMIT');
    return { conversationId, blockId, pinned: Boolean(nextPinned), masked: Boolean(nextMasked), ref: nextRef };
  } catch (err) {
    try { db.exec('ROLLBACK'); } catch {}
    throw err;
  }
}

export function getBlockOverrides(conversationId) {
  const db = getDb();
  const rows = db.prepare('SELECT block_id, pinned, masked, ref FROM block_overrides WHERE conversation_id = ?').all(conversationId);
  const map = new Map();
  for (const r of rows) {
    map.set(r.block_id, { pinned: Boolean(r.pinned), masked: Boolean(r.masked), ref: r.ref || '' });
  }
  return map;
}

export function addMemoryItem(conversationId, { kind = '决策', tag = '架构', content }) {
  const text = String(content || '').trim();
  if (!text) return null;
  const db = getDb();
  const existing = db.prepare('SELECT id FROM memory_vault WHERE conversation_id = ? AND content = ? LIMIT 1').get(conversationId, text);
  if (existing) return { id: existing.id, duplicated: true };
  const res = db.prepare(`
    INSERT INTO memory_vault (conversation_id, kind, tag, content, created_at)
    VALUES (?, ?, ?, ?, ?)
  `).run(conversationId, String(kind), String(tag), text, Date.now());
  return { id: Number(res.lastInsertRowid), duplicated: false };
}

export function listMemoryItems(conversationId, limit = 40) {
  const db = getDb();
  return db.prepare(`
    SELECT id, conversation_id, kind, tag, content, created_at
    FROM memory_vault
    WHERE conversation_id = ? OR conversation_id = 'global'
    ORDER BY created_at DESC LIMIT ?
  `).all(conversationId, limit);
}

export function deleteMemoryItem(id, conversationId = '') {
  const db = getDb();
  // When a conversation is given, only that session's (or global) memory may be removed — keeps sessions isolated.
  if (conversationId) {
    db.prepare("DELETE FROM memory_vault WHERE id = ? AND (conversation_id = ? OR conversation_id = 'global')")
      .run(Number(id), conversationId);
  } else {
    db.prepare('DELETE FROM memory_vault WHERE id = ?').run(Number(id));
  }
  return true;
}

export function normalizeFileKey(filePath) {
  const s = String(filePath || '').trim();
  if (!s) return '';
  try {
    const abs = resolve(s);
    return platform() === 'win32' ? abs.toLowerCase() : abs;
  } catch {
    return platform() === 'win32' ? s.toLowerCase() : s;
  }
}

export function inheritSessionMemory(sourceCid, targetCid) {
  if (!sourceCid || !targetCid || sourceCid === targetCid) return 0;
  const db = getDb();
  const rows = db.prepare(`
    SELECT kind, tag, content FROM memory_vault
    WHERE conversation_id = ?
    ORDER BY created_at ASC LIMIT 30
  `).all(sourceCid);
  let copied = 0;
  for (const r of rows) {
    const res = addMemoryItem(targetCid, { kind: r.kind, tag: r.tag, content: r.content });
    if (res && !res.duplicated) copied++;
  }
  return copied;
}

function normalizeStringList(arr, maxItems = 20, maxLen = 280) {
  if (!Array.isArray(arr)) return [];
  return arr
    .map((x) => String(x || '').trim().slice(0, maxLen))
    .filter(Boolean)
    .slice(0, maxItems);
}

export function saveTaskState(conversationId, state = {}) {
  if (!conversationId) return null;
  const payload = {
    goal: String(state.goal || '').trim().slice(0, 600),
    completed: normalizeStringList(state.completed, 20, 280),
    remaining: normalizeStringList(state.remaining, 20, 280),
    currentBlocker: String(state.currentBlocker || '').trim().slice(0, 500),
    verification: String(state.verification || '').trim().slice(0, 500),
    updatedAt: Date.now(),
  };
  updateSessionState(conversationId, { task_state_json: JSON.stringify(payload) });
  return payload;
}

export function getTaskState(conversationId) {
  if (!conversationId) return null;
  const row = getSessionState(conversationId);
  const raw = String(row?.task_state_json || '').trim();
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return null;
    return parsed;
  } catch {
    return null;
  }
}

export function inheritRelayState(sourceCid, targetCid) {
  if (!sourceCid || !targetCid || sourceCid === targetCid) return { relayDepth: 0, copiedTaskState: false };
  const src = getSessionState(sourceCid);
  const nextDepth = Math.max(1, Number(src?.relay_depth || 0) + 1);
  const taskJson = String(src?.task_state_json || '').trim();
  updateSessionState(targetCid, {
    relay_depth: nextDepth,
    ...(taskJson ? { task_state_json: taskJson } : {}),
  });
  return { relayDepth: nextDepth, copiedTaskState: Boolean(taskJson) };
}

export function recordFileRead(conversationId, filePath, sha256, bytes, stepIdx = 0) {
  const db = getDb();
  const key = normalizeFileKey(filePath);
  const now = Date.now();
  const existing = db.prepare('SELECT sha256, read_count, last_step FROM file_reads WHERE conversation_id = ? AND file_path = ?').get(conversationId, key);
  const unchanged = Boolean(existing && existing.sha256 === sha256);
  db.prepare(`
    INSERT INTO file_reads (conversation_id, file_path, sha256, bytes, read_count, last_step, updated_at)
    VALUES (?, ?, ?, ?, 1, ?, ?)
    ON CONFLICT(conversation_id, file_path) DO UPDATE SET
      sha256 = excluded.sha256,
      bytes = excluded.bytes,
      read_count = file_reads.read_count + 1,
      last_step = excluded.last_step,
      updated_at = excluded.updated_at
  `).run(conversationId, key, sha256, bytes, stepIdx, now);
  const updated = db.prepare('SELECT read_count FROM file_reads WHERE conversation_id = ? AND file_path = ?').get(conversationId, key);
  return { unchanged, readCount: Number(updated?.read_count || 1), previousStep: existing?.last_step || 0 };
}

export function getFileReadRecord(conversationId, filePath) {
  const db = getDb();
  const key = normalizeFileKey(filePath);
  return db.prepare('SELECT * FROM file_reads WHERE conversation_id = ? AND file_path = ?').get(conversationId, key) || null;
}

export function getSessionState(conversationId) {
  const db = getDb();
  const row = db.prepare('SELECT * FROM session_state WHERE conversation_id = ?').get(conversationId);
  if (row) return row;
  const now = Date.now();
  db.prepare('INSERT OR IGNORE INTO session_state (conversation_id, updated_at) VALUES (?, ?)').run(conversationId, now);
  return db.prepare('SELECT * FROM session_state WHERE conversation_id = ?').get(conversationId);
}

const ALLOWED_STATE_COLS = new Set([
  'last_l1_tokens',
  'last_l2_tokens',
  'handoff_done',
  'handoff_new_cid',
  'handoff_at',
  'l3_warned_at',
  'l3_wrap_up_at',
  'l3_rpc_backoff_until',
  'relay_depth',
  'task_state_json',
  'total_saved_tokens',
  'archived_tokens',
  'detected_phase',
]);

export function updateSessionState(conversationId, patch = {}) {
  const db = getDb();
  const now = Date.now();
  const sets = [];
  const params = [];
  for (const [k, v] of Object.entries(patch || {})) {
    if (v === undefined || !ALLOWED_STATE_COLS.has(k)) continue;
    sets.push(`${k} = ?`);
    params.push(v);
  }
  db.prepare('INSERT OR IGNORE INTO session_state (conversation_id, updated_at) VALUES (?, ?)').run(conversationId, now);
  if (sets.length > 0) {
    sets.push('updated_at = ?');
    params.push(now, conversationId);
    db.prepare(`UPDATE session_state SET ${sets.join(', ')} WHERE conversation_id = ?`).run(...params);
  }
  return getSessionState(conversationId);
}

// Atomic cross-process single-shot claim for auto-handoff (prevents duplicate conversation storms)
// Per-conversation single-shot is the real storm guard; the cross-session cooldown is opt-in so sessions stay isolated.
export function claimAutoHandoff(conversationId, { cooldownMs = 0 } = {}) {
  if (!conversationId) return false;
  getSessionState(conversationId);
  const db = getDb();
  const now = Date.now();

  db.exec('BEGIN IMMEDIATE');
  try {
    if (cooldownMs > 0) {
      const latest = db.prepare('SELECT MAX(handoff_at) AS last_at FROM session_state').get();
      const lastAt = Number(latest?.last_at || 0);
      if (lastAt > 0 && now - lastAt < cooldownMs) {
        db.exec('ROLLBACK');
        return false;
      }
    }

    const res = db.prepare(`
      UPDATE session_state
      SET handoff_done = 1, handoff_at = ?, updated_at = ?
      WHERE conversation_id = ? AND handoff_done = 0
    `).run(now, now, conversationId);
    db.exec('COMMIT');
    return Number(res.changes || 0) > 0;
  } catch (err) {
    try { db.exec('ROLLBACK'); } catch {}
    throw err;
  }
}

export function addSavedTokens(conversationId, delta) {
  const inc = Math.round(Number(delta) || 0);
  if (!conversationId || inc <= 0) return;
  const db = getDb();
  const now = Date.now();
  db.prepare('INSERT OR IGNORE INTO session_state (conversation_id, updated_at) VALUES (?, ?)').run(conversationId, now);
  db.prepare(`
    UPDATE session_state
    SET total_saved_tokens = total_saved_tokens + ?, updated_at = ?
    WHERE conversation_id = ?
  `).run(inc, now, conversationId);
}

export function addArchivedTokens(conversationId, delta) {
  const inc = Math.round(Number(delta) || 0);
  if (!conversationId || inc <= 0) return;
  const db = getDb();
  const now = Date.now();
  db.prepare('INSERT OR IGNORE INTO session_state (conversation_id, updated_at) VALUES (?, ?)').run(conversationId, now);
  db.prepare(`
    UPDATE session_state
    SET archived_tokens = archived_tokens + ?, updated_at = ?
    WHERE conversation_id = ?
  `).run(inc, now, conversationId);
}

export function recordEvent(conversationId, tier, message) {
  const db = getDb();
  db.prepare('INSERT INTO events (conversation_id, tier, message, created_at) VALUES (?, ?, ?, ?)')
    .run(conversationId || 'global', String(tier), String(message), Date.now());
  // Keep table compact using primary key index
  db.prepare(`
    DELETE FROM events WHERE id <= (
      SELECT id FROM events ORDER BY id DESC LIMIT 1 OFFSET 200
    )
  `).run();
}

export function listEvents(conversationId, limit = 25) {
  const db = getDb();
  return db.prepare(`
    SELECT id, conversation_id, tier, message, created_at
    FROM events
    WHERE conversation_id = ? OR conversation_id = 'global'
    ORDER BY created_at DESC LIMIT ?
  `).all(conversationId || 'global', limit);
}

export function recordCompactionHistory({ conversationId, tier, beforeTokens, afterTokens, savedTokens, detail, newConversationId = '' }) {
  const db = getDb();
  db.prepare(`
    INSERT INTO compaction_history (conversation_id, tier, before_tokens, after_tokens, saved_tokens, detail, new_conversation_id, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(conversationId, tier, beforeTokens, afterTokens, savedTokens, detail, newConversationId, Date.now());
}

export function listCompactionHistory(conversationId, limit = 20) {
  const db = getDb();
  return db.prepare(`
    SELECT id, conversation_id, tier, before_tokens, after_tokens, saved_tokens, detail, new_conversation_id, created_at
    FROM compaction_history
    WHERE conversation_id = ?
    ORDER BY created_at DESC LIMIT ?
  `).all(conversationId, limit);
}
