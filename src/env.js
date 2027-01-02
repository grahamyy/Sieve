import { readFileSync } from 'node:fs';
import { Gmgn, Limiter } from './gmgn.js';
import { Dex } from './dex.js';

export function loadEnv(file) {
  let raw = '';
  try { raw = readFileSync(file, 'utf8'); } catch { return; }
  for (const line of raw.split('\n')) {
    const m = line.match(/^\s*([A-Z_]+)\s*=\s*(.*?)\s*$/);
    if (m && m[2] && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}

export function makeApi() {
  const apiKey = process.env.GMGN_API_KEY;
  if (!apiKey) {
    console.error('Missing GMGN_API_KEY. Run "npm run keygen", then put the key in the .env file.');
    process.exit(1);
  }
  // The host can only be overridden to this machine (used by the tests),
  // so your key can never be redirected to someone else's server.
  let host = 'https://openapi.gmgn.ai';
  if (process.env.GMGN_HOST && ['127.0.0.1', 'localhost'].includes(new URL(process.env.GMGN_HOST).hostname)) {
    host = process.env.GMGN_HOST;
  }
  // GMGN allows 5 a second. Counted at true cost, 4 stays clear of it; GMGN_RATE can only raise this.
  const rate = Math.max(4.8, Number(process.env.GMGN_RATE) || 0);
  return new Gmgn({ apiKey, host, limiter: new Limiter(rate, Math.max(5, rate)) });
}

export function makeDex() {
  // As above: only ever pointed elsewhere on this machine, by the tests.
  const over = process.env.DEX_HOST;
  return new Dex(over && ['127.0.0.1', 'localhost'].includes(new URL(over).hostname) ? { host: over, gapMs: 0 } : {});
}
