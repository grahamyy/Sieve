// Sign-in and first-run screens, sized for a phone.
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

const digest = (s) => createHash('sha256').update(s).digest();
const same = (a, b) => timingSafeEqual(digest(a), digest(b));

export function makeAuth(password) {
  const token = password ? createHmac('sha256', password).update('sieve-session-v1').digest('hex') : '';
  let failures = [];
  return {
    signedIn(req) {
      if (!password) return true;
      const m = /(?:^|;\s*)sieve=([a-f0-9]{64})/.exec(req.headers.cookie || '');
      return Boolean(m) && same(m[1], token);
    },
    login(given, secure) {
      if (!password) return { status: 303 };
      const now = Date.now();
      failures = failures.filter((t) => now - t < 600_000);
      if (failures.length >= 10) return { status: 429, message: 'Too many tries. Wait 10 minutes.' };
      if (!same(given, password)) {
        failures.push(now);
        return { status: 401, message: 'Wrong password' };
      }
      return { status: 303, cookie: `sieve=${token}; Path=/; Max-Age=31536000; HttpOnly; SameSite=Lax${secure ? '; Secure' : ''}` };
    },
  };
}

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

const page = (body) => `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="apple-mobile-web-app-capable" content="yes"><meta name="apple-mobile-web-app-title" content="Sieve">
<link rel="apple-touch-icon" href="/icon-180.png"><link rel="manifest" href="/manifest.webmanifest">
<title>Sieve</title><style>
body{margin:0;background:#0d1114;color:#e8eef2;font:16px/1.5 system-ui,sans-serif}
main{max-width:520px;margin:0 auto;padding:calc(24px + env(safe-area-inset-top)) 18px 40px}
input,button,.btn{display:block;width:100%;box-sizing:border-box;font:inherit;padding:13px;border-radius:10px;border:1px solid #27313a;background:#161c21;color:inherit;margin:10px 0;text-align:center;text-decoration:none}
button,.btn{background:#e8eef2;color:#0d1114;font-weight:600}
code{background:#161c21;padding:2px 6px;border-radius:6px;overflow-wrap:anywhere;user-select:all}
.bad{color:#ff6b6b}
</style></head><body><main><h1>Sieve</h1>${body}</main></body></html>`;

export const loginPage = (message = '') => page(`
<form method="post" action="/login">
<input type="password" name="password" placeholder="Your app password" autocomplete="current-password" required>
<button>Sign in</button></form><p class="bad">${esc(message)}</p>`);

const keySteps = (link) => `
<h3>1. Create your GMGN key</h3>
<a class="btn" href="${esc(link)}" target="_blank" rel="noopener noreferrer">Open GMGN</a>
<p>Leave trading / swap permission <b>off</b>, then copy the key.</p>
<h3>2. Add it in Railway</h3>
<p>Open the service, then <b>Variables</b>. Add the following and tap <b>Deploy</b>.</p>`;

export const lockedPage = (link) => page(`
<p>Sieve is running, and locked until you add your password.</p>${keySteps(link)}
<p><code>APP_PASSWORD</code> a new password, 10+ characters</p>
<p><code>GMGN_API_KEY</code> the key from step 1</p>
<p>Wait a minute, then reload this page.</p>`);

export const setupPage = (link) => page(`
<p>Almost there. The scanner needs your GMGN API key.</p>${keySteps(link)}
<p><code>GMGN_API_KEY</code> the key from step 1</p>
<p>Wait a minute, then reload this page.</p>`);
