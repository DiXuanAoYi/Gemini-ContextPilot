import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { extractConversationId } from './policy-engine.mjs';

export function hasLsRpcEnv() {
  return Boolean(
    (process.env.ANTIGRAVITY_LS_ADDRESS || '').trim() &&
    (process.env.ANTIGRAVITY_CSRF_TOKEN || '').trim()
  );
}

export async function createCleanHandoffConversation(prompt, { title, projectId, model = 'pro', tags = ['context-pilot-handoff'] } = {}) {
  const addr = (process.env.ANTIGRAVITY_LS_ADDRESS || '').trim();
  const csrf = (process.env.ANTIGRAVITY_CSRF_TOKEN || '').trim();
  if (!addr || !csrf) return { ok: false, error: 'Missing LS address or CSRF token' };

  let host = '';
  let port = 80;
  let isHttps = false;
  try {
    const parsed = new URL(addr.includes('://') ? addr : `http://${addr}`);
    isHttps = parsed.protocol === 'https:';
    host = parsed.hostname;
    port = Number(parsed.port || (isHttps ? 443 : 80));
  } catch {
    return { ok: false, error: 'Invalid LS address' };
  }
  if (!host || !port) return { ok: false, error: 'Invalid LS address' };

  const body = {
    title: title ? `${title} · 续接` : 'ContextPilot Clean Handoff',
    model: model || 'pro',
    tags: Array.isArray(tags) && tags.length ? tags : ['context-pilot-handoff'],
    prompt: [{ text: prompt }],
  };
  if (projectId) body.projectId = projectId;
  const payloadStr = JSON.stringify(body);
  const reqFn = isHttps ? httpsRequest : httpRequest;

  return new Promise((resolve) => {
    const req = reqFn(
      {
        hostname: host,
        port,
        path: '/product.v1.ConversationService/CreateConversation',
        method: 'POST',
        timeout: 6000,
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(payloadStr),
          'Connect-Protocol-Version': '1',
          'x-antigravity-csrf-token': csrf,
        },
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          if (res.statusCode < 200 || res.statusCode >= 300) {
            resolve({ ok: false, error: `HTTP ${res.statusCode}` });
            return;
          }
          try {
            const json = JSON.parse(Buffer.concat(chunks).toString('utf-8'));
            const newCid = extractConversationId(json);
            resolve(newCid ? { ok: true, newConversationId: newCid } : { ok: false, error: 'Empty conversation id' });
          } catch {
            resolve({ ok: false, error: 'Invalid JSON response' });
          }
        });
      }
    );
    req.on('timeout', () => { req.destroy(); resolve({ ok: false, error: 'Timeout' }); });
    req.on('error', (err) => resolve({ ok: false, error: err?.message || 'Request failed' }));
    req.write(payloadStr);
    req.end();
  });
}
