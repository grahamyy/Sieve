import { createServer } from 'node:http';
import { join, dirname } from 'node:path';
import { gzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { createHmac } from 'node:crypto';
import { CONFIG, EXAMPLE_WINNERS, PAGES } from './config.js';
import { loadEnv, makeApi, makeDex } from './src/env.js';
import { Store } from './src/store.js';
import { Scanner, REFRESH_GAP, CHART_FRAMES } from './src/scanner.js';
import { makeNotifier } from './src/notify.js';
import { makeAuth, loginPage, setupPage, lockedPage } from './src/web.js';
import { keyLink } from './src/keylink.js';
import { ASSETS } from './src/assets.js';
import { isMint, sleep, nowSec } from './src/util.js';
import { TradeLog } from './src/tradelog.js';
import { Winner, RULE } from './src/winner.js';
import { TEST } from './src/winnertest.js';
import { Study } from './src/study.js';
import { Pull } from './src/pull.js';
import { WalletBook } from './src/wallets.js';
import { Trials } from './src/trials.js';
import { LiveWallets } from './src/live.js';
import { FIELDS, applyRules, mergeRules, shows, valuesOf, upgradeRules, withoutPage } from './src/filters.js';

const root = (p) => fileURLToPath(new URL(p, import.meta.url));
loadEnv(root('./.env'));

const PASSWORD = process.env.APP_PASSWORD;
const HOSTED = Boolean(process.env.RAILWAY_PROJECT_ID);
// Opt-in only: no sign-in, so anyone who has the web address can view the scanner.
const OPEN = HOSTED && !PASSWORD && process.env.OPEN_ACCESS === 'true';
// Hosted without a good password (and not opted in): show setup steps and nothing else.
const LOCKED = HOSTED && !OPEN && !(PASSWORD?.length >= 10);
const HOST = process.env.HOST || (PASSWORD || HOSTED ? '0.0.0.0' : '127.0.0.1');
const PORT = Number(process.env.PORT) || 8787;
const LOCAL = HOST === '127.0.0.1' || HOST === 'localhost';
const die = (message) => { console.error(message); process.exit(1); };
if (!LOCKED && !OPEN && !LOCAL && !PASSWORD) die('Set APP_PASSWORD before exposing the scanner beyond this computer.');
if (!LOCKED && !OPEN && !LOCAL && PASSWORD.length < 10) die('APP_PASSWORD needs at least 10 characters.');

// A Railway volume, if attached, keeps history across restarts.
const volume = process.env.RAILWAY_VOLUME_MOUNT_PATH;
const store = new Store(process.env.STATE_FILE || (volume ? join(volume, 'state.json') : root('./data/state.json')));
const auth = makeAuth(PASSWORD);
// Hosted alerts work without another setting: the ntfy topic comes from the secret API key.
const key = process.env.GMGN_API_KEY;
if (HOSTED && key && !process.env.NTFY_TOPIC) {
  process.env.NTFY_TOPIC = `sieve-${createHmac('sha256', key).update('ntfy-topic').digest('hex').slice(0, 20)}`;
}
const notifier = makeNotifier();
// Your saved filter rules on top of the defaults. The scanner reads this object live.
const rules = mergeRules(CONFIG, upgradeRules(store.data.rules), {}).changed;
const live = structuredClone(CONFIG);
applyRules(live, CONFIG, rules);
store.data.rules = rules;
const scanner = key && !LOCKED
  ? new Scanner({ api: makeApi(), dex: makeDex(), store, config: live, notify: notifier.signal, tradeLog: new TradeLog(join(dirname(store.file), 'trades.jsonl')), study: new Study(join(dirname(store.file), 'study3.jsonl')),
    book: new WalletBook(join(dirname(store.file), 'walletbook.json')), trials: new Trials(join(dirname(store.file), 'trials12.jsonl'), RULE), winner: new Winner(join(dirname(store.file), 'winnermodel.json')) })
  : null;
const pull = scanner ? new Pull({ dir: join(dirname(store.file), 'lab'), api: scanner.api, rows: root('./lab/poolrows.csv') }) : null;
// What the running test compares. Each is a plain yes or no about a coin when it was written down.
const SIGNALS = [
  { name: 'Alpha score 90 and up', has: (f) => f.win >= 90 },
  { name: 'Alpha score 50 to 89', has: (f) => f.win >= 50 && f.win < 90 },
  { name: 'Alpha score under 50', has: (f) => f.win < 50 },
  { name: 'Old Alpha score 80 and up', has: (f) => f.was >= 80 },
  { name: 'A followed wallet was in', has: (f) => f.proven >= 1 },
  { name: 'Two or more were in', has: (f) => f.proven >= 2 },
];
const setup = scanner ? null : (LOCKED ? lockedPage : setupPage)(keyLink());

// Needed before sign-in so the iPhone can show the home screen icon.
const PUBLIC = {
  '/manifest.webmanifest': 'application/manifest+json',
  '/icon-180.png': 'image/png',
  '/icon-512.png': 'image/png',
};

function send(res, code, body, type = 'application/json', headers = {}) {
  res.writeHead(code, {
    'Content-Type': type,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy': "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; img-src 'self'; manifest-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
    ...headers,
  });
  res.end(type === 'application/json' && !Buffer.isBuffer(body) ? JSON.stringify(body) : body);
}
const html = (res, code, body) => send(res, code, body, 'text/html; charset=utf-8');

async function readBody(req) {
  let raw = '';
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > 10_000) throw new Error('Request too large');
  }
  return raw;
}

// On an open page strangers can press buttons too, so cap how often they work.
const recent = {};
function allowed(name, max, windowMs) {
  if (!OPEN) return true;
  const now = Date.now();
  recent[name] = (recent[name] || []).filter((t) => now - t < windowMs);
  if (recent[name].length >= max) return false;
  recent[name].push(now);
  return true;
}

// Each page gets its own allowance. Smart buys are listed by their newest buy,
// and drop off when they are older than the window or the wallets have sold.
function listed() {
  const since = nowSec() - live.smart.windowMin * 60;
  const counts = {};
  const now = nowSec();
  // A coin you were alerted to stays on show for six hours after its wallets sell, marked as sold.
  const onShow = (s) => (s.lastBuy ?? s.at) >= since && (!s.exited || (s.exitReason !== 'cap' && !s.quiet && now - (s.exitedAt ?? 0) < 6 * 3600));
  const seen = new Map(); // one card per screen and coin: the newest, with how often it has alerted
  return store.data.signals
    .filter((s) => shows(s, store.data.rules) && (s.lane === 'smart' ? onShow(s) : now - s.lastSeen < 24 * 3600))
    .sort((a, b) => (b.lastBuy ?? b.at) - (a.lastBuy ?? a.at))
    .filter((s) => {
      const key = `${s.lane}:${s.mint}`;
      const first = seen.get(key);
      if (first) { first.times += 1; return false; }
      const copy = { ...s, times: 1 };
      seen.set(key, copy);
      return true;
    })
    .map((s) => seen.get(`${s.lane}:${s.mint}`))
    .sort((a, b) => b.score - a.score) // the page orders by score, so the cut keeps the best
    .filter((s) => (counts[s.lane] = (counts[s.lane] ?? 0) + 1) <= 100);
}

async function handle(req, res) {
  // Without a password, only answer to this computer's own name (blocks DNS rebinding).
  if (!PASSWORD && !HOSTED && !/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(req.headers.host || '')) {
    return send(res, 403, { error: 'Open this as localhost' });
  }
  const { pathname, searchParams } = new URL(req.url, 'http://x');
  const get = req.method === 'GET';
  if (get && pathname === '/favicon.ico') return send(res, 200, ASSETS['icon-180.png'], 'image/png');
  if (get && Object.hasOwn(PUBLIC, pathname)) return send(res, 200, ASSETS[pathname.slice(1)], PUBLIC[pathname]);

  if (LOCKED) {
    return get && pathname === '/' ? html(res, 200, setup) : send(res, 401, { error: 'Locked until APP_PASSWORD is set' });
  }

  if (req.method === 'POST' && pathname === '/login') {
    const given = new URLSearchParams(await readBody(req)).get('password') || '';
    const r = auth.login(given, req.headers['x-forwarded-proto'] === 'https');
    if (r.status !== 303) return html(res, r.status, loginPage(r.message));
    return send(res, 303, '', 'text/plain', { Location: '/', ...(r.cookie && { 'Set-Cookie': r.cookie }) });
  }
  if (!auth.signedIn(req)) {
    return get && pathname === '/' ? html(res, 200, loginPage()) : send(res, 401, { error: 'Sign in again' });
  }

  if (get && pathname === '/') return html(res, 200, setup ?? ASSETS['index.html']);
  if (!scanner) return send(res, 503, { error: 'Add your GMGN API key first' });

  if (get && pathname === '/api/state') {
    const data = {
      signals: listed(),
      filters: { fields: FIELDS, rules: valuesOf(live), changed: Object.keys(store.data.rules) },
      scoreboard: store.scoreboard(),
      winnerTest: { ...TEST, rule: RULE, ready: scanner.winner.ready },
      wallets: store.data.wallets,
      followed: scanner.followed(),
      live: scanner.live?.status(),
      trials: scanner.trials.report(SIGNALS),
      scores: scanner.scores,
      status: scanner.status,
      rejects: scanner.rejects,
      verdicts: scanner.verdicts,
      examples: EXAMPLE_WINNERS,
      volume: { high: live.retrace.highVolume24h, min: live.retrace.minVolume24h },
      // Anyone who knows the topic can push messages to your phone: never show it on an open page.
      alerts: { ...notifier.channels, topic: OPEN ? undefined : process.env.NTFY_TOPIC },
      open: OPEN,
    };
    // The list can be long and the page asks every few seconds, so it is compressed.
    if (!/\bgzip\b/.test(req.headers['accept-encoding'] || '')) return send(res, 200, data);
    return send(res, 200, gzipSync(JSON.stringify(data)), 'application/json', { 'Content-Encoding': 'gzip', Vary: 'Accept-Encoding' });
  }
  // Backtest of past charts. ?zone=1 keeps hours inside your retrace zone, ?live=1 hours after Sieve first saw the coin.
  if (get && pathname === '/api/study') {
    const zone = searchParams.get('zone'), liveOnly = searchParams.get('live');
    const part = searchParams.get('part');
    const got = scanner.study.summary((s) => (!zone || s.reclaim || (s.retrace >= live.retrace.zoneLow && s.retrace <= live.retrace.zoneHigh)) && (!liveOnly || s.live));
    return send(res, 200, part ? { all: got.all, coins: got.coins, [part]: got.tables[part] } : got);
  }
  if (get && pathname === '/api/lab') {
    const file = searchParams.get('file');
    if (!file) return send(res, 200, pull.status());
    return send(res, 200, await pull.page(file, Number(searchParams.get('part')) || 0, Number(searchParams.get('from')) || 0, Number(searchParams.get('size')) || 44000), 'text/plain; charset=utf-8');
  }
  if (get && pathname === '/api/chart') {
    const mint = searchParams.get('mint');
    const frame = searchParams.get('tf');
    if (!isMint(mint) || !Object.hasOwn(CHART_FRAMES, frame)) return send(res, 400, { error: 'Unknown chart' });
    const rows = scanner.chart(mint, frame, () => allowed('chart', 200, 600_000));
    if (!rows) return send(res, 429, { error: 'Too many charts at once. Wait a few minutes.' });
    return send(res, 200, { candles: await rows });
  }
  // JSON-only POSTs: other websites cannot send these without permission.
  if (req.method === 'POST' && req.headers['content-type']?.startsWith('application/json')) {
    const body = JSON.parse(await readBody(req) || '{}');
    if (pathname === '/api/check') {
      if (!isMint(body.address)) return send(res, 400, { error: 'That is not a Solana token address' });
      if (!allowed('check', 30, 600_000)) return send(res, 429, { error: 'Too many checks. Wait a few minutes.' });
      return send(res, 200, await scanner.explain(body.address));
    }
    if (pathname === '/api/refresh') {
      if (!Object.hasOwn(REFRESH_GAP, body.lane)) return send(res, 400, { error: 'Unknown page' });
      const scan = scanner.refresh(body.lane);
      if (scan) await Promise.race([scan, sleep(20_000)]); // a long scan carries on by itself
      return send(res, 200, { skipped: !scan, status: scanner.status[body.lane] });
    }
    if (pathname === '/api/rules') {
      if (body.reset !== undefined && !PAGES.includes(body.reset)) return send(res, 400, { error: 'Reload the page and try again' });
      const current = body.reset ? withoutPage(store.data.rules, body.reset) : store.data.rules;
      const { changed, errors } = mergeRules(CONFIG, current, body.reset ? {} : body.values);
      if (errors.length) return send(res, 400, { error: errors.join('. ') });
      const highlight = live.retrace.highVolume24h;
      const before = valuesOf(live);
      store.data.rules = changed;
      applyRules(live, CONFIG, changed);
      const after = valuesOf(live);
      const edited = new Set(FIELDS.filter((f) => before[f.id] !== after[f.id]).map((f) => f.section));
      if (live.retrace.highVolume24h !== highlight) {
        for (const s of store.data.signals) {
          if (s.volume24h !== undefined) s.highVolume = s.volume24h >= live.retrace.highVolume24h;
        }
      }
      store.save();
      scanner.rulesChanged([...edited]);
      return send(res, 200, { rules: valuesOf(live) });
    }
    if (pathname === '/api/learn') {
      if (OPEN) return send(res, 403, { error: 'Changing watched wallets needs a password' });
      const mints = (Array.isArray(body.addresses) ? body.addresses : []).filter(isMint).slice(0, 20);
      if (mints.length < 2) return send(res, 400, { error: 'Need at least 2 winning coins' });
      return send(res, 200, { wallets: await scanner.learnWallets(mints) });
    }
    if (pathname === '/api/test-alert') {
      if (!allowed('alert', 1, 60_000)) return send(res, 429, { error: 'Wait a minute' });
      return send(res, 200, { ok: await notifier.send('Sieve test', 'Alerts are working.') });
    }
  }
  send(res, 404, { error: 'Not found' });
}

createServer((req, res) => handle(req, res).catch((e) => {
  console.error(e.message);
  send(res, 500, { error: e.message });
})).listen(PORT, HOST, () => {
  console.log(`Sieve running on port ${PORT}`);
  if (!scanner) return console.log('No GMGN_API_KEY yet: open the app for setup steps.');
  scanner.start();
  setTimeout(() => pull.start(), 30_000);
  if (process.env.HELIUS_API_KEY) scanner.listen(new LiveWallets({ key: process.env.HELIUS_API_KEY.trim(), wallets: () => scanner.followed().map((w) => w.address), solUsd: () => scanner.solUsd(), onTrade: (t) => scanner.heard(t) }));
  // The open page cannot show or change these, so report one and learn the other here.
  if (OPEN && process.env.NTFY_TOPIC) console.log(`ntfy topic (keep private): ${process.env.NTFY_TOPIC}`);
  if (OPEN && !store.data.wallets.length) {
    // Retried until it succeeds: there is no button for this on an open page.
    const learn = () => scanner.learnWallets(EXAMPLE_WINNERS)
      .then((w) => console.log(`Learned ${w.length} wallets from the example coins`))
      .catch((e) => {
        console.error(`[learn] ${e.message}`);
        setTimeout(learn, 300_000).unref();
      });
    learn();
  }
});
