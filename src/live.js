// Followed wallets, heard live. With a Helius key (HELIUS_API_KEY, free plan) Solana itself says
// when one of them trades, within seconds. Without a key nothing here runs and the wallets are
// read through GMGN every few minutes instead. Read-only: it listens, it never sends anything.
import { num, nowSec, sleep, isMint, IGNORED_MINTS } from './util.js';

const HOST = 'mainnet.helius-rpc.com';
const SOL = 'So11111111111111111111111111111111111111112';
const DOLLARS = new Set(['EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB']);

// What one wallet bought or sold in a transaction, from the balances before and after it.
export function tradeOf(tx, wallet, solUsd) {
  const meta = tx?.meta, keys = tx?.transaction?.message?.accountKeys;
  if (!meta || meta.err || !keys) return null;
  const change = new Map();
  for (const [list, sign] of [[meta.preTokenBalances, -1], [meta.postTokenBalances, 1]]) {
    for (const b of list ?? []) if (b.owner === wallet) change.set(b.mint, (change.get(b.mint) || 0) + sign * (num(b.uiTokenAmount?.uiAmountString) || 0));
  }
  const at = keys.findIndex((k) => (k.pubkey ?? k) === wallet);
  // The fee is paid by whoever signed first, so it is not part of the price.
  const lamports = at < 0 ? 0 : (meta.postBalances?.[at] ?? 0) - (meta.preBalances?.[at] ?? 0) + (at === 0 ? meta.fee ?? 0 : 0);
  let paid = (lamports / 1e9 + (change.get(SOL) || 0)) * solUsd;
  for (const d of DOLLARS) paid += change.get(d) || 0;
  const coins = [...change].filter(([m, d]) => d !== 0 && !IGNORED_MINTS.has(m) && m !== SOL && !DOLLARS.has(m) && isMint(m));
  if (coins.length !== 1) return null; // a transfer of nothing, or a swap between two coins
  const [mint, tokens] = coins[0];
  if (tokens > 0 === paid > 0 || Math.abs(paid) < 1) return null; // moved without being paid for
  return { transaction_hash: tx.transaction.signatures?.[0], maker: wallet, side: tokens > 0 ? 'buy' : 'sell', base_address: mint, base_token: {}, amount_usd: Math.abs(paid), token_amount: Math.abs(tokens), timestamp: tx.blockTime ?? nowSec() };
}

// Helius's free plan: 1 million credits a month and 10 requests a second. A transaction read costs
// one credit, and listening two for every 0.1 MB. This stops for the day well before a month's worth.
const DAY_CREDITS = 25_000, READ_GAP_MS = 250, CHATTY = 60; // a wallet busy 60+ times an hour is a bot nobody can follow
// Most of what mentions a wallet is dust and spam. Only what its log calls a trade is worth a credit to read.
const TRADE = /Instruction: \w*(buy|sell|swap|route)/i;

export class LiveWallets {
  constructor({ key, wallets, solUsd, onTrade, Socket = globalThis.WebSocket, fetcher = fetch, host = HOST }) {
    Object.assign(this, { key, wallets, solUsd, onTrade, Socket, fetcher, host, on: false, heard: 0, error: undefined, used: 0, day: 0, mute: new Set(), seen: new Map(), line: Promise.resolve() });
  }

  status() { return { on: this.on, following: this.subs?.size ?? 0, heard: this.heard, usedToday: Math.round(this.used), error: this.error }; }

  // Counts credits by UTC day. False once today's share is gone.
  spend(credits, now = nowSec()) {
    const day = Math.floor(now / 86400);
    if (day !== this.day) Object.assign(this, { day, used: 0 });
    this.used += credits;
    return this.used < DAY_CREDITS;
  }

  async start() {
    for (let wait = 2; ; wait = Math.min(300, wait * 2)) {
      const began = nowSec();
      if (!this.spend(0)) { this.on = false; this.error = 'Today’s share of the free Helius plan is used. Back at midnight UTC; GMGN covers until then'; await sleep(600_000); continue; }
      try { await this.listen(); } catch (e) { this.error = e.message; }
      this.on = false;
      if (this.stopped) return;
      if (nowSec() - began > 600) wait = 2;
      await sleep(wait * 1000);
    }
  }

  // One connection, until it closes. The list of wallets is renewed by reconnecting each hour.
  listen() {
    return new Promise((done, fail) => {
      const list = this.wallets().filter((w) => !this.mute.has(w)), count = new Map();
      if (!list.length) return setTimeout(done, 60_000).unref?.();
      const ws = new this.Socket(`wss://${this.host}/?api-key=${this.key}`);
      this.subs = new Map();
      const asked = new Map();
      const renew = setTimeout(() => ws.close(), 3600_000), ping = setInterval(() => ws.send('{"jsonrpc":"2.0","id":0,"method":"getHealth"}'), 50_000);
      renew.unref?.(); ping.unref?.();
      ws.onopen = () => {
        this.on = true; this.error = undefined;
        list.forEach((w, i) => { asked.set(i + 1, w); ws.send(JSON.stringify({ jsonrpc: '2.0', id: i + 1, method: 'logsSubscribe', params: [{ mentions: [w] }, { commitment: 'confirmed' }] })); });
      };
      ws.onmessage = ({ data }) => {
        if (!this.spend(String(data).length / 50_000)) return ws.close();
        let m; try { m = JSON.parse(data); } catch { return; }
        if (asked.has(m.id) && m.result !== undefined) this.subs.set(m.result, asked.get(m.id));
        const wallet = this.subs.get(m.params?.subscription), got = m.params?.result?.value;
        if (!wallet || !got || got.err || this.seen.has(got.signature)) return;
        count.set(wallet, (count.get(wallet) || 0) + 1);
        if (count.get(wallet) > CHATTY) {
          if (!this.mute.has(wallet)) { this.mute.add(wallet); ws.send(JSON.stringify({ jsonrpc: '2.0', id: 9000 + this.mute.size, method: 'logsUnsubscribe', params: [m.params.subscription] })); }
          return;
        }
        this.seen.set(got.signature, 1); if (this.seen.size > 2000) this.seen.delete(this.seen.keys().next().value);
        if (got.logs && !got.logs.some((l) => TRADE.test(l))) return;
        // One after the other, four a second at most.
        this.line = this.line.then(() => this.read(got.signature, wallet)).catch((e) => { this.error = e.message; }).then(() => sleep(READ_GAP_MS));
      };
      // The address holds the key, so an error never repeats what the socket says.
      ws.onerror = () => { this.error = 'Helius connection failed: check HELIUS_API_KEY'; };
      ws.onclose = () => { clearTimeout(renew); clearInterval(ping); this.on ? done() : fail(new Error(this.error ?? 'Helius connection closed')); };
    });
  }

  async read(signature, wallet) {
    if (!this.spend(1)) return;
    const res = await this.fetcher(`https://${this.host}/?api-key=${this.key}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(15_000),
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getTransaction', params: [signature, { encoding: 'jsonParsed', maxSupportedTransactionVersion: 0, commitment: 'confirmed' }] }) });
    if (!res.ok) throw new Error(`Helius answered ${res.status}`);
    const t = tradeOf((await res.json()).result, wallet, await this.solUsd());
    if (!t) return;
    this.heard += 1;
    this.onTrade(t);
  }
}
