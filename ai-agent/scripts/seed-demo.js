// Fills the database with sample products, chats and orders so you can see the dashboard working.
// Usage: npm run demo   (only on an empty / test database)
import * as DB from '../lib/db.js';

const db = DB.load();
if (db.orders.length || db.conversations.length) {
  console.log('Database already has data; demo not added.');
  process.exit(0);
}
const products = [
  { id: 'p-tshirt', name: 'تيشيرت قطن', price: 15000, variants: 'M, L, XL, XXL - أسود، أبيض، زيتوني', description: 'قطن 100% تركي' },
  { id: 'p-hoodie', name: 'هودي شتوي', price: 29000, variants: 'L, XL, XXL - أسود، رمادي', description: 'قماش ثقيل مبطن' },
  { id: 'p-jeans', name: 'بنطرون جينز', price: 25000, variants: '30 إلى 38 - أزرق، أسود', description: 'سليم فت' },
  { id: 'p-cap', name: 'كاب', price: 9000, variants: 'أسود، بيج', description: '' },
];
for (const p of products) db.products.push({ ...p, image: '', inStock: true, active: true, createdAt: Date.now() });
db.autoReplies.push({ id: DB.id(), keywords: ['السعر', 'بكم', 'شكد سعره'], reply: 'هلا بيك ❤️ التيشيرت 15 ألف، الهودي 29 ألف، الجينز 25 ألف. شنو يعجبك؟', publicReply: 'دزينالك الأسعار خاص ❤️', scope: 'comments', exact: false, active: true, hits: 37 });

const names = ['علي حسين', 'مصطفى كريم', 'زينب عباس', 'حسن جاسم', 'نور محمد', 'سجاد علي', 'مريم قاسم', 'أحمد ستار', 'فاطمة رعد', 'حيدر سلام'];
const govs = ['بغداد', 'بغداد', 'البصرة', 'النجف', 'كربلاء', 'بابل', 'الديوانية', 'ذي قار'];
const r = (a) => a[Math.floor(Math.random() * a.length)];
const now = Date.now();
for (let i = 0; i < 160; i++) {
  const at = now - Math.random() * 30 * 86400000;
  const channel = Math.random() < 0.6 ? 'messenger' : 'instagram';
  const name = r(names);
  const conv = { id: DB.id(), channel, psid: 'demo' + i, name, mode: 'ai', handoff: null, unread: 0, createdAt: at, lastAt: at + 60000, lastText: 'تسلم ❤️', lastFrom: 'customer' };
  db.conversations.push(conv);
  db.messages.push({ id: DB.id(), convId: conv.id, from: 'customer', text: 'هلا عندكم هودي؟', at });
  db.messages.push({ id: DB.id(), convId: conv.id, from: 'ai', text: 'هلا بيك ❤️ إي متوفر هودي شتوي بـ 29 ألف، القياسات L و XL و XXL. يا لون يعجبك؟', at: at + 5000 });
  db.messages.push({ id: DB.id(), convId: conv.id, from: 'customer', text: 'تسلم ❤️', at: at + 60000 });
  const roll = Math.random();
  if (roll < 0.15) {
    conv.mode = 'human';
    const by = Math.random() < 0.6 ? 'team' : 'ai';
    conv.handoff = { by, at: at + 70000, reason: by === 'ai' ? 'الزبون يسأل عن طلب سابق' : 'حوّلها موظف من الصندوق' };
    db.handoffs.push({ convId: conv.id, by, at: at + 70000, reason: conv.handoff.reason });
  } else if (roll < 0.75) {
    const p = r(products);
    const qty = Math.random() < 0.8 ? 1 : 2;
    const gov = r(govs);
    const delivery = gov === 'بغداد' ? 5000 : 6000;
    const items = [{ productId: p.id, name: p.name, variant: 'XL - أسود', qty, price: p.price }];
    const subtotal = p.price * qty;
    db.orders.push({ id: DB.id(), number: ++db.seq.order, convId: conv.id, channel, customerName: name, phone: '07' + String(Math.floor(700000000 + Math.random() * 99999999)), governorate: gov, address: 'قرب الجامع', notes: '', items, subtotal, delivery, total: subtotal + delivery, status: r(['new', 'confirmed', 'shipped', 'delivered', 'delivered', 'cancelled']), source: 'ai', createdAt: at + 120000 });
  }
}
db.aiLog.push({ at: now - 12 * 86400000, user: 'admin', on: true });
DB.saveNow();
console.log('Demo data added: 4 products, 160 chats, orders and hand-offs.');
