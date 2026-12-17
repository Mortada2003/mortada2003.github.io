'use strict';
const $app = document.getElementById('app');
const $nav = document.getElementById('nav');
const $badge = document.getElementById('badge');
const state = { tab: 'dashboard', period: '30d', me: null, convFilter: 'all', orderStatus: 'all', chatId: null, poll: null };

const AR_MONTHS = ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'];
const STATUS = { new: 'جديد', confirmed: 'مؤكد', shipped: 'بالتوصيل', delivered: 'تم التسليم', cancelled: 'ملغي' };
const CH = { messenger: 'f', instagram: 'ig', whatsapp: 'w', test: 't' };

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const n = (v) => Number(v || 0).toLocaleString('en-US');
function money(v) {
  const x = Number(v || 0);
  if (x >= 1e6) return { v: (x / 1e6).toFixed(2).replace(/\.?0+$/, ''), u: 'مليون د.ع' };
  return { v: n(x), u: 'د.ع' };
}
function time(ts) {
  const d = new Date(ts);
  let h = d.getHours(); const m = String(d.getMinutes()).padStart(2, '0');
  const ap = h >= 12 ? 'م' : 'ص'; h = h % 12 || 12;
  return `${h}:${m} ${ap}`;
}
function date(ts) { const d = new Date(ts); return `${d.getDate()} ${AR_MONTHS[d.getMonth()]}، ${time(ts)}`; }
function dateY(ts) { const d = new Date(ts); return `${d.getDate()} ${AR_MONTHS[d.getMonth()]} ${d.getFullYear()}، ${time(ts)}`; }
function ago(ts) {
  const s = (Date.now() - ts) / 1000;
  if (s < 60) return 'هسه';
  if (s < 3600) return `${Math.floor(s / 60)} د`;
  if (s < 86400) return `${Math.floor(s / 3600)} س`;
  return date(ts).split('،')[0];
}

async function api(path, opts = {}) {
  const res = await fetch('/api' + path, {
    method: opts.method || 'GET',
    headers: opts.body ? { 'Content-Type': 'application/json' } : {},
    body: opts.body ? JSON.stringify(opts.body) : undefined,
    credentials: 'same-origin',
  });
  if (res.status === 401 && path !== '/login') { showLogin(); throw new Error('unauthorized'); }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'خطأ');
  return data;
}

function toast(msg, err) {
  const t = document.createElement('div');
  t.className = 'toast' + (err ? ' err' : '');
  t.textContent = msg;
  document.body.appendChild(t);
  setTimeout(() => t.remove(), 2600);
}

function setBadge(k) {
  $badge.textContent = k;
  $badge.classList.toggle('hidden', !k);
}

function sheet(html, onMount) {
  const bg = document.createElement('div');
  bg.className = 'sheet-bg';
  bg.innerHTML = `<div class="sheet">${html}</div>`;
  bg.addEventListener('click', (e) => { if (e.target === bg) bg.remove(); });
  document.body.appendChild(bg);
  const close = () => bg.remove();
  onMount && onMount(bg.querySelector('.sheet'), close);
  return close;
}

function header(title, action) {
  return `<header class="top"><h1>${esc(title)}</h1>${action || ''}</header>`;
}

// ---------------- login ----------------
function showLogin() {
  clearInterval(state.poll);
  $nav.classList.add('hidden');
  $app.innerHTML = `
  <div class="login">
    <div class="logo">🤖</div>
    <h1>لوحة التحكم</h1>
    <p>سجّل دخول حتى تدير الذكاء الاصطناعي والطلبات</p>
    <form id="lf">
      <label class="f"><span>اسم المستخدم</span><input class="in" name="username" autocomplete="username" value="admin"></label>
      <label class="f"><span>كلمة المرور</span><input class="in" name="password" type="password" autocomplete="current-password"></label>
      <button class="btn block">دخول</button>
    </form>
  </div>`;
  document.getElementById('lf').onsubmit = async (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    try {
      await api('/login', { method: 'POST', body: { username: f.get('username'), password: f.get('password') } });
      start();
    } catch (err) { toast(err.message, true); }
  };
}

// ---------------- router ----------------
$nav.addEventListener('click', (e) => {
  const b = e.target.closest('button[data-tab]');
  if (b) go(b.dataset.tab);
});

function go(tab) {
  state.tab = tab;
  state.chatId = null;
  location.hash = tab;
  render();
}

function render() {
  $nav.classList.toggle('hidden', !!state.chatId);
  for (const b of $nav.querySelectorAll('button')) b.classList.toggle('on', b.dataset.tab === state.tab);
  ({ dashboard, inbox, orders, products, auto, settings }[state.tab] || dashboard)();
  window.scrollTo(0, 0);
}

async function start() {
  try { state.me = await api('/me'); } catch { return; }
  $nav.classList.remove('hidden');
  setBadge(state.me.inboxBadge);
  const h = location.hash.slice(1);
  state.tab = ['dashboard', 'inbox', 'orders', 'products', 'auto', 'settings'].includes(h) ? h : 'dashboard';
  render();
  clearInterval(state.poll);
  state.poll = setInterval(refresh, 5000);
}

async function refresh() {
  if (document.hidden) return;
  try {
    if (state.chatId) return loadChat(true);
    if (state.tab === 'dashboard') return loadStats(true);
    if (state.tab === 'inbox') return loadInbox(true);
    const me = await api('/me'); setBadge(me.inboxBadge);
  } catch {}
}

// ---------------- dashboard ----------------
function dashboard() {
  $app.innerHTML = header('لوحة التحكم') + `<main id="dash"><div class="empty">...</div></main>`;
  loadStats();
}

async function loadStats(quiet) {
  const s = await api('/stats?period=' + state.period);
  setBadge(s.inboxBadge);
  if (state.tab !== 'dashboard' || state.chatId) return;
  const sales = money(s.sales);
  const pctBar = s.conversations ? (s.handedOff / s.conversations) * 100 : 0;
  const el = document.getElementById('dash');
  if (!el) return;
  el.innerHTML = `
    <section class="card ai-card ${s.aiEnabled ? '' : 'off'}">
      <div class="ai-row">
        <div class="ai-ico">${s.aiEnabled ? '🤖' : '⏸'}</div>
        <div><div class="lbl">الذكاء الاصطناعي</div><div class="state">${s.aiEnabled ? 'شغّال' : 'متوقف'}</div></div>
        <button class="ai-btn" id="aiToggle">${s.aiEnabled ? 'إيقاف الذكاء' : 'تشغيل الذكاء'}</button>
      </div>
      <div class="ai-desc">${s.aiEnabled ? 'الذكاء يرد على الزبائن بالمحادثات اللي ما حوّلتوها لموظف.' : 'الذكاء متوقف. الرسائل توصل للصندوق والفريق يرد عليها.'}</div>
    </section>

    <div class="seg" id="seg">
      <button data-p="30d" class="${state.period === '30d' ? 'on' : ''}">30 يوم</button>
      <button data-p="7d" class="${state.period === '7d' ? 'on' : ''}">7 أيام</button>
      <button data-p="today" class="${state.period === 'today' ? 'on' : ''}">اليوم</button>
    </div>

    <section class="card">
      <div class="big-row"><div class="t">محادثات الزبائن</div><div class="num big">${n(s.conversations)}</div></div>
      <div class="bar"><span style="width:${pctBar}%"></span></div>
      <div class="split">
        <div>
          <div class="num v mint">${n(s.aiOnly)}</div>
          <div class="h">محادثات تعامل وياها<br>الذكاء بالكامل</div>
          <div class="muted">ما تحوّلت لموظف</div>
        </div>
        <div style="text-align:left">
          <div class="num v yellow">${n(s.handedOff)}</div>
          <div class="h" style="text-align:right">محادثات تحوّلت لموظف</div>
          <div class="muted" style="text-align:right">${s.handedPct}% • الذكاء أو الفريق حوّلها</div>
        </div>
      </div>
    </section>

    <section class="card two">
      <div>
        <div class="h">عدد الطلبات</div>
        <div class="num v">${n(s.orders)}</div>
        <div class="muted">كل القنوات، بدون الملغية</div>
      </div>
      <div>
        <div class="h">مبيعات الطلبات</div>
        <div><span class="num v mint">${sales.v}</span> <span class="muted">${sales.u}</span></div>
        <div class="muted">المبيعات مع التوصيل</div>
      </div>
    </section>

    <section class="card row-between">
      <div><div class="h" style="font-weight:700">حوّلها الفريق من الصندوق</div><div class="muted">من أزرار الصندوق والردود</div></div>
      <div class="num yellow" style="font-size:24px">${n(s.teamHandoffs)}</div>
    </section>

    <section class="card">
      <div class="sec-title">🕘 سجل التشغيل والإيقاف</div>
      ${s.aiLog.length ? s.aiLog.map((l) => `
        <div class="log-item"><span><span class="dot ${l.on ? '' : 'off'}"></span>${esc(l.user)} • ${l.on ? 'شغّل الذكاء' : 'أوقف الذكاء'}</span><span class="muted">${dateY(l.at)}</span></div>`).join('') : '<div class="muted">ماكو سجل بعد</div>'}
    </section>`;
  document.getElementById('aiToggle').onclick = async () => {
    const on = !s.aiEnabled;
    if (!on && !confirm('توكف الذكاء؟ الرسائل الجديدة راح تنتظر الفريق.')) return;
    await api('/ai-toggle', { method: 'POST', body: { on } });
    toast(on ? 'تم تشغيل الذكاء' : 'تم إيقاف الذكاء');
    loadStats();
  };
  document.getElementById('seg').onclick = (e) => {
    const b = e.target.closest('button'); if (!b) return;
    state.period = b.dataset.p; loadStats();
  };
}

// ---------------- inbox ----------------
function inbox() {
  $app.innerHTML = header('الرسائل', `<button class="act" id="testBtn">🧪 جرّب الذكاء</button>`) + `
  <main>
    <div class="chips" id="cf">
      ${[['all', 'الكل'], ['human', 'تحتاج موظف'], ['ai', 'يرد عليها الذكاء']].map(([k, t]) => `<button class="chip ${state.convFilter === k ? 'on' : ''}" data-f="${k}">${t}</button>`).join('')}
    </div>
    <div id="convs"><div class="empty">...</div></div>
  </main>`;
  document.getElementById('cf').onclick = (e) => { const b = e.target.closest('[data-f]'); if (b) { state.convFilter = b.dataset.f; inbox(); } };
  document.getElementById('testBtn').onclick = openTest;
  loadInbox();
}

async function loadInbox() {
  const d = await api('/conversations?filter=' + state.convFilter);
  setBadge(d.inboxBadge);
  const el = document.getElementById('convs');
  if (!el || state.tab !== 'inbox' || state.chatId) return;
  if (!d.items.length) { el.innerHTML = '<div class="empty">ماكو محادثات بعد.<br>أول ما يراسل زبون الصفحة تطلع هنا.</div>'; return; }
  el.innerHTML = `<div class="list">${d.items.map((c) => `
    <div class="li" data-id="${c.id}">
      <div class="avatar">${esc((c.name || '؟').trim().charAt(0))}<span class="ch ${c.channel}">${CH[c.channel] || ''}</span></div>
      <div class="main">
        <div class="row-between"><span class="name">${esc(c.name || 'زبون')}</span><span class="muted">${ago(c.lastAt)}</span></div>
        <div class="row-between"><span class="sub">${c.lastFrom && c.lastFrom !== 'customer' ? '↩ ' : ''}${esc(c.lastText)}</span>
        ${c.unread ? `<span class="unread">${c.unread}</span>` : `<span class="pill ${c.mode}">${c.mode === 'human' ? 'موظف' : 'الذكاء'}</span>`}</div>
      </div>
    </div>`).join('')}</div>`;
  el.onclick = (e) => { const li = e.target.closest('.li'); if (li) { state.testMode = d.items.find((x) => x.id === li.dataset.id)?.channel === 'test'; openChat(li.dataset.id); } };
}

function openChat(id) {
  state.chatId = id;
  $nav.classList.add('hidden');
  $app.innerHTML = `<div class="chat">
    <div class="chat-head"><button class="back" id="back">→</button><div class="main" style="flex:1"><div class="name" id="cName" style="font-weight:800"></div><div class="muted" id="cSub"></div></div></div>
    <div class="mode-bar" id="modeBar"></div>
    <div class="chat-body" id="cBody"></div>
    <form class="chat-bar" id="cForm"><textarea id="cText" placeholder="اكتب رد للزبون..."></textarea><button class="send">إرسال</button></form>
  </div>`;
  document.getElementById('back').onclick = () => { state.chatId = null; render(); };
  document.getElementById('cForm').onsubmit = async (e) => {
    e.preventDefault();
    const t = document.getElementById('cText');
    const text = t.value.trim(); if (!text) return;
    try {
      if (state.testMode) await api('/test/message', { method: 'POST', body: { text } });
      else await api(`/conversations/${id}/send`, { method: 'POST', body: { text } });
      t.value = ''; loadChat();
      if (state.testMode) { setTimeout(() => loadChat(true), 2500); setTimeout(() => loadChat(true), 6000); }
    } catch (err) { toast(err.message, true); }
  };
  document.getElementById('cText').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && window.innerWidth > 700) { e.preventDefault(); document.getElementById('cForm').requestSubmit(); }
  });
  loadChat();
}

let lastChatSig = '';
async function loadChat(quiet) {
  const id = state.chatId; if (!id) return;
  let d;
  try { d = await api('/conversations/' + id); } catch (e) { if (!quiet) toast(e.message, true); return; }
  if (state.chatId !== id) return;
  const c = d.conversation;
  document.getElementById('cName').textContent = c.name || 'زبون';
  document.getElementById('cSub').textContent = ({ messenger: 'ماسنجر', instagram: 'انستغرام', whatsapp: 'واتساب', test: 'محادثة تجربة (ما تنرسل لميتا)' })[c.channel] || '';
  document.getElementById('cText').placeholder = state.testMode ? 'اكتب كأنك زبون...' : 'اكتب رد للزبون...';
  const mb = document.getElementById('modeBar');
  mb.innerHTML = c.mode === 'ai'
    ? `<span class="pill ai">الذكاء يرد</span><span style="flex:1"></span><button class="btn warn sm" id="hBtn">تحويل لموظف</button>${c.lastError ? `<div class="err">⚠ ${esc(friendlyError(c.lastError))}</div>` : ''}`
    : `<span class="pill human">موظف</span><span class="muted" style="flex:1">${c.handoff ? esc((c.handoff.by === 'ai' ? 'حوّلها الذكاء: ' : 'حوّلها الفريق: ') + (c.handoff.reason || '')) : ''}</span><button class="btn sm" id="rBtn">إرجاع للذكاء</button>`;
  if (state.testMode) mb.innerHTML += `<button class="btn ghost sm" id="resetBtn">مسح</button>`;
  const hb = document.getElementById('hBtn'), rb = document.getElementById('rBtn'), xb = document.getElementById('resetBtn');
  if (hb) hb.onclick = async () => { await api(`/conversations/${id}/handoff`, { method: 'POST', body: {} }); loadChat(); };
  if (rb) rb.onclick = async () => { await api(`/conversations/${id}/return-ai`, { method: 'POST', body: {} }); loadChat(); };
  if (xb) xb.onclick = async () => { await api('/test/reset', { method: 'POST', body: {} }); state.chatId = null; state.testMode = false; go('inbox'); };

  const sig = d.messages.length + ':' + (d.messages.at(-1)?.id || '') + ':' + c.mode + d.orders.length;
  if (quiet && sig === lastChatSig) return;
  lastChatSig = sig;
  const body = document.getElementById('cBody');
  const nearBottom = body.scrollHeight - body.scrollTop - body.clientHeight < 120;
  const who = { customer: '', ai: '🤖 الذكاء', auto: '⚡ رد تلقائي', staff: '👤 موظف' };
  let html = d.messages.map((m) => `<div class="bubble b-${m.from} ${m.failed ? 'b-failed' : ''}">${(m.images || []).map((u) => `<img src="${esc(u)}" loading="lazy" alt="">`).join('')}${esc(m.text)}<div class="meta">${who[m.from] ? who[m.from] + ' • ' : ''}${time(m.at)}${m.failed ? ' • ⚠ ما انرسلت' : ''}</div>${m.failed && m.error ? `<div class="err">⚠ ${esc(friendlyError(m.error))}</div>` : ''}</div>`).join('');
  if (!d.messages.length) html = `<div class="empty">${state.testMode ? 'اكتب رسالة كأنك زبون حتى تشوف شلون يرد الذكاء.' : 'ماكو رسائل'}</div>`;
  for (const o of d.orders) html += `<div class="sys">🧾 طلب #${o.number} • ${n(o.total)} د.ع • ${STATUS[o.status]}</div>`;
  body.innerHTML = html;
  if (!quiet || nearBottom) body.scrollTop = body.scrollHeight;
}

function friendlyError(e) {
  const wa = /WhatsApp (\d+)/.exec(e || '');
  if (wa) {
    const code = wa[1];
    const map = {
      '131042': 'واتساب رفض الإرسال بسبب طريقة الدفع. أضف طريقة دفع لحساب واتساب من Meta ← WhatsApp Manager ← الفوترة.',
      '131047': 'مرت أكثر من 24 ساعة على آخر رسالة من الزبون، فواتساب ما يسمح بالرد إلا بقالب.',
      '131030': 'رقم الزبون مو مضاف لقائمة المستلمين (هذا يصير بس مع رقم التجربة).',
      '131026': 'ما انوصلت للزبون (يمكن رقمه ما عليه واتساب أو نسخة واتساب قديمة).',
      '131031': 'حساب واتساب مقفول أو موقوف من Meta. راجع WhatsApp Manager.',
      '131049': 'Meta وقفت الرسالة حتى تحافظ على جودة الحساب. جرب بعدين.',
      '131056': 'رسائل كثيرة لنفس الزبون بوقت قصير. انتظر شوية.',
      '133010': 'الرقم مو مسجّل بواتساب Cloud API. سجّله من صفحة إعداد التشغيل.',
      '190': 'رمز الواتساب (Token) منتهي أو غلط. سوّي رمز جديد وحطه بالإعدادات.',
      '10': 'الرمز ما عنده صلاحية على رقم الواتساب. عيّن حساب الواتساب لمستخدم النظام.',
      '200': 'الرمز ما عنده صلاحية على رقم الواتساب. عيّن حساب الواتساب لمستخدم النظام.',
    };
    return (map[code] || 'واتساب ما وصّل الرسالة') + ` (${e})`;
  }
  if (/credit balance/i.test(e)) return 'رصيد Claude خلص أو ما مشحون. اشحن من console.anthropic.com ← Billing، وبعدها ابعث رسالة جديدة.';
  if (/api.key|authentication|x-api-key/i.test(e)) return 'مفتاح Claude غلط. حط مفتاح صحيح بالإعدادات.';
  if (/not set/i.test(e)) return 'مفتاح Claude مو محطوط. ضيفه من الإعدادات.';
  if (/model/i.test(e) && /not.found|invalid/i.test(e)) return 'اسم الموديل غلط بالإعدادات.';
  return e;
}

async function openTest() {
  state.testMode = true;
  // Make sure the test conversation exists, then open it
  const list = await api('/conversations?filter=all');
  let c = list.items.find((x) => x.channel === 'test');
  if (!c) {
    sheet(`<h2>🧪 جرّب الذكاء</h2><p class="muted">اكتب أول رسالة كأنك زبون. المحادثة تبقى داخل اللوحة وما تنرسل لفيسبوك.</p>
      <form id="tf"><label class="f"><textarea class="in" name="t" placeholder="هلا، عندكم تيشيرتات؟"></textarea></label><button class="btn block">إرسال</button></form>`, (el, close) => {
      el.querySelector('#tf').onsubmit = async (e) => {
        e.preventDefault();
        const text = new FormData(e.target).get('t').trim(); if (!text) return;
        try {
          const r = await api('/test/message', { method: 'POST', body: { text } });
          close(); openChat(r.convId);
          setTimeout(() => loadChat(true), 2500); setTimeout(() => loadChat(true), 6000);
        } catch (err) { toast(err.message, true); }
      };
    });
    return;
  }
  openChat(c.id);
}

// ---------------- orders ----------------
function orders() {
  $app.innerHTML = header('الطلبات', `<button class="act" id="addOrder">+ طلب يدوي</button>`) + `
  <main>
    <div class="chips" id="of">${[['all', 'الكل'], ...Object.entries(STATUS)].map(([k, t]) => `<button class="chip ${state.orderStatus === k ? 'on' : ''}" data-s="${k}">${t}</button>`).join('')}</div>
    <div id="olist"><div class="empty">...</div></div>
  </main>`;
  document.getElementById('of').onclick = (e) => { const b = e.target.closest('[data-s]'); if (b) { state.orderStatus = b.dataset.s; orders(); } };
  document.getElementById('addOrder').onclick = () => orderForm();
  loadOrders();
}

async function loadOrders() {
  const d = await api('/orders?status=' + state.orderStatus);
  const el = document.getElementById('olist'); if (!el) return;
  if (!d.items.length) { el.innerHTML = '<div class="empty">ماكو طلبات بعد</div>'; return; }
  el.innerHTML = `<div class="list">${d.items.map((o) => `
    <div class="li" data-id="${o.id}">
      <div class="main">
        <div class="name">${esc(o.customerName || 'زبون')} <span class="muted">#${o.number}</span></div>
        <div class="sub">${esc(o.phone)} • ${esc(o.governorate)}</div>
        <div><span class="pill ${o.status}">${STATUS[o.status]}</span> ${o.source === 'ai' ? '<span class="muted">🤖 الذكاء</span>' : ''}</div>
      </div>
      <div class="end"><div class="amount"><span class="num">${n(o.total)}</span> <span class="muted">د.ع</span></div><div class="muted">${date(o.createdAt)}</div></div>
      <div class="chev">‹</div>
    </div>`).join('')}</div>`;
  el.onclick = (e) => { const li = e.target.closest('.li'); if (li) openOrder(d.items.find((x) => x.id === li.dataset.id)); };
}

function openOrder(o) {
  sheet(`<h2>طلب #${o.number}</h2>
    <div class="kv"><span>الزبون</span><b>${esc(o.customerName)}</b></div>
    <div class="kv"><span>الهاتف</span><b><a href="tel:${esc(o.phone)}" style="color:var(--mint)">${esc(o.phone)}</a></b></div>
    <div class="kv"><span>المحافظة</span><b>${esc(o.governorate)}</b></div>
    <div class="kv"><span>العنوان</span><b>${esc(o.address)}</b></div>
    ${o.items.map((it) => `<div class="kv"><span>${esc(it.name)} ${it.variant ? '(' + esc(it.variant) + ')' : ''} × ${it.qty}</span><b class="num">${n(it.price * it.qty)}</b></div>`).join('')}
    <div class="kv"><span>التوصيل</span><b class="num">${n(o.delivery)}</b></div>
    <div class="kv"><span>المجموع</span><b class="num mint">${n(o.total)} د.ع</b></div>
    ${o.notes ? `<div class="kv"><span>ملاحظات</span><b>${esc(o.notes)}</b></div>` : ''}
    <div class="kv"><span>التاريخ</span><b>${dateY(o.createdAt)}</b></div>
    <div class="sec-title" style="margin-top:16px">الحالة</div>
    <div class="chips" id="st">${Object.entries(STATUS).map(([k, t]) => `<button class="chip ${o.status === k ? 'on' : ''}" data-s="${k}">${t}</button>`).join('')}</div>
    <div style="display:flex;gap:8px;margin-top:10px">
      ${o.convId ? '<button class="btn ghost" id="toChat" style="flex:1">فتح المحادثة</button>' : ''}
      <button class="btn danger" id="del">حذف</button>
    </div>`, (el, close) => {
    el.querySelector('#st').onclick = async (e) => {
      const b = e.target.closest('[data-s]'); if (!b) return;
      await api('/orders/' + o.id, { method: 'PATCH', body: { status: b.dataset.s } });
      close(); toast('تم تحديث الحالة'); loadOrders();
    };
    const tc = el.querySelector('#toChat');
    if (tc) tc.onclick = () => { close(); state.tab = 'inbox'; state.testMode = false; openChat(o.convId); };
    el.querySelector('#del').onclick = async () => {
      if (!confirm('تحذف الطلب نهائياً؟ (إذا انلغى، خلي حالته ملغي أحسن)')) return;
      await api('/orders/' + o.id, { method: 'DELETE' }); close(); loadOrders();
    };
  });
}

async function orderForm() {
  const { items: prods } = await api('/products');
  const opts = prods.map((p) => `<option value="${p.id}">${esc(p.name)} - ${n(p.price)}</option>`).join('');
  sheet(`<h2>طلب يدوي</h2><form id="of2">
    <label class="f"><span>اسم الزبون</span><input class="in" name="customerName" required></label>
    <label class="f"><span>الهاتف</span><input class="in" name="phone" inputmode="tel" required></label>
    <label class="f"><span>المحافظة</span><input class="in" name="governorate" required></label>
    <label class="f"><span>العنوان</span><input class="in" name="address"></label>
    <div class="sec-title">المنتجات</div><div id="rows"></div>
    <button type="button" class="btn ghost sm" id="addRow">+ منتج</button>
    <label class="f" style="margin-top:12px"><span>التوصيل (فارغ = حسب الإعدادات)</span><input class="in" name="delivery" inputmode="numeric"></label>
    <label class="f"><span>ملاحظات</span><input class="in" name="notes"></label>
    <button class="btn block">حفظ الطلب</button></form>`, (el, close) => {
    const rows = el.querySelector('#rows');
    const add = () => { const d = document.createElement('div'); d.className = 'item-row'; d.innerHTML = `<select class="in">${opts}</select><input class="in" type="number" min="1" value="1"><button type="button" class="btn ghost sm">✕</button>`; d.querySelector('button').onclick = () => d.remove(); rows.appendChild(d); };
    if (!prods.length) rows.innerHTML = '<div class="help">أضف منتجات أولاً من تبويب المنتجات.</div>'; else add();
    el.querySelector('#addRow').onclick = () => prods.length && add();
    el.querySelector('#of2').onsubmit = async (e) => {
      e.preventDefault();
      const f = Object.fromEntries(new FormData(e.target));
      f.items = [...rows.querySelectorAll('.item-row')].map((r) => { const p = prods.find((x) => x.id === r.querySelector('select').value); return { productId: p.id, name: p.name, price: p.price, qty: r.querySelector('input').value }; });
      try { await api('/orders', { method: 'POST', body: f }); close(); toast('انحفظ الطلب'); loadOrders(); } catch (err) { toast(err.message, true); }
    };
  });
}

// ---------------- products ----------------
async function products() {
  $app.innerHTML = header('المنتجات', `<button class="act" id="addP">➕ إضافة منتج</button>`) + `<main id="plist"><div class="empty">...</div></main>`;
  document.getElementById('addP').onclick = () => productForm();
  const { items } = await api('/products');
  const el = document.getElementById('plist'); if (!el) return;
  el.innerHTML = `<div class="help" style="margin:0 0 12px">الذكاء يبيع فقط المنتجات الموجودة هنا وبنفس الأسعار.</div>` + (items.length ? `<div class="list">${items.map((p) => `
    <div class="li" data-id="${p.id}">
      ${p.image ? `<img class="prod-img" src="${esc(p.image)}" alt="">` : '<div class="prod-img">📦</div>'}
      <div class="main"><div class="name">${esc(p.name)}</div><div class="sub">${esc([p.colors, p.sizes].filter(Boolean).join(' • ') || p.variants || p.description || '')}</div>
      <div>${p.inStock === false ? '<span class="pill cancelled">نافذ</span>' : '<span class="pill new">متوفر</span>'} ${p.active === false ? '<span class="pill shipped">مخفي عن الذكاء</span>' : ''}</div></div>
      <div class="end"><div class="amount num">${n(p.price)}</div><div class="muted">د.ع</div></div>
    </div>`).join('')}</div>` : '<div class="empty">ماكو منتجات بعد.<br>اضغط "➕ إضافة منتج" وضيف الاسم والسعر والألوان والقياسات والوصف.</div>');
  el.onclick = (e) => { const li = e.target.closest('.li'); if (li) productForm(items.find((x) => x.id === li.dataset.id)); };
}

function productForm(p) {
  const isNew = !p; p = p || { inStock: true, active: true };
  sheet(`<h2>${isNew ? '➕ إضافة منتج' : 'تعديل منتج'}</h2><form id="pf">
    <label class="f"><span>اسم المنتج</span><input class="in" name="name" value="${esc(p.name)}" placeholder="مثلاً: هودي شتوي" required></label>
    <label class="f"><span>السعر (د.ع)</span><input class="in" name="price" type="number" min="0" step="250" inputmode="numeric" value="${esc(p.price)}" required></label>
    <label class="f"><span>🎨 الألوان المتوفرة</span><input class="in" name="colors" value="${esc(p.colors)}" placeholder="أسود، أبيض، رصاصي، زيتوني"></label>
    <div class="help">افصل بين الألوان بفارزة.</div>
    <label class="f"><span>📏 القياسات المتوفرة</span><input class="in" name="sizes" value="${esc(p.sizes)}" placeholder="M, L, XL, XXL"></label>
    <label class="f"><span>📝 وصف المنتج</span><textarea class="in" name="description" rows="6" placeholder="اكتب كل شي يفيد الزبون، والوكيل يجاوب منه:
- نوع القماش: قطن تركي 100%
- القصة: أوفر سايز
- القياس L يناسب وزن 70-80 كغم
- الغسيل: بالماي البارد">${esc(p.description)}</textarea></label>
    <label class="f"><span>خيارات أخرى (اختياري)</span><input class="in" name="variants" value="${esc(p.variants)}" placeholder="مثلاً: طبعة على الظهر +3000"></label>
    <label class="f"><span>رابط صورة (اختياري)</span><input class="in" name="image" value="${esc(p.image)}" dir="ltr"></label>
    <label class="check"><input type="checkbox" name="inStock" ${p.inStock !== false ? 'checked' : ''}> متوفر بالمخزن</label>
    <label class="check"><input type="checkbox" name="active" ${p.active !== false ? 'checked' : ''}> الوكيل يعرضه للزبائن</label>
    <div style="display:flex;gap:8px"><button class="btn" style="flex:1">حفظ المنتج</button>${isNew ? '' : '<button type="button" class="btn danger" id="del">حذف</button>'}</div>
  </form>`, (el, close) => {
    el.querySelector('#pf').onsubmit = async (e) => {
      e.preventDefault();
      const f = Object.fromEntries(new FormData(e.target));
      f.inStock = !!f.inStock; f.active = !!f.active;
      try {
        await api(isNew ? '/products' : '/products/' + p.id, { method: isNew ? 'POST' : 'PATCH', body: f });
        close(); toast('انحفظ المنتج'); products();
      } catch (err) { toast(err.message, true); }
    };
    const d = el.querySelector('#del');
    if (d) d.onclick = async () => { if (!confirm('تحذف المنتج؟')) return; await api('/products/' + p.id, { method: 'DELETE' }); close(); products(); };
  });
}

// ---------------- auto replies ----------------
async function auto() {
  $app.innerHTML = header('رد تلقائي', `<button class="act" id="addR">+ رد</button>`) + `<main id="rlist"><div class="empty">...</div></main>`;
  document.getElementById('addR').onclick = () => ruleForm();
  const { items } = await api('/auto-replies');
  const el = document.getElementById('rlist'); if (!el) return;
  const scope = { messages: 'الرسائل', comments: 'التعليقات', both: 'الرسائل والتعليقات' };
  el.innerHTML = `<div class="help" style="margin:0 0 12px">إذا رسالة أو تعليق بيه كلمة من الكلمات، ينرسل الرد فوراً بدون الذكاء. بالتعليقات: يرد على التعليق ويرسل للزبون رسالة خاص.</div>` + (items.length ? `<div class="list">${items.map((r) => `
    <div class="li" data-id="${r.id}"><div class="main">
      <div class="name">${esc(r.keywords.join('، '))}</div>
      <div class="sub">${esc(r.reply || r.publicReply)}</div>
      <div><span class="pill ${r.active !== false ? 'new' : 'cancelled'}">${r.active !== false ? 'فعّال' : 'متوقف'}</span> <span class="muted">${scope[r.scope]} • ${n(r.hits || 0)} مرة</span></div>
    </div><div class="chev">‹</div></div>`).join('')}</div>` : '<div class="empty">ماكو ردود تلقائية.<br>مثال: كلمة "السعر" بالتعليقات ← رسالة خاص بالأسعار.</div>');
  el.onclick = (e) => { const li = e.target.closest('.li'); if (li) ruleForm(items.find((x) => x.id === li.dataset.id)); };
}

function ruleForm(r) {
  const isNew = !r; r = r || { scope: 'both', active: true, keywords: [] };
  sheet(`<h2>${isNew ? 'رد تلقائي جديد' : 'تعديل الرد'}</h2><form id="rf">
    <label class="f"><span>الكلمات (افصل بينها بفارزة)</span><input class="in" name="keywords" value="${esc(r.keywords.join('، '))}" placeholder="السعر، بكم، تفاصيل" required></label>
    <label class="check"><input type="checkbox" name="exact" ${r.exact ? 'checked' : ''}> الرسالة لازم تكون نفس الكلمة بالضبط</label>
    <label class="f"><span>وين يشتغل</span><select class="in" name="scope">
      <option value="both" ${r.scope === 'both' ? 'selected' : ''}>الرسائل والتعليقات</option>
      <option value="messages" ${r.scope === 'messages' ? 'selected' : ''}>الرسائل فقط</option>
      <option value="comments" ${r.scope === 'comments' ? 'selected' : ''}>التعليقات فقط</option></select></label>
    <label class="f"><span>الرد (رسالة خاص)</span><textarea class="in" name="reply">${esc(r.reply)}</textarea></label>
    <label class="f"><span>رد علني على التعليق (اختياري)</span><input class="in" name="publicReply" value="${esc(r.publicReply)}" placeholder="دزينالك التفاصيل خاص ❤️"></label>
    <label class="check"><input type="checkbox" name="active" ${r.active !== false ? 'checked' : ''}> فعّال</label>
    <div style="display:flex;gap:8px"><button class="btn" style="flex:1">حفظ</button>${isNew ? '' : '<button type="button" class="btn danger" id="del">حذف</button>'}</div>
  </form>`, (el, close) => {
    el.querySelector('#rf').onsubmit = async (e) => {
      e.preventDefault();
      const f = Object.fromEntries(new FormData(e.target));
      f.exact = !!f.exact; f.active = !!f.active;
      try { await api(isNew ? '/auto-replies' : '/auto-replies/' + r.id, { method: isNew ? 'POST' : 'PATCH', body: f }); close(); toast('انحفظ'); auto(); } catch (err) { toast(err.message, true); }
    };
    const d = el.querySelector('#del');
    if (d) d.onclick = async () => { if (!confirm('تحذف الرد؟')) return; await api('/auto-replies/' + r.id, { method: 'DELETE' }); close(); auto(); };
  });
}

// ---------------- settings ----------------
const ACCOUNTS = [
  { k: 'messenger', icon: '💬', name: 'فيسبوك ماسنجر', color: '#1877f2' },
  { k: 'instagram', icon: '📸', name: 'انستغرام', color: '#d6249f' },
  { k: 'whatsapp', icon: '🟢', name: 'واتساب', color: '#25d366' },
  { k: 'tiktok', icon: '🎵', name: 'تيك توك', color: '#111' },
];

async function settings() {
  $app.innerHTML = header('الإعدادات', `<button class="act" id="logout">خروج</button>`) + `<main id="sbox"><div class="empty">...</div></main>`;
  document.getElementById('logout').onclick = async () => { await api('/logout', { method: 'POST', body: {} }); showLogin(); };
  const s = await api('/settings');
  const el = document.getElementById('sbox'); if (!el) return;
  const lock = (k) => (s.locked.includes(k) ? 'disabled title="مضبوط من متغيرات البيئة"' : '');
  const inp = (k, label, attrs = '') => `<label class="f"><span>${label}</span><input class="in" name="${k}" value="${esc(s[k])}" ${attrs} ${lock(k)}></label>`;
  const admin = state.me.role === 'admin';
  const enabledKey = { messenger: 'enableMessenger', instagram: 'enableInstagram', whatsapp: 'enableWhatsapp' };

  const accFields = {
    messenger: `
      ${inp('metaPageToken', 'Page Access Token', 'dir="ltr" autocomplete="off"')}
      ${inp('metaPageId', 'Page ID (رقم الصفحة)', 'dir="ltr"')}
      ${inp('metaAppSecret', 'App Secret', 'dir="ltr" autocomplete="off"')}
      <div class="help">من developers.facebook.com ← تطبيقك ← Messenger ← Settings. اشترك بالـ Webhook بـ: messages, message_echoes, feed.</div>`,
    instagram: `
      ${inp('metaIgId', 'Instagram Account ID', 'dir="ltr"')}
      <div class="help">انستغرام يستخدم نفس Page Access Token مال الفيسبوك. لازم حساب الانستا يكون Business أو Creator ومربوط بالصفحة. اشترك بالـ Webhook بـ: messages, comments.</div>`,
    whatsapp: `
      ${inp('waPhoneNumberId', 'Phone Number ID', 'dir="ltr"')}
      ${inp('waToken', 'Access Token (دائمي من System User)', 'dir="ltr" autocomplete="off"')}
      ${inp('waAppSecret', 'App Secret (بس إذا واتساب بتطبيق ميتا ثاني)', 'dir="ltr" autocomplete="off"')}
      <div class="help">من developers.facebook.com ← تطبيقك ← WhatsApp ← API Setup. حط نفس رابط الـ Webhook والـ Verify Token اللي فوك، واشترك بـ: messages.<br>⚠️ الرقم اللي تربطه ما يبقى شغال على تطبيق واتساب العادي (إلا إذا تستخدم ميزة Coexistence بواتساب بزنس).</div>`,
    tiktok: `
      ${inp('tiktokUsername', 'اسم حسابك بتيك توك', 'dir="ltr" placeholder="@yourshop"')}
      <div class="help">⚠️ تيك توك ما فاتح للرسائل الخاصة API للعموم. الربط متاح بس لشركاء تيك توك المعتمدين. خزّن حسابك هنا، وأول ما تفتح تيك توك الربط نفعّله. هسه حط بالبايو رابط الواتساب أو الانستا حتى الزبائن يراسلونك هناك والوكيل يرد.</div>`,
  };

  const accountCard = (a) => {
    const on = a.k !== 'tiktok' && s.connected[a.k];
    const count = s.channelCounts[a.k] || 0;
    const status = a.k === 'tiktok' ? '<span class="pill shipped">قريباً</span>' : on ? '<span class="pill new">مربوط</span>' : '<span class="pill cancelled">مو مربوط</span>';
    return `<div class="acc" data-acc="${a.k}">
      <div class="acc-head">
        <div class="acc-ico" style="background:${a.color}">${a.icon}</div>
        <div style="flex:1"><div style="font-weight:800">${a.name}</div><div class="muted">${status} ${count ? `• ${n(count)} محادثة` : ''}</div></div>
        <span class="chev acc-arrow">‹</span>
      </div>
      <div class="acc-body hidden">
        ${enabledKey[a.k] ? `<label class="check"><input type="checkbox" name="${enabledKey[a.k]}" ${s[enabledKey[a.k]] !== false ? 'checked' : ''}> الوكيل يرد على ${a.name}</label>` : ''}
        ${accFields[a.k]}
        ${a.k !== 'tiktok' ? `<button type="button" class="btn ghost sm" data-check="${a.k}">🔌 فحص الاتصال</button><div class="help check-out" style="margin-top:8px"></div>` : ''}
      </div>
    </div>`;
  };

  el.innerHTML = `<form id="sf">
    ${admin ? `<section class="card">
      <div class="sec-title">🔗 الحسابات</div>
      <div class="help">اربط حساباتك حتى الوكيل يرد على زبائنك. اضغط على أي حساب حتى تفتحه، وبعد ما تحط المعلومات اضغط "حفظ الإعدادات" وبعدها "فحص الاتصال".</div>
      ${ACCOUNTS.map(accountCard).join('')}
      <div class="sec-title" style="margin-top:16px;font-size:14px">رابط الـ Webhook (لفيسبوك وانستغرام وواتساب)</div>
      <label class="f"><div class="copy"><input class="in" readonly value="${esc(s.webhookUrl)}"><button type="button" class="btn ghost sm" data-copy="${esc(s.webhookUrl)}">نسخ</button></div></label>
      <label class="f"><span>Verify Token</span><div class="copy"><input class="in" name="metaVerifyToken" value="${esc(s.metaVerifyToken)}" ${lock('metaVerifyToken')}><button type="button" class="btn ghost sm" data-copy="${esc(s.metaVerifyToken)}">نسخ</button></div></label>
    </section>` : ''}

    <section class="card">
      <div class="sec-title">🏪 معلومات المتجر</div>
      <div class="help">الوكيل يرد على الزبائن من هاي المعلومات. كل ما تكتب تفاصيل أكثر، يجاوب أحسن. (الألوان والقياسات والوصف لكل منتج تكتبها من تبويب المنتجات.)</div>
      ${inp('storeName', 'اسم المتجر')}
      <label class="f"><span>معلومات المتجر</span><textarea class="in" name="storeInfo" rows="9" placeholder="مثال:
- نبيع ملابس رجالية ونسائية
- التوصيل لكل محافظات العراق خلال 1-3 أيام
- الدفع عند الاستلام
- التبديل خلال 3 أيام إذا القياس ما ضبط
- أوقات الدوام: 10 الصبح لـ 10 بالليل
- العنوان: بغداد - الكرادة">${esc(s.storeInfo)}</textarea></label>
      <div class="two">${inp('deliveryBaghdad', 'توصيل بغداد (د.ع)', 'type="number" inputmode="numeric"')}${inp('deliveryProvinces', 'توصيل المحافظات (د.ع)', 'type="number" inputmode="numeric"')}</div>
      <button type="button" class="btn ghost block" id="toProducts">📦 إدارة المنتجات (الألوان، القياسات، الوصف)</button>
    </section>

    <section class="card">
      <div class="sec-title">🤖 الوكيل الذكي</div>
      <label class="f"><span>تعليمات للوكيل (الأسلوب واللهجة)</span><textarea class="in" name="aiInstructions" rows="5">${esc(s.aiInstructions)}</textarea></label>
      ${inp('replyDelaySeconds', 'ينتظر كم ثانية قبل ما يرد (حتى يجمع رسائل الزبون)', 'type="number" min="0"')}
      <label class="check"><input type="checkbox" name="staffReplyTakesOver" ${s.staffReplyTakesOver ? 'checked' : ''}> إذا موظف رد من صندوق ميتا، الوكيل يوكف بهذيج المحادثة</label>
      ${admin ? `${inp('anthropicApiKey', 'مفتاح Claude API', 'dir="ltr" autocomplete="off"')}
      <div class="help">من console.anthropic.com ← API Keys.</div>
      <div class="two">${inp('model', 'الموديل', 'dir="ltr"')}
      <label class="f"><span>مستوى التفكير</span><select class="in" name="effort">${['low', 'medium', 'high'].map((e) => `<option ${s.effort === e ? 'selected' : ''}>${e}</option>`).join('')}</select></label></div>` : ''}
    </section>
    <button class="btn block save-sticky">💾 حفظ الإعدادات</button>
  </form>
  <section class="card">
    <div class="sec-title">🔒 تغيير كلمة المرور</div>
    <form id="pw"><label class="f"><span>الحالية</span><input class="in" type="password" name="current"></label>
    <label class="f"><span>الجديدة</span><input class="in" type="password" name="next"></label><button class="btn ghost block">تغيير</button></form>
  </section>
  ${admin ? `<section class="card">
    <div class="sec-title">👥 الموظفين</div>
    ${s.users.map((u) => `<div class="log-item"><span>${esc(u.username)} <span class="muted">${u.role === 'admin' ? 'مدير' : 'موظف'}</span></span>${u.username !== state.me.username ? `<button class="btn danger sm" data-del="${u.id}">حذف</button>` : ''}</div>`).join('')}
    <form id="uf" style="margin-top:12px"><div class="two"><input class="in" name="username" placeholder="اسم المستخدم"><input class="in" name="password" type="password" placeholder="كلمة المرور"></div><button class="btn ghost block" style="margin-top:8px">+ إضافة موظف</button></form>
  </section>` : ''}`;

  el.querySelectorAll('.acc-head').forEach((h) => (h.onclick = () => {
    const acc = h.parentElement;
    acc.querySelector('.acc-body').classList.toggle('hidden');
    acc.classList.toggle('open');
  }));
  el.querySelectorAll('[data-check]').forEach((b) => (b.onclick = async () => {
    const out = b.nextElementSibling;
    out.textContent = '...جاري الفحص'; out.style.color = '';
    try { const r = await api('/accounts/check', { method: 'POST', body: { kind: b.dataset.check } }); out.textContent = '✅ ' + r.text; out.style.color = 'var(--mint)'; }
    catch (err) { out.textContent = '❌ ' + err.message; out.style.color = 'var(--red)'; }
  }));
  document.getElementById('toProducts').onclick = () => go('products');
  el.querySelectorAll('[data-copy]').forEach((b) => (b.onclick = () => { navigator.clipboard.writeText(b.dataset.copy); toast('انسخ'); }));
  document.getElementById('sf').onsubmit = async (e) => {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.target));
    for (const k of ['staffReplyTakesOver', 'enableMessenger', 'enableInstagram', 'enableWhatsapp']) {
      if (k === 'staffReplyTakesOver' || e.target.querySelector(`[name=${k}]`)) f[k] = !!f[k];
    }
    try { await api('/settings', { method: 'PUT', body: f }); toast('انحفظت الإعدادات'); settings(); } catch (err) { toast(err.message, true); }
  };
  document.getElementById('pw').onsubmit = async (e) => {
    e.preventDefault();
    try { await api('/password', { method: 'POST', body: Object.fromEntries(new FormData(e.target)) }); toast('تغيرت كلمة المرور'); e.target.reset(); } catch (err) { toast(err.message, true); }
  };
  const uf = document.getElementById('uf');
  if (uf) uf.onsubmit = async (e) => {
    e.preventDefault();
    try { await api('/users', { method: 'POST', body: Object.fromEntries(new FormData(e.target)) }); toast('انضاف'); settings(); } catch (err) { toast(err.message, true); }
  };
  el.querySelectorAll('[data-del]').forEach((b) => (b.onclick = async () => { if (!confirm('تحذف المستخدم؟')) return; await api('/users/' + b.dataset.del, { method: 'DELETE' }); settings(); }));
}

start();
