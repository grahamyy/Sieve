// Usage: npm run check -- <token address> ...   (no address = the example coins)
import { fileURLToPath } from 'node:url';
import { CONFIG, EXAMPLE_WINNERS } from './config.js';
import { loadEnv, makeApi } from './src/env.js';
import { Store } from './src/store.js';
import { Scanner } from './src/scanner.js';
import { pct, usd, isMint } from './src/util.js';

const root = (p) => fileURLToPath(new URL(p, import.meta.url));
loadEnv(root('./.env'));
// A throwaway store: checking a coin must not touch the running app's history.
const scanner = new Scanner({ api: makeApi(), store: { flagRug() {}, data: { wallets: [] } }, config: CONFIG });

const list = process.argv.slice(2).length ? process.argv.slice(2) : EXAMPLE_WINNERS;
for (const mint of list) {
  if (!isMint(mint)) { console.log(`\n${mint}: not a Solana address`); continue; }
  try {
    const r = await scanner.explain(mint);
    console.log(`\n${r.symbol || mint}  ${usd(r.marketCap)}  ->  ${r.safety.verdict.toUpperCase()}`);
    for (const f of r.safety.fails) console.log(`  fail: ${f}`);
    for (const u of r.safety.unknown) console.log(`  no data: ${u}`);
    for (const w of r.safety.warnings) console.log(`  note: ${w}`);
    const v = r.volume24h;
    if (v !== undefined) console.log(`  24h volume ${usd(v)}${v >= CONFIG.retrace.highVolume24h ? ' (high)' : v < CONFIG.retrace.minVolume24h ? ' (too low for .786)' : ''}`);
    if (r.retrace) console.log(`  retrace ${r.retrace.retrace.toFixed(3)}, ran ${r.retrace.multiple.toFixed(1)}x, volume ${pct(r.retrace.volumeVsPeak)} of peak -> ${r.retrace.ok ? 'IN ZONE' : 'not a setup'}`);
    console.log(`  smart wallets among top holders: ${r.smartHolders}`);
  } catch (e) {
    console.log(`\n${mint}: ${e.message}`);
  }
}
