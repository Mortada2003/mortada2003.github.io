// Simple JSON-file database. Fine for one shop (tens of thousands of messages).
// Writes are debounced and atomic (write to temp file, then rename).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const DATA_DIR = process.env.DATA_DIR || path.join(process.cwd(), 'data');
const FILE = path.join(DATA_DIR, 'db.json');

export const DEFAULT_SETTINGS = {
  storeName: 'متجري',
  aiEnabled: true,
  // What the AI knows about the shop
  storeInfo: 'متجر ملابس أونلاين بالعراق. التوصيل لكل المحافظات خلال 1-3 أيام. الدفع عند الاستلام.',
  aiInstructions:
    'احجي باللهجة العراقية، بأسلوب لطيف ومختصر. لا تكتب رسائل طويلة. إذا الزبون سأل عن شي مو موجود بالمنتجات أو المعلومات، قله راح يتواصل وياك موظف.',
  deliveryBaghdad: 5000,
  deliveryProvinces: 6000,
  currency: 'د.ع',
  replyDelaySeconds: 4, // wait so several quick customer messages get one answer
  staffReplyTakesOver: true, // a staff reply from Meta inbox moves the chat to the team
  // Claude
  anthropicApiKey: '',
  model: 'claude-opus-5-5',
  effort: 'low',
  // Meta
  metaVerifyToken: '',
  metaAppSecret: '',
  metaPageToken: '',
  metaPageId: '',
  metaIgId: '',
  graphVersion: 'v21.0',
  // Channels: which ones the AI answers
  enableMessenger: true,
  enableInstagram: true,
  enableWhatsapp: true,
  // WhatsApp Cloud API
  waPhoneNumberId: '',
  waToken: '',
  waAppSecret: '', // only if WhatsApp is on a different Meta app
  // TikTok (no public DM API yet; kept for the account card)
  tiktokUsername: '',
};

let db = null;
let saveTimer = null;

function fresh() {
  return {
    settings: { ...DEFAULT_SETTINGS, metaVerifyToken: crypto.randomBytes(12).toString('hex') },
    users: [],
    sessions: {},
    conversations: [],
    messages: [],
    orders: [],
    products: [],
    autoReplies: [],
    handoffs: [], // {convId, by:'ai'|'team', at, reason, user}
    aiLog: [], // {at, user, on}
    seq: { order: 1000 },
  };
}

export function load() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  if (fs.existsSync(FILE)) {
    db = JSON.parse(fs.readFileSync(FILE, 'utf8'));
    const base = fresh();
    for (const k of Object.keys(base)) if (db[k] === undefined) db[k] = base[k];
    db.settings = { ...DEFAULT_SETTINGS, ...db.settings };
  } else {
    db = fresh();
    saveNow();
  }
  return db;
}

export function get() {
  if (!db) load();
  return db;
}

export function saveNow() {
  clearTimeout(saveTimer);
  saveTimer = null;
  const tmp = FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(db));
  fs.renameSync(tmp, FILE);
}

export function save() {
  if (saveTimer) return;
  saveTimer = setTimeout(saveNow, 300);
}

export function id() {
  return crypto.randomBytes(8).toString('hex');
}

// Settings: environment variables win over stored values for secrets.
const ENV_MAP = {
  anthropicApiKey: 'ANTHROPIC_API_KEY',
  metaVerifyToken: 'META_VERIFY_TOKEN',
  metaAppSecret: 'META_APP_SECRET',
  metaPageToken: 'META_PAGE_TOKEN',
  metaPageId: 'META_PAGE_ID',
  metaIgId: 'META_IG_ID',
  model: 'CLAUDE_MODEL',
  waPhoneNumberId: 'WA_PHONE_NUMBER_ID',
  waToken: 'WA_TOKEN',
  waAppSecret: 'WA_APP_SECRET',
};

export function setting(key) {
  const env = ENV_MAP[key] && process.env[ENV_MAP[key]];
  return env || get().settings[key];
}

export function envLocked(key) {
  return Boolean(ENV_MAP[key] && process.env[ENV_MAP[key]]);
}

process.on('SIGINT', () => { if (db) saveNow(); process.exit(0); });
process.on('SIGTERM', () => { if (db) saveNow(); process.exit(0); });
