// The gate every signal must pass. Three outcomes:
//   reject     - at least one check failed
//   unverified - nothing failed, but a required check had no data (not safe!)
//   pass       - every required check had data and passed
import { num, flag, first, pct, usd, toSec } from './util.js';

const tagsOf = (w) => [...(w.tags || []), ...(w.maker_token_tags || [])];
const funderOf = (w) => w.native_transfer?.from_address || w.native_transfer?.address;
const isRealWallet = (w, mint) => ![1, 2].includes(num(w.addr_type)) && w.address !== mint;
const sum = (rows, f) => rows.reduce((a, r) => a + (f(r) || 0), 0);

export function blockZero({ holders, traders, created, supply, seconds, mint }) {
  if (!created || !supply) return undefined;
  const wallets = new Map();
  for (const w of [...holders, ...traders]) if (isRealWallet(w, mint)) wallets.set(w.address, w);
  const timed = [...wallets.values()].filter((w) => num(w.start_holding_at) > 0);
  if (!timed.length) return undefined;
  const early = timed
    .filter((w) => toSec(num(w.start_holding_at)) - toSec(created) <= seconds)
    .map((w) => first(num(w.buy_amount_cur) !== undefined ? num(w.buy_amount_cur) / supply : undefined, num(w.amount_percentage), 0));
  return { total: early.reduce((a, b) => a + b, 0), single: Math.max(0, ...early), wallets: early.length };
}

export function fundingCluster(wallets, minSize) {
  const groups = new Map();
  for (const w of wallets) {
    const funder = funderOf(w);
    if (!funder || w.native_transfer?.name) continue; // named funders are exchanges
    const g = groups.get(funder) || { size: 0, hold: 0 };
    g.size += 1;
    g.hold += num(w.amount_percentage) || 0;
    groups.set(funder, g);
  }
  const big = [...groups.values()].filter((g) => g.size >= minSize).sort((a, b) => b.hold - a.hold);
  return big[0] || { size: 0, hold: 0 };
}

export function assess({ mint, info = {}, security = {}, listing = {}, holders = [], traders = [] }, limits) {
  const fails = [];
  const unknown = [];
  const warnings = [];
  const m = {};

  const check = (name, value, ok, shown, required = true) => {
    if (value === undefined) { if (required) unknown.push(name); return; }
    if (!ok(value)) fails.push(`${name} ${shown(value)}`);
  };
  const atMost = (name, value, limit, required = true) =>
    check(name, value, (v) => v <= limit, (v) => `${pct(v)} (max ${pct(limit)})`, required);

  const stat = info.stat || {};
  const onCurve = num(info.launchpad_status) === 0 && !!info.launchpad;
  const supply = first(num(info.circulating_supply), num(info.total_supply), num(listing.total_supply));
  const created = first(num(info.creation_timestamp), num(listing.creation_timestamp), num(listing.created_timestamp));
  const real = holders.filter((w) => isRealWallet(w, mint));

  check('Mint authority', flag(first(security.renounced_mint, listing.renounced_mint)), (v) => v, () => 'not renounced');
  check('Freeze authority', flag(first(security.renounced_freeze_account, listing.renounced_freeze_account)), (v) => v, () => 'not renounced');

  m.liquidity = first(num(info.liquidity), num(info.pool?.liquidity), num(listing.liquidity));
  if (onCurve) warnings.push('Still on the bonding curve');
  else check('Liquidity', m.liquidity, (v) => v >= limits.minLiquidityUsd, (v) => `${usd(v)} (min ${usd(limits.minLiquidityUsd)})`);

  m.topHolder = real.length ? Math.max(0, ...real.map((w) => num(w.amount_percentage) || 0)) : undefined;
  atMost('Biggest holder', m.topHolder, limits.maxSingleHolder);
  m.top10 = first(num(security.top_10_holder_rate), num(stat.top_10_holder_rate), num(listing.top_10_holder_rate));
  atMost('Top 10 holders', m.top10, limits.maxTop10);

  m.bundlerVolume = first(num(security.bundler_trader_amount_rate), num(stat.top_bundler_trader_percentage),
    num(listing.bundler_rate), num(listing.bundler_trader_amount_rate));
  atMost('Bundler volume', m.bundlerVolume, limits.maxBundlerVolume);
  m.bundlerHold = real.length ? sum(real.filter((w) => tagsOf(w).includes('bundler')), (w) => num(w.amount_percentage)) : undefined;
  atMost('Bundlers still hold', m.bundlerHold, limits.maxBundlerHold);

  const cluster = fundingCluster(real, limits.minClusterSize);
  m.cluster = real.length ? cluster.hold : undefined;
  atMost(`Same-funder cluster (${cluster.size} wallets)`, m.cluster, limits.maxClusterHold);

  const zero = traders.length
    ? blockZero({ holders, traders, created, supply, seconds: limits.blockZeroSeconds, mint })
    : undefined;
  m.blockZero = zero?.total;
  atMost('Block-zero buys', zero?.total, limits.maxBlockZeroTotal);
  m.blockZeroSingle = zero?.single;
  atMost('Largest block-zero buy', m.blockZeroSingle, limits.maxBlockZeroSingle, false);

  m.freshRate = first(num(stat.fresh_wallet_rate), num(listing.fresh_wallet_rate));
  atMost('Fresh wallets', m.freshRate, limits.maxFreshRate);
  m.freshHold = real.length
    ? sum(real.filter((w) => w.is_new === true || tagsOf(w).includes('fresh_wallet')), (w) => num(w.amount_percentage))
    : undefined;
  atMost('Fresh wallets hold', m.freshHold, limits.maxFreshHold);

  // Checked when GMGN supplies them; GMGN does not supply them for every coin.
  atMost('Rug ratio', first(num(listing.rug_ratio), num(security.rug_ratio)), limits.maxRugRatio, false);
  atMost('Insider trading', first(num(security.rat_trader_amount_rate), num(stat.top_rat_trader_percentage), num(listing.rat_trader_amount_rate)), limits.maxRatTrader, false);
  m.insiderHold = first(num(security.suspected_insider_hold_rate), num(listing.suspected_insider_hold_rate));
  atMost('Suspected insiders hold', m.insiderHold, limits.maxInsiderHold, false);
  const dev = [stat.dev_team_hold_rate, stat.creator_hold_rate, security.dev_team_hold_rate, security.creator_balance_rate, listing.dev_team_hold_rate]
    .map(num).filter((v) => v !== undefined);
  m.devHold = dev.length ? Math.max(...dev) : undefined;
  atMost('Dev holds', m.devHold, limits.maxDevHold, false);
  atMost('Sell tax', num(security.sell_tax), limits.maxSellTax, false);
  if (flag(first(security.is_wash_trading, listing.is_wash_trading))) fails.push('Wash trading detected');

  if (!onCurve && security.burn_status !== undefined && security.burn_status !== 'burn') warnings.push('LP not burned');
  const launches = num(info.dev?.creator_open_count);
  if (launches > 20) warnings.push(`Dev has launched ${launches} coins`);
  const selfHeld = num(holders.find((w) => w.address === mint)?.amount_percentage);
  if (selfHeld > 0.1) warnings.push(`Token contract holds ${pct(selfHeld)}`);

  if (onCurve) delete m.liquidity;

  const verdict = fails.length ? 'reject' : unknown.length ? 'unverified' : 'pass';
  return { verdict, fails, unknown, warnings, metrics: m };
}

// Cheap rejection using fields already in the listing row, before spending requests.
export function obviousReject(row, limits) {
  return flag(row.renounced_mint) === false
    || flag(row.renounced_freeze_account) === false
    || flag(row.is_wash_trading) === true
    || num(row.rug_ratio) > limits.maxRugRatio
    || num(first(row.bundler_rate, row.bundler_trader_amount_rate)) > limits.maxBundlerVolume
    || num(row.top_10_holder_rate) > limits.maxTop10;
}
