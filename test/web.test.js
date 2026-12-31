import { test } from 'node:test';
import { editCode } from '../src/filters.js';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer, request } from 'node:http';
import { fileURLToPath } from 'node:url';

const serverFile = process.env.SERVER_FILE || fileURLToPath(new URL('../server.js', import.meta.url));
const freePort = () => new Promise((resolve) => {
  const s = createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
});

async function start(extra) {
  const port = await freePort();
  const env = { PATH: process.env.PATH, PORT: String(port), STATE_FILE: `/tmp/sieve-web-${port}.json`, ...extra };
  const child = spawn(process.execPath, [serverFile], { env });
  let out = '';
  await new Promise((resolve, reject) => {
    const seen = (d) => { out += d; if (out.includes('running')) resolve(); };
    child.stdout.on('data', seen);
    child.stderr.on('data', seen);
    child.on('exit', () => reject(new Error(out)));
  });
  return { url: `http://127.0.0.1:${port}`, stop: () => child.kill() };
}

// fetch() will not set Host, so use http to look like a visitor to a public domain.
const visit = (url, path = '/', body) => new Promise((resolve, reject) => {
  const headers = { host: 'sieve-test.up.railway.app', ...(body && { 'content-type': 'application/json' }) };
  request(url + path, { method: body ? 'POST' : 'GET', headers }, (res) => {
    let text = '';
    res.on('data', (d) => { text += d; });
    res.on('end', () => resolve({ status: res.statusCode, text }));
  }).on('error', reject).end(body);
});

const login = (url, password, headers = {}) => fetch(`${url}/login`, {
  method: 'POST', redirect: 'manual', headers, body: new URLSearchParams({ password }),
});

test('hosted app asks for the password, then shows key setup', async (t) => {
  const app = await start({ APP_PASSWORD: 'correct horse battery' });
  t.after(app.stop);

  assert.match(await (await fetch(app.url)).text(), /Your app password/);
  assert.equal((await fetch(`${app.url}/api/state`)).status, 401);
  assert.equal((await fetch(`${app.url}/icon-180.png`)).headers.get('content-type'), 'image/png');
  assert.equal((await fetch(`${app.url}/manifest.webmanifest`)).status, 200);
  assert.equal((await login(app.url, 'wrong')).status, 401);

  const ok = await login(app.url, 'correct horse battery', { 'x-forwarded-proto': 'https' });
  assert.equal(ok.status, 303);
  const cookie = ok.headers.get('set-cookie');
  assert.match(cookie, /HttpOnly; SameSite=Lax; Secure/);
  const page = await (await fetch(app.url, { headers: { cookie: cookie.split(';')[0] } })).text();
  assert.match(page, /gmgn\.ai\/ai\/generateapi\?pbk=/);
  assert.doesNotMatch(page, /PRIVATE KEY/);
});

test('repeated wrong passwords are locked out', async (t) => {
  const app = await start({ APP_PASSWORD: 'correct horse battery' });
  t.after(app.stop);
  for (let i = 0; i < 10; i++) assert.equal((await login(app.url, `guess ${i}`)).status, 401);
  assert.equal((await login(app.url, 'correct horse battery')).status, 429);
});

test('a short password is refused', async () => {
  await assert.rejects(start({ APP_PASSWORD: 'short' }), /at least 10/);
});

test('a hosted copy with no password only shows the locked setup page', async (t) => {
  const app = await start({ RAILWAY_PROJECT_ID: 'x', GMGN_API_KEY: 'test', GMGN_HOST: 'http://127.0.0.1:1' });
  t.after(app.stop);
  const seen = await visit(app.url);
  assert.equal(seen.status, 200);
  const page = seen.text;
  assert.match(page, /locked until you add your password/);
  assert.match(page, /gmgn\.ai\/ai\/generateapi\?pbk=/);
  assert.equal((await fetch(`${app.url}/api/state`)).status, 401);
  assert.equal((await login(app.url, '')).status, 401);
});

test('a hosted copy gets a private alert topic from the API key', async (t) => {
  const app = await start({ RAILWAY_PROJECT_ID: 'x', APP_PASSWORD: 'correct horse battery', GMGN_API_KEY: 'test', GMGN_HOST: 'http://127.0.0.1:1', NTFY_HOST: 'http://127.0.0.1:1' });
  t.after(app.stop);
  const cookie = (await login(app.url, 'correct horse battery')).headers.get('set-cookie').split(';')[0];
  const state = await (await fetch(`${app.url}/api/state`, { headers: { cookie } })).json();
  assert.match(state.alerts.topic, /^sieve-[0-9a-f]{20}$/);
});

test('opting in to no password opens the page but protects the topic and settings', async (t) => {
  const app = await start({ RAILWAY_PROJECT_ID: 'x', OPEN_ACCESS: 'true', GMGN_API_KEY: 'test', GMGN_HOST: 'http://127.0.0.1:1', NTFY_HOST: 'http://127.0.0.1:1' });
  t.after(app.stop);
  const home = await visit(app.url);
  assert.equal(home.status, 200);
  assert.match(home.text, /Smart buys/);
  const state = JSON.parse((await visit(app.url, '/api/state')).text);
  assert.equal(state.open, true);
  assert.equal(state.alerts.ntfy, true);
  assert.equal(state.alerts.topic, undefined);
  assert.equal((await visit(app.url, '/api/learn', '{"addresses":[]}')).status, 403);
  assert.match(home.text, /id="refresh"/);
  assert.equal((await visit(app.url, '/api/refresh', '{"lane":"nope"}')).status, 400);
  assert.equal((await visit(app.url, '/api/refresh', '{"lane":"toString"}')).status, 400);
  assert.equal((await visit(app.url, '/api/refresh', '{"lane":"fresh"}')).status, 200);
  assert.equal((await visit(app.url, '/api/test-alert', '{}')).status, 200);
  assert.equal((await visit(app.url, '/api/test-alert', '{}')).status, 429);
});

test('test alert reaches ntfy', async (t) => {
  const got = [];
  const ntfy = createServer(async (req, res) => {
    let body = '';
    for await (const c of req) body += c;
    got.push(JSON.parse(body));
    res.end('{}');
  });
  await new Promise((r) => ntfy.listen(0, '127.0.0.1', r));
  t.after(() => ntfy.close());
  const app = await start({
    GMGN_API_KEY: 'test', GMGN_HOST: 'http://127.0.0.1:1', NTFY_TOPIC: 'sieve-test',
    NTFY_HOST: `http://127.0.0.1:${ntfy.address().port}`,
  });
  t.after(app.stop);
  const res = await fetch(`${app.url}/api/test-alert`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  assert.deepEqual(await res.json(), { ok: true });
  assert.equal(got[0].topic, 'sieve-test');
  assert.equal(got[0].title, 'Sieve test');
});

test('scanner rules need the edit code on an open page; phone filters do not', async (t) => {
  const app = await start({ RAILWAY_PROJECT_ID: 'x', OPEN_ACCESS: 'true', GMGN_API_KEY: 'test', GMGN_HOST: 'http://127.0.0.1:1', NTFY_HOST: 'http://127.0.0.1:1' });
  t.after(app.stop);
  const rules = (body) => visit(app.url, '/api/rules', JSON.stringify(body));
  const state = async (path = '/api/state') => JSON.parse((await visit(app.url, path)).text);
  const values = { 'fresh.maxMarketCap': 200_000 };

  assert.equal((await rules({ values })).status, 403);
  assert.equal((await rules({ values, code: 'aaaa-aaaa' })).status, 403);
  assert.equal((await state()).filters.rules['fresh.maxMarketCap'], 100_000);

  const code = editCode('test');
  assert.equal((await rules({ values: { 'safety.maxTop10': 9 }, code })).status, 400);
  assert.equal((await rules({ values, code })).status, 200);
  const after = await state();
  assert.equal(after.filters.rules['fresh.maxMarketCap'], 200_000);
  assert.deepEqual(after.filters.changed, ['fresh.maxMarketCap']);
  assert.ok(!JSON.stringify(after).includes(code), 'the code is never sent to the page');
  assert.equal((await state(`/api/state?view=${encodeURIComponent('{"fresh.maxMarketCap":20000}')}`)).filters.rules['fresh.maxMarketCap'], 200_000);
  assert.equal((await state('/api/state?view=nonsense')).open, true);

  assert.equal((await rules({ reset: true, code })).status, 200);
  assert.equal((await state()).filters.rules['fresh.maxMarketCap'], 100_000);
});
