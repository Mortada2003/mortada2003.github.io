// Conversations, orders, hand-offs and dashboard statistics.
import { get, save, id, setting } from './db.js';
import * as meta from './meta.js';
import { runAgent } from './ai.js';

const timers = new Map(); // convId -> debounce timer
const running = new Set();

export function findConv(channel, psid) {
  return get().conversations.find((c) => c.channel === channel && c.psid === psid);
}

export function getConv(convId) {
  return get().conversations.find((c) => c.id === convId);
}

function ensureConv(channel, psid, name) {
  let c = findConv(channel, psid);
  if (!c) {
    const now = Date.now();
    c = { id: id(), channel, psid, name: name || '', mode: 'ai', handoff: null, unread: 0, createdAt: now, lastAt: now, lastText: '' };
    get().conversations.push(c);
    if (!name && (channel === 'messenger' || channel === 'instagram') && meta.configured()) {
      meta.profileName(channel, psid).then((n) => { if (n) { c.name = n; save(); } });
    }
  }
  return c;
}

function addMessage(conv, from, text, extra = {}) {
  const m = { id: id(), convId: conv.id, from, text: text || '', at: Date.now(), ...extra };
  get().messages.push(m);
  conv.lastAt = m.at;
  conv.lastText = text || (extra.images?.length ? '📷 صورة' : '');
  conv.lastFrom = from;
  save();
  return m;
}

export function history(convId, limit = 40) {
  const all = get().messages.filter((m) => m.convId === convId);
  return all.slice(-limit);
}

// ---------- incoming ----------

export async function onCustomerMessage({ channel, psid, text, images, mid, name }) {
  const conv = ensureConv(channel, psid, name);
  if (name && !conv.name) conv.name = name;
  if (mid && get().messages.some((m) => m.mid === mid)) return conv; // Meta retry
  addMessage(conv, 'customer', text, { images: images || [], mid });
  conv.lastCustomerAt = Date.now();

  // Keyword auto-replies run first (with AI on or off).
  const rule = conv.mode === 'ai' ? matchRule(text, 'messages') : null;
  if (rule) {
    await deliver(conv, 'auto', rule.reply);
    return conv;
  }

  if (conv.mode !== 'ai' || !get().settings.aiEnabled || !channelEnabled(channel)) {
    conv.unread = (conv.unread || 0) + 1;
    save();
    return conv;
  }
  schedule(conv);
  return conv;
}

export function channelEnabled(channel) {
  const s = get().settings;
  if (channel === 'messenger') return s.enableMessenger !== false;
  if (channel === 'instagram') return s.enableInstagram !== false;
  if (channel === 'whatsapp') return s.enableWhatsapp !== false;
  return true;
}

// A message the page sent that this server did not send (staff replied from Meta Business Suite).
export function onPageEcho({ channel, psid, text, mid }) {
  if (meta.isOurs(mid)) return;
  const conv = findConv(channel, psid);
  if (!conv) return;
  if (mid && get().messages.some((m) => m.mid === mid)) return;
  addMessage(conv, 'staff', text, { mid, via: 'meta' });
  if (get().settings.staffReplyTakesOver && conv.mode === 'ai') {
    handoff(conv, 'team', 'موظف رد من صندوق ميتا', 'meta');
  }
}

export async function onComment({ channel, commentId, text, fromId }) {
  const rule = matchRule(text, 'comments');
  if (!rule) return;
  try {
    if (rule.publicReply) await meta.publicReplyToComment(channel, commentId, rule.publicReply);
    if (rule.reply) await meta.privateReplyToComment(commentId, rule.reply);
    rule.hits = (rule.hits || 0) + 1;
    save();
  } catch (e) {
    console.error('comment reply failed', fromId, e.message);
  }
}

function matchRule(text, scope) {
  const t = normalize(text);
  if (!t) return null;
  return get().autoReplies.find(
    (r) =>
      r.active !== false &&
      (r.scope === 'both' || r.scope === scope) &&
      (r.keywords || []).some((k) => {
        const kw = normalize(k);
        return kw && (r.exact ? t === kw : t.includes(kw));
      }),
  ) || null;
}

function normalize(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/[ً-ْـ]/g, '')
    .replace(/[أإآ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(/\s+/g, ' ')
    .trim();
}

// ---------- AI ----------

function schedule(conv) {
  clearTimeout(timers.get(conv.id));
  const delay = Math.max(0, Number(get().settings.replyDelaySeconds) || 0) * 1000;
  timers.set(conv.id, setTimeout(() => respond(conv.id), delay));
}

async function respond(convId) {
  timers.delete(convId);
  if (running.has(convId)) { setTimeout(() => respond(convId), 1500); return; }
  const conv = getConv(convId);
  if (!conv || conv.mode !== 'ai' || !get().settings.aiEnabled || !channelEnabled(conv.channel)) return;
  running.add(convId);
  try {
    const hist = history(convId, 40);
    if (hist[hist.length - 1]?.from !== 'customer') return;
    const result = await runAgent(hist, {
      createOrder: (input) => createOrderFromAI(conv, input),
      handoff: (reason) => handoff(conv, 'ai', reason),
    });
    if (conv.lastError) { conv.lastError = null; save(); }
    if (result.reply) await deliver(conv, 'ai', result.reply);
  } catch (e) {
    console.error('AI error', convId, e.message);
    conv.lastError = e.message;
    conv.unread = (conv.unread || 0) + 1;
    save();
  } finally {
    running.delete(convId);
  }
}

async function deliver(conv, from, text) {
  let mids = [];
  if (conv.channel !== 'test') {
    try {
      mids = conv.channel === 'whatsapp' ? await meta.waSendText(conv.psid, text) : await meta.sendText(conv.psid, text);
    } catch (e) {
      conv.lastError = e.message;
      addMessage(conv, from, text, { failed: true, error: e.message });
      throw e;
    }
  }
  addMessage(conv, from, text, { mid: mids[0] });
}

export function markDeliveryFailed(mid, psid, error) {
  const db = get();
  const m = mid && db.messages.find((x) => x.mid === mid);
  const conv = m ? getConv(m.convId) : findConv('whatsapp', psid);
  if (m) { m.failed = true; m.error = error; }
  if (conv) { conv.lastError = error; conv.unread = Math.max(1, conv.unread || 0); }
  save();
}

export function handoff(conv, by, reason, user) {
  if (conv.mode === 'human') return;
  conv.mode = 'human';
  conv.handoff = { by, reason: reason || '', at: Date.now(), user: user || null };
  conv.unread = Math.max(1, conv.unread || 0);
  get().handoffs.push({ convId: conv.id, by, at: Date.now(), reason: reason || '', user: user || null });
  clearTimeout(timers.get(conv.id));
  save();
}

export function returnToAI(conv) {
  conv.mode = 'ai';
  conv.handoff = null;
  conv.unread = 0;
  save();
}

export async function staffSend(conv, text, user) {
  if (conv.mode === 'ai') handoff(conv, 'team', 'موظف رد من الصندوق', user);
  conv.unread = 0;
  await deliver(conv, 'staff', text);
}

// ---------- orders ----------

const BAGHDAD = ['بغداد', 'baghdad'];

function createOrderFromAI(conv, input) {
  const products = get().products;
  const items = [];
  for (const it of input.items || []) {
    const p = products.find((x) => x.id === it.product_id) || products.find((x) => x.name === it.name);
    if (!p) return { ok: false, text: `المنتج "${it.name}" غير موجود بالقائمة. اختار من المنتجات الموجودة فقط.` };
    if (p.inStock === false) return { ok: false, text: `المنتج "${p.name}" نافذ.` };
    items.push({ productId: p.id, name: p.name, variant: it.variant || '', qty: Math.max(1, it.quantity | 0), price: Number(p.price) || 0 });
  }
  if (!items.length) return { ok: false, text: 'الطلب بدون منتجات.' };
  const order = createOrder({
    convId: conv.id,
    channel: conv.channel,
    customerName: input.customer_name,
    phone: input.phone,
    governorate: input.governorate,
    address: input.address,
    notes: input.notes,
    items,
    source: 'ai',
  });
  if (!conv.name && input.customer_name) conv.name = input.customer_name;
  return {
    ok: true,
    text: `تم حجز الطلب رقم ${order.number}. المجموع ${order.total.toLocaleString('en-US')} ${get().settings.currency} (يشمل التوصيل ${order.delivery.toLocaleString('en-US')}). بلّغ الزبون بالرقم والمجموع.`,
  };
}

export function createOrder(o) {
  const s = get().settings;
  const subtotal = o.items.reduce((sum, it) => sum + it.price * it.qty, 0);
  const isBaghdad = BAGHDAD.some((b) => String(o.governorate || '').toLowerCase().includes(b));
  const delivery = o.delivery ?? ((isBaghdad ? Number(s.deliveryBaghdad) : Number(s.deliveryProvinces)) || 0);
  const order = {
    id: id(),
    number: ++get().seq.order,
    convId: o.convId || null,
    channel: o.channel || 'manual',
    customerName: o.customerName || '',
    phone: o.phone || '',
    governorate: o.governorate || '',
    address: o.address || '',
    notes: o.notes || '',
    items: o.items,
    subtotal,
    delivery,
    total: subtotal + delivery,
    status: 'new',
    source: o.source || 'manual',
    createdAt: o.createdAt || Date.now(),
  };
  get().orders.push(order);
  save();
  return order;
}

// ---------- stats ----------

export function periodStart(period) {
  const d = new Date();
  if (period === 'today') { d.setHours(0, 0, 0, 0); return d.getTime(); }
  const days = period === '7d' ? 7 : 30;
  return Date.now() - days * 86400000;
}

export function stats(period) {
  const from = periodStart(period);
  const db = get();
  const active = new Set();
  for (const m of db.messages) if (m.from === 'customer' && m.at >= from) active.add(m.convId);
  const handedConvs = new Set();
  let teamHandoffs = 0;
  for (const h of db.handoffs) {
    if (h.at < from) continue;
    handedConvs.add(h.convId);
    if (h.by === 'team') teamHandoffs++;
  }
  for (const c of handedConvs) active.add(c);
  const total = active.size;
  const handed = handedConvs.size;
  const orders = db.orders.filter((o) => o.createdAt >= from && o.status !== 'cancelled');
  const sales = orders.reduce((s, o) => s + (o.total || 0), 0);
  return {
    conversations: total,
    aiOnly: total - handed,
    handedOff: handed,
    handedPct: total ? Math.round((handed / total) * 100) : 0,
    teamHandoffs,
    orders: orders.length,
    sales,
    aiEnabled: db.settings.aiEnabled,
    aiLog: db.aiLog.slice(-10).reverse(),
  };
}
