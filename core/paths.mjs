import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));

export const PLUGIN_ROOT = process.env.PLUGIN_ROOT
  ? resolve(process.env.PLUGIN_ROOT)
  : resolve(__dirname, '..');

export const HOME_DIR = homedir();
export const AGY_DIR = join(HOME_DIR, '.gemini', 'antigravity');
export const BRAIN_DIR = process.env.CONTEXT_PILOT_BRAIN_DIR || join(AGY_DIR, 'brain');
export const CONVERSATIONS_DIR = process.env.CONTEXT_PILOT_CONVERSATIONS_DIR || join(AGY_DIR, 'conversations');
export const SUMMARY_DB_PATH = process.env.CONTEXT_PILOT_SUMMARY_DB || join(AGY_DIR, 'conversation_summaries.db');

export function getBrainDir() {
  return process.env.CONTEXT_PILOT_BRAIN_DIR || BRAIN_DIR;
}

export function getConversationsDir() {
  return process.env.CONTEXT_PILOT_CONVERSATIONS_DIR || CONVERSATIONS_DIR;
}

export function getSummaryDbPath() {
  return process.env.CONTEXT_PILOT_SUMMARY_DB || SUMMARY_DB_PATH;
}

export function getConversationDbPath(conversationId) {
  const safeId = String(conversationId || '').replace(/[^a-zA-Z0-9_-]/g, '');
  if (!safeId) return '';
  return join(getConversationsDir(), `${safeId}.db`);
}

export function getDataDir() {
  return process.env.CONTEXT_PILOT_DATA_DIR
    || process.env.PLUGIN_DATA
    || join(AGY_DIR, 'plugin_data', 'context-pilot');
}

export function getConfigPath() {
  return join(getDataDir(), 'config.json');
}

export function getSessionConfigPath(conversationId) {
  const safeId = String(conversationId || '').replace(/[^a-zA-Z0-9_-]/g, '');
  if (!safeId || safeId === 'global' || safeId === 'default') return '';
  return join(getDataDir(), 'session-configs', `${safeId}.json`);
}

export function getArchiveDbPath() {
  return join(getDataDir(), 'archive.db');
}

export function getCheckpointPath(conversationId) {
  const safeId = String(conversationId || '').replace(/[^a-zA-Z0-9_-]/g, '') || 'default';
  return join(getDataDir(), 'checkpoints', `${safeId}.md`);
}

export function getTranscriptPath(conversationId, explicitPath = '') {
  if (explicitPath) return explicitPath;
  const safeId = String(conversationId || '').replace(/[^a-zA-Z0-9_-]/g, '');
  if (!safeId) return '';
  return join(getBrainDir(), safeId, '.system_generated', 'logs', 'transcript.jsonl');
}
