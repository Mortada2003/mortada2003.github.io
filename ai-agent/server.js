import express from 'express';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as DB from './lib/db.js';
import * as meta from './lib/meta.js';
import * as core from './lib/core.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const db = DB.load();
const app = express();
app.set('trust proxy', true);

// ---------- users ----------
function hash(pw, salt) {
  return crypto.scryptSync(String(pw), salt, 32).toString('hex');
}
function makeUser(username, password, role = 'admin') {
  const salt = crypto.randomBytes(16).toString('hex');
  return { id: DB.id(), username, salt, hash: hash(password, salt), role, createdAt: Date.now() };
}
if (!db.users.length) {
  const pw = process.env.ADMIN_PASSWORD || 'admin123';
  db.users.push(makeUser('admin', pw));
  DB.saveNow();
  console.log(`Created user "admin" (password from ADMIN_PASSWORD, or "admin123"). Change it in Settings.`);
}

// ---------- Meta webhook (raw body needed for the signature) ----------
app.get('/webhook', (req, res) => {
  const ok = req.query['hub.mode'] === 'subscribe' && req.query['hub.verify_token'] === DB.setting('metaVerifyToken');
  if (ok) return res.status(200).send(req.query['hub.challenge']);
  res.sendStatus(403);
});

app.post('/webhook', express.raw({ type: '*/*', limit: '5mb' }), (req, res) => {
  if (!meta.verifySignature(req.body, req.get('x-hub-signature-256'))) return res.sendStatus(403);
  res.sendStatus(200); // answer Meta at once; work continues below
  let body;
  try { body = JSON.parse(req.body.toString('utf8')); } catch { return; }
  handleWebhook(body).catch((e) => console.error('webhook error', e));
});

async function handleWhatsApp(body) {
  for (const entry of body.entry || []) {
    for (const ch of entry.changes || []) {
      const v = ch.value || {};
      if (ch.field !== 'messages') continue;
      if (DB.setting('waPhoneNumberId') && v.metadata?.phone_number_id && v.metadata.phone_number_id !== DB.setting('waPhoneNumberId')) continue;
      for (const st of v.statuses || []) {
        if (st.status !== 'failed') continue;
        const er = (st.errors || [])[0] || {};
        const msg = `WhatsApp ${er.code || ''}: ${er.title || er.message || 'failed'}${er.error_data?.details ? ' — ' + er.error_data.details : ''}`;
        console.error('WA delivery failed', st.recipient_id, msg);
        core.markDeliveryFailed(st.id, st.recipient_id, msg);
      }
      if (!v.messages) continue;
      const names = Object.fromEntries((v.contacts || []).map((c) => [c.wa_id, c.profile?.name || '']));
      for (const m of v.messages) {
        let text = '';
        if (m.type === 'text') text = m.text?.body || '';
        else if (m.type === 'button') text = m.button?.text || '';
        else if (m.type === 'interactive') text = m.interactive?.button_reply?.title || m.interactive?.list_reply?.title || '';
        else if (m.type === 'image') text = m.image?.caption ? `[صورة] ${m.image.caption}` : '[صورة]';
        else if (m.type === 'location') text = `[موقع] ${m.location?.latitude},${m.location?.longitude} ${m.location?.address || ''}`;
        else text = `[${m.type}]`;
        meta.waMarkRead(m.id);
        await core.onCustomerMessage({ channel: 'whatsapp', psid: m.from, text, images: [], mid: m.id, name: names[m.from] });
      }
    }
  }
}

async function handleWebhook(body) {
  if (body.object === 'whatsapp_business_account') return handleWhatsApp(body);
  const channel = body.object === 'instagram' ? 'instagram' : body.object === 'page' ? 'messenger' : null;
  if (!channel) return;
  for (const entry of body.entry || []) {
    for (const ev of entry.messaging || []) {
      const msg = ev.message;
      if (!msg || msg.is_deleted) continue;
      const images = (msg.attachments || []).filter((a) => a.type === 'image' && a.payload?.url).map((a) => a.payload.url);
      const other = (msg.attachments || []).filter((a) => a.type !== 'image');
      let text = msg.text || (msg.quick_reply?.payload ?? '');
      if (!text && other.length) text = `[${other.map((a) => a.type).join(', ')}]`;
      if (msg.is_echo) {
        // wait a moment: the echo of our own reply can arrive before Meta's send call returns
        setTimeout(() => core.onPageEcho({ channel, psid: ev.recipient.id, text, mid: msg.mid }), 3000);
      } else {
        await core.onCustomerMessage({ channel, psid: ev.sender.id, text, images, mid: msg.mid });
      }
    }
    for (const ch of entry.changes || []) {
      const v = ch.value || {};
      if (channel === 'messenger' && ch.field === 'feed' && v.item === 'comment' && v.verb === 'add') {
        if (v.from?.id && v.from.id === DB.setting('metaPageId')) continue;
        await core.onComment({ channel, commentId: v.comment_id, text: v.message, fromId: v.from?.id });
      }
      if (channel === 'instagram' && ch.field === 'comments') {
        if (v.from?.id && v.from.id === DB.setting('metaIgId')) continue;
        await core.onComment({ channel, commentId: v.id, text: v.text, fromId: v.from?.id });
      }
    }
  }
}

// ---------- admin API ----------
app.use(express.json({ limit: '1mb' }));

function cookie(req, name) {
  const m = (req.headers.cookie || '').match(new RegExp('(?:^|; )' + name + '=([^;]+)'));
  return m ? decodeURIComponent(m[1]) : null;
}
function auth(req, res, next) {
  const token = cookie(req, 'sid') || (req.get('authorization') || '').replace(/^Bearer /, '');
  const s = token && db.sessions[token];
  if (!s || s.exp < Date.now()) return res.status(401).json({ error: 'unauthorized' });
  req.user = db.users.find((u) => u.id === s.userId);
  if (!req.user) return res.status(401).json({ error: 'unauthorized' });
  next();
}
function adminOnly(req, res, next) {
  if (req.user.role !== 'admin') return res.status(403).json({ error: 'للمدير فقط' });
  next();
}
const wrap = (fn) => (req, res) => Promise.resolve(fn(req, res)).catch((e) => res.status(400).json({ error: e.message }));

const loginTries = new Map();
app.post('/api/login', (req, res) => {
  const key = req.ip;
  const t = loginTries.get(key) || { n: 0, at: Date.now() };
  if (Date.now() - t.at > 15 * 60000) { t.n = 0; t.at = Date.now(); }
  if (t.n >= 10) return res.status(429).json({ error: 'محاولات كثيرة، جرب بعد ربع ساعة' });
  const { username, password } = req.body || {};
  const u = db.users.find((x) => x.username === String(username || '').trim());
  if (!u || hash(password || '', u.salt) !== u.hash) {
    t.n++; loginTries.set(key, t);
    return res.status(401).json({ error: 'اسم المستخدم أو كلمة المرور غلط' });
  }
  loginTries.delete(key);
  const token = crypto.randomBytes(24).toString('hex');
  db.sessions[token] = { userId: u.id, exp: Date.now() + 30 * 86400000 };
  for (const [k, s] of Object.entries(db.sessions)) if (s.exp < Date.now()) delete db.sessions[k];
  DB.save();
  const secure = req.secure ? '; Secure' : '';
  res.setHeader('Set-Cookie', `sid=${token}; HttpOnly; Path=/; Max-Age=${30 * 86400}; SameSite=Lax${secure}`);
  res.json({ ok: true, user: { username: u.username, role: u.role } });
});

app.post('/api/logout', auth, (req, res) => {
  delete db.sessions[cookie(req, 'sid')];
  DB.save();
  res.setHeader('Set-Cookie', 'sid=; Path=/; Max-Age=0');
  res.json({ ok: true });
});

app.get('/api/me', auth, (req, res) => {
  res.json({ username: req.user.username, role: req.user.role, storeName: db.settings.storeName, inboxBadge: inboxBadge() });
});

function inboxBadge() {
  return db.conversations.filter((c) => c.unread > 0 || (c.mode === 'human' && c.lastFrom === 'customer')).length;
}

// Dashboard
app.get('/api/stats', auth, (req, res) => {
  res.json({ ...core.stats(req.query.period || '30d'), inboxBadge: inboxBadge() });
});

app.post('/api/ai-toggle', auth, (req, res) => {
  db.settings.aiEnabled = Boolean(req.body.on);
  db.aiLog.push({ at: Date.now(), user: req.user.username, on: db.settings.aiEnabled });
  DB.save();
  res.json({ ok: true, aiEnabled: db.settings.aiEnabled });
});

// Inbox
app.get('/api/conversations', auth, (req, res) => {
  const f = req.query.filter || 'all';
  let list = db.conversations.slice();
  if (f === 'human') list = list.filter((c) => c.mode === 'human');
  if (f === 'ai') list = list.filter((c) => c.mode === 'ai');
  const q = String(req.query.q || '').trim();
  if (q) list = list.filter((c) => (c.name || '').includes(q) || (c.lastText || '').includes(q));
  list.sort((a, b) => b.lastAt - a.lastAt);
  res.json({ items: list.slice(0, 200), inboxBadge: inboxBadge() });
});

app.get('/api/conversations/:id', auth, (req, res) => {
  const c = core.getConv(req.params.id);
  if (!c) return res.status(404).json({ error: 'not found' });
  if (c.unread) { c.unread = 0; DB.save(); }
  const orders = db.orders.filter((o) => o.convId === c.id);
  res.json({ conversation: c, messages: core.history(c.id, 300), orders });
});

app.post('/api/conversations/:id/send', auth, wrap(async (req, res) => {
  const c = core.getConv(req.params.id);
  if (!c) throw new Error('not found');
  const text = String(req.body.text || '').trim();
  if (!text) throw new Error('الرسالة فارغة');
  await core.staffSend(c, text, req.user.username);
  res.json({ ok: true });
}));

app.post('/api/conversations/:id/handoff', auth, (req, res) => {
  const c = core.getConv(req.params.id);
  if (!c) return res.status(404).json({ error: 'not found' });
  core.handoff(c, 'team', req.body.reason || 'حوّلها موظف من الصندوق', req.user.username);
  c.unread = 0;
  res.json({ ok: true });
});

app.post('/api/conversations/:id/return-ai', auth, (req, res) => {
  const c = core.getConv(req.params.id);
  if (!c) return res.status(404).json({ error: 'not found' });
  core.returnToAI(c);
  res.json({ ok: true });
});

// Test chat (simulate a customer without Meta)
app.post('/api/test/message', auth, wrap(async (req, res) => {
  const psid = 'test-' + req.user.id;
  const text = String(req.body.text || '').trim();
  if (!text) throw new Error('الرسالة فارغة');
  const conv = await core.onCustomerMessage({ channel: 'test', psid, text, name: 'محادثة تجربة' });
  res.json({ ok: true, convId: conv.id });
}));

app.post('/api/test/reset', auth, (req, res) => {
  const psid = 'test-' + req.user.id;
  const c = core.findConv('test', psid);
  if (c) {
    db.messages = db.messages.filter((m) => m.convId !== c.id);
    db.handoffs = db.handoffs.filter((h) => h.convId !== c.id);
    db.conversations = db.conversations.filter((x) => x.id !== c.id);
    DB.save();
  }
  res.json({ ok: true });
});

// Orders
app.get('/api/orders', auth, (req, res) => {
  let list = db.orders.slice();
  const st = req.query.status;
  if (st && st !== 'all') list = list.filter((o) => o.status === st);
  const q = String(req.query.q || '').trim();
  if (q) list = list.filter((o) => o.customerName.includes(q) || o.phone.includes(q) || String(o.number) === q);
  list.sort((a, b) => b.createdAt - a.createdAt);
  res.json({ items: list.slice(0, 500) });
});

app.post('/api/orders', auth, wrap((req, res) => {
  const b = req.body;
  const items = (b.items || []).map((it) => ({ productId: it.productId || null, name: String(it.name || ''), variant: String(it.variant || ''), qty: Math.max(1, Number(it.qty) | 0), price: Number(it.price) || 0 }));
  if (!items.length) throw new Error('أضف منتج واحد على الأقل');
  const order = core.createOrder({ ...b, items, delivery: b.delivery === '' || b.delivery == null ? undefined : Number(b.delivery), source: 'manual' });
  res.json(order);
}));

const STATUSES = ['new', 'confirmed', 'shipped', 'delivered', 'cancelled'];
app.patch('/api/orders/:id', auth, wrap((req, res) => {
  const o = db.orders.find((x) => x.id === req.params.id);
  if (!o) throw new Error('not found');
  const b = req.body;
  if (b.status !== undefined) { if (!STATUSES.includes(b.status)) throw new Error('bad status'); o.status = b.status; }
  for (const k of ['customerName', 'phone', 'governorate', 'address', 'notes']) if (b[k] !== undefined) o[k] = String(b[k]);
  if (b.delivery !== undefined) o.delivery = Number(b.delivery) || 0;
  o.total = o.subtotal + o.delivery;
  o.updatedAt = Date.now();
  DB.save();
  res.json(o);
}));

app.delete('/api/orders/:id', auth, (req, res) => {
  db.orders = db.orders.filter((x) => x.id !== req.params.id);
  DB.save();
  res.json({ ok: true });
});

// Products
app.get('/api/products', auth, (req, res) => res.json({ items: db.products }));
function productFields(b, p = {}) {
  return {
    ...p,
    name: String(b.name ?? p.name ?? '').trim(),
    price: Number(b.price ?? p.price) || 0,
    colors: String(b.colors ?? p.colors ?? '').trim(),
    sizes: String(b.sizes ?? p.sizes ?? '').trim(),
    variants: String(b.variants ?? p.variants ?? ''),
    description: String(b.description ?? p.description ?? ''),
    image: String(b.image ?? p.image ?? ''),
    inStock: b.inStock ?? p.inStock ?? true,
    active: b.active ?? p.active ?? true,
  };
}
app.post('/api/products', auth, wrap((req, res) => {
  const p = productFields(req.body, { id: 'p' + DB.id().slice(0, 6), createdAt: Date.now() });
  if (!p.name) throw new Error('اسم المنتج مطلوب');
  db.products.push(p);
  DB.save();
  res.json(p);
}));
app.patch('/api/products/:id', auth, wrap((req, res) => {
  const i = db.products.findIndex((x) => x.id === req.params.id);
  if (i < 0) throw new Error('not found');
  db.products[i] = productFields(req.body, db.products[i]);
  DB.save();
  res.json(db.products[i]);
}));
app.delete('/api/products/:id', auth, (req, res) => {
  db.products = db.products.filter((x) => x.id !== req.params.id);
  DB.save();
  res.json({ ok: true });
});

// Auto replies
app.get('/api/auto-replies', auth, (req, res) => res.json({ items: db.autoReplies }));
function ruleFields(b, r = {}) {
  const kw = Array.isArray(b.keywords) ? b.keywords : String(b.keywords ?? (r.keywords || []).join('،')).split(/[,،\n]/);
  return {
    ...r,
    keywords: kw.map((k) => String(k).trim()).filter(Boolean),
    reply: String(b.reply ?? r.reply ?? ''),
    publicReply: String(b.publicReply ?? r.publicReply ?? ''),
    scope: ['messages', 'comments', 'both'].includes(b.scope) ? b.scope : r.scope || 'both',
    exact: Boolean(b.exact ?? r.exact ?? false),
    active: b.active ?? r.active ?? true,
  };
}
app.post('/api/auto-replies', auth, wrap((req, res) => {
  const r = ruleFields(req.body, { id: DB.id(), hits: 0 });
  if (!r.keywords.length || !(r.reply || r.publicReply)) throw new Error('اكتب كلمة ورد');
  db.autoReplies.push(r);
  DB.save();
  res.json(r);
}));
app.patch('/api/auto-replies/:id', auth, wrap((req, res) => {
  const i = db.autoReplies.findIndex((x) => x.id === req.params.id);
  if (i < 0) throw new Error('not found');
  db.autoReplies[i] = ruleFields(req.body, db.autoReplies[i]);
  DB.save();
  res.json(db.autoReplies[i]);
}));
app.delete('/api/auto-replies/:id', auth, (req, res) => {
  db.autoReplies = db.autoReplies.filter((x) => x.id !== req.params.id);
  DB.save();
  res.json({ ok: true });
});

// Settings
const SECRET_KEYS = ['anthropicApiKey', 'metaAppSecret', 'metaPageToken', 'waToken', 'waAppSecret'];
const ADMIN_KEYS = [...SECRET_KEYS, 'model', 'effort', 'metaVerifyToken', 'metaPageId', 'metaIgId', 'graphVersion', 'waPhoneNumberId', 'enableMessenger', 'enableInstagram', 'enableWhatsapp', 'tiktokUsername'];
app.get('/api/settings', auth, (req, res) => {
  const out = {};
  for (const k of Object.keys(DB.DEFAULT_SETTINGS)) {
    const v = DB.setting(k);
    out[k] = SECRET_KEYS.includes(k) ? (v ? '••••' + String(v).slice(-4) : '') : v;
  }
  out.locked = Object.keys(DB.DEFAULT_SETTINGS).filter(DB.envLocked);
  out.webhookUrl = `${req.protocol}://${req.get('host')}/webhook`;
  out.connected = {
    messenger: Boolean(DB.setting('metaPageToken')),
    instagram: Boolean(DB.setting('metaPageToken') && DB.setting('metaIgId')),
    whatsapp: meta.waConfigured(),
  };
  out.channelCounts = {};
  for (const c of db.conversations) out.channelCounts[c.channel] = (out.channelCounts[c.channel] || 0) + 1;
  out.users = db.users.map((u) => ({ id: u.id, username: u.username, role: u.role }));
  res.json(out);
});
app.put('/api/settings', auth, (req, res) => {
  const b = req.body || {};
  for (const k of Object.keys(DB.DEFAULT_SETTINGS)) {
    if (b[k] === undefined || k === 'aiEnabled') continue;
    if (SECRET_KEYS.includes(k) && String(b[k]).startsWith('••••')) continue; // unchanged mask
    if (req.user.role !== 'admin' && ADMIN_KEYS.includes(k)) continue;
    const def = DB.DEFAULT_SETTINGS[k];
    db.settings[k] = typeof def === 'number' ? Number(b[k]) || 0 : typeof def === 'boolean' ? Boolean(b[k]) : String(b[k]).trim();
  }
  DB.save();
  res.json({ ok: true });
});
app.post('/api/accounts/check', auth, adminOnly, wrap(async (req, res) => {
  const text = await meta.checkConnection(String(req.body.kind || ''));
  res.json({ ok: true, text });
}));

app.post('/api/users', auth, adminOnly, wrap((req, res) => {
  const { username, password } = req.body;
  if (!username || !password || String(password).length < 6) throw new Error('اسم وكلمة مرور (6 أحرف على الأقل)');
  if (db.users.some((u) => u.username === username)) throw new Error('الاسم موجود');
  db.users.push(makeUser(String(username).trim(), password, 'staff'));
  DB.save();
  res.json({ ok: true });
}));
app.delete('/api/users/:id', auth, adminOnly, wrap((req, res) => {
  if (req.params.id === req.user.id) throw new Error('ما تگدر تحذف نفسك');
  db.users = db.users.filter((u) => u.id !== req.params.id);
  for (const [k, s] of Object.entries(db.sessions)) if (s.userId === req.params.id) delete db.sessions[k];
  DB.save();
  res.json({ ok: true });
}));
app.post('/api/password', auth, wrap((req, res) => {
  const { current, next } = req.body;
  if (hash(current || '', req.user.salt) !== req.user.hash) throw new Error('كلمة المرور الحالية غلط');
  if (!next || String(next).length < 6) throw new Error('كلمة المرور الجديدة 6 أحرف على الأقل');
  req.user.salt = crypto.randomBytes(16).toString('hex');
  req.user.hash = hash(next, req.user.salt);
  DB.save();
  res.json({ ok: true });
}));

// ---------- static admin app ----------
app.use(express.static(path.join(here, 'public'), { extensions: ['html'] }));
app.get('/privacy', (req, res) => res.sendFile(path.join(here, 'public', 'privacy.html')));
app.get('/health', (req, res) => res.json({ ok: true }));

const PORT = Number(process.env.PORT) || 3000;
app.listen(PORT, () => {
  console.log(`Running on http://localhost:${PORT}`);
  console.log(`Webhook: /webhook  verify token: ${DB.setting('metaVerifyToken')}`);
});
