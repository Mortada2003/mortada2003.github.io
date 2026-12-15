// Facebook Messenger + Instagram messaging through the Meta Graph API.
import crypto from 'node:crypto';
import { setting } from './db.js';

const sentMids = new Set(); // message ids we sent, so their echoes are ignored

function graph(p) {
  const base = process.env.META_GRAPH_BASE || 'https://graph.facebook.com';
  return `${base}/${setting('graphVersion') || 'v21.0'}/${p}`;
}

async function call(method, p, body) {
  const token = setting('metaPageToken');
  if (!token) throw new Error('Meta page token is not set');
  const url = graph(p) + (p.includes('?') ? '&' : '?') + 'access_token=' + encodeURIComponent(token);
  const res = await fetch(url, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok || json.error) {
    throw new Error(`Graph ${method} ${p}: ${json.error?.message || res.status}`);
  }
  return json;
}

export function verifySignature(rawBody, header) {
  const secret = setting('metaAppSecret');
  if (!secret) return true; // not configured: accept (set the app secret in production!)
  if (!header || !header.startsWith('sha256=')) return false;
  const expected = 'sha256=' + crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
  const a = Buffer.from(expected);
  const b = Buffer.from(header);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function chunks(text, size = 1900) {
  const out = [];
  let rest = String(text).trim();
  while (rest.length > size) {
    let cut = rest.lastIndexOf('\n', size);
    if (cut < size / 2) cut = rest.lastIndexOf(' ', size);
    if (cut < size / 2) cut = size;
    out.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest) out.push(rest);
  return out;
}

export async function sendText(recipientId, text) {
  const mids = [];
  for (const part of chunks(text)) {
    const r = await call('POST', 'me/messages', {
      recipient: { id: recipientId },
      messaging_type: 'RESPONSE',
      message: { text: part },
    });
    if (r.message_id) { sentMids.add(r.message_id); mids.push(r.message_id); }
  }
  if (sentMids.size > 5000) sentMids.clear();
  return mids;
}

export function isOurs(mid) {
  return sentMids.has(mid);
}

export async function privateReplyToComment(commentId, text) {
  const r = await call('POST', 'me/messages', { recipient: { comment_id: commentId }, message: { text } });
  if (r.message_id) sentMids.add(r.message_id);
}

export async function publicReplyToComment(channel, commentId, text) {
  if (channel === 'instagram') return call('POST', `${commentId}/replies`, { message: text });
  return call('POST', `${commentId}/comments`, { message: text });
}

export async function profileName(channel, userId) {
  try {
    if (channel === 'instagram') {
      const r = await call('GET', `${userId}?fields=name,username`);
      return r.name || r.username || '';
    }
    const r = await call('GET', `${userId}?fields=first_name,last_name`);
    return [r.first_name, r.last_name].filter(Boolean).join(' ');
  } catch {
    return '';
  }
}

export function configured() {
  return Boolean(setting('metaPageToken'));
}
