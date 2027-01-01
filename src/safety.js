// The gate every signal must pass. Three outcomes:
//   reject     - at least one check failed
//   unverified - nothing failed, but a required check had no data (not safe!)
//   pass       - every required check had data and passed
import { num, flag, first, pct, pctVs, usd, toSec } from './util.js';

const tagsOf = (w) => [...(w.tags || []), ...(w.maker_token_tags || [])];
const funderOf = (w) => w.native_transfer?.from_address || w.native_transfer?.address;
// Pools, burn wallets, the coin's own account, program accounts (a bonding curve or a
// lock contract) and exchange wallets are not people holding the coin.
// While a coin has no pool yet, the program account holding supply is its launchpad curve.
// After that a program account is counted like anyone else: it can be a team vault.
const isRealWallet = (w, mint, curve) => ![1, 2].includes(num(w.addr_type)) && w.address !== mint
  && w.address !== curve && !w.exchange;
// The launchpad curve: the largest program account, while the coin has no pool yet.
const curveOf = (holders, noPool) => (noPool ? holders.filter((w) => w.is_on_curve === false)
  .sort((a, b) => (num(b.amount_percentage) || 0) - (num(a.amount_percentage) || 0))[0]?.address : undefined);
const sum = (rows, f) => rows.reduce((a, r) => a + (f(r) || 0), 0);

// Supply that went to wallets buying in the first seconds. GMGN reports what a wallet
// bought over its whole life, so a wallet is counted for no more than it could still
// have from that first buy: what it holds, or what it bought less what it sold.
export function blockZero({ holders, traders, created, supply, seconds, mint, curve }) {
  if (!created || !supply) return undefined;
  const wallets = new Map();
  const known = (w) => Object.fromEntries(Object.entries(w).filter(([, v]) => v !== undefined && v !== null));
  for (const w of [...traders, ...holders]) if (isRealWallet(w, mint, curve)) wallets.set(w.address, { ...wallets.get(w.address), ...known(w) });
  const timed = [...wallets.values()].filter((w) => num(w.start_holding_at) > 0);
  if (!timed.length) return undefined;
  const early = timed
    .filter((w) => toSec(num(w.start_holding_at)) - toSec(created) <= seconds)
    .map((w) => {
      const held = num(w.amount_percentage) ?? 0;
      const bought = (num(w.buy_amount_cur) ?? 0) / supply;
      const kept = bought * (1 - Math.min(1, num(w.sell_amount_percentage) ?? 0));
      // Handed its coins rather than buying them: what it holds is what it got.
      return bought > 0 ? Math.min(bought, Math.max(held, kept)) : held;
    });
  return { total: early.reduce((a, b) => a + b, 0), single: Math.max(0, ...early), wallets: early.length };
}

// The biggest group of holders paid for by one wallet. Wallets the coin's creator paid
// for count as a group whatever their number.
export function fundingCluster(wallets, minSize, creator) {
  const groups = new Map();
  let known = 0;
  for (const w of wallets) {
    const funder = funderOf(w);
    if (!funder) continue;
    known += 1;
    if (w.native_transfer?.name) continue; // named funders are exchanges
    const g = groups.get(funder) || { size: 0, hold: 0, dev: funder === creator };
    g.size += 1;
    g.hold += num(w.amount_percentage) || 0;
    groups.set(funder, g);
  }
  const big = [...groups.values()].filter((g) => g.size >= minSize || g.dev).sort((a, b) => b.hold - a.hold);
  return { ...(big[0] || { size: 0, hold: 0 }), coverage: wallets.length ? known / wallets.length : 0 };
}

// Is the coin still on its launchpad, or filled and waiting to move to a pool? Either
// way it has no pool yet, so pool liquidity says nothing. Decided from the coin's own
// details only: a remembered listing row can be out of date, and GMGN also sends status 0
// for coins that never had a launchpad. Names like "pool_meteora" are pools, not launchpads.
const launchpadOf = (info) => [info.launchpad, info.launchpad_platform]
  .find((v) => typeof v === 'string' && v && !v.toLowerCase().startsWith('pool_'));
export function noPoolYet(info) {
  const status = num(info.launchpad_status);
  return Boolean(launchpadOf(info)) && (status === 0 || status === 2);
}

export function assess({ mint, info = {}, security = {}, listing = {}, holders = [], traders = [] }, limits) {
  const fails = [];
  const unknown = [];
  const warnings = [];
  const checks = []; // one row per check, for the "why was it rejected" list
  const m = {};
  let hard = false; // a failure that cannot mend itself (so it is not worth re-checking soon)

  const check = (name, value, ok, shown, required = true, row = {}) => {
    if (value === undefined) {
      if (required) unknown.push(name);
      checks.push({ name, status: required ? 'no data' : 'not checked', ...row });
      return;
    }
    const passed = ok(value);
    if (!passed) fails.push(`${name} ${shown(value)}`);
    checks.push({ name, status: passed ? 'pass' : 'fail', ...row });
  };
  const atMost = (name, value, limit, required = true) => check(name, value, (v) => v <= limit,
    (v) => { const [a, b] = pctVs(v, limit); return `${a} (max ${b})`; }, required, { value, limit, over: limit > 0 && value !== undefined ? value / limit : undefined });

  // GMGN sends a block of zeros when it has not analysed the coin yet. That is no data.
  const rawStat = info.stat || {};
  const statNums = Object.values(rawStat).map(num).filter((v) => v !== undefined);
  const stat = statNums.length && statNums.every((v) => v === 0) ? {} : rawStat;
  const onCurve = noPoolYet(info);
  const supply = first(num(info.circulating_supply), num(info.total_supply), num(listing.total_supply));
  const made = first(num(info.creation_timestamp), num(listing.creation_timestamp), num(listing.created_timestamp));
  const opened = first(num(info.open_timestamp), num(listing.open_timestamp));
  // A coin with no launchpad starts trading when its pool opens, not when it is created.
  const created = !(made > 0) ? (opened > 0 ? opened : undefined)
    : !launchpadOf(info) && opened > 0 ? Math.max(toSec(made), toSec(opened)) : made;
  const curve = curveOf(holders, onCurve);
  const real = holders.filter((w) => isRealWallet(w, mint, curve));
  const programHeld = sum(real.filter((w) => w.is_on_curve === false), (w) => num(w.amount_percentage));

  const mintOk = flag(first(security.renounced_mint, listing.renounced_mint));
  const freezeOk = flag(first(security.renounced_freeze_account, listing.renounced_freeze_account));
  check('Mint authority', mintOk, (v) => v, () => 'not renounced');
  check('Freeze authority', freezeOk, (v) => v, () => 'not renounced');
  if (mintOk === false || freezeOk === false) hard = true;

  m.liquidity = first(num(info.liquidity), num(info.pool?.liquidity), num(listing.liquidity));
  if (onCurve) warnings.push('Still on the launchpad (no pool yet)');
  else {
    check('Liquidity', m.liquidity, (v) => v >= limits.minLiquidityUsd, (v) => `${usd(v)} (min ${usd(limits.minLiquidityUsd)})`, true,
      { value: m.liquidity, limit: limits.minLiquidityUsd, unit: 'usd' });
  }

  m.topHolder = real.length ? Math.max(0, ...real.map((w) => num(w.amount_percentage) || 0)) : undefined;
  atMost('Biggest holder', m.topHolder, limits.maxSingleHolder);
  m.top10 = first(num(security.top_10_holder_rate), num(stat.top_10_holder_rate), num(listing.top_10_holder_rate));
  atMost('Top 10 holders', m.top10, limits.maxTop10);

  m.bundlerVolume = first(num(security.bundler_trader_amount_rate), num(stat.top_bundler_trader_percentage),
    num(listing.bundler_rate), num(listing.bundler_trader_amount_rate));
  atMost('Bundler volume', m.bundlerVolume, limits.maxBundlerVolume);
  m.bundlerHold = real.length ? sum(real.filter((w) => tagsOf(w).includes('bundler')), (w) => num(w.amount_percentage)) : undefined;
  atMost('Bundlers still hold', m.bundlerHold, limits.maxBundlerHold);

  const creator = first(info.dev?.creator_address, info.dev?.address, info.creator, listing.creator);
  const cluster = fundingCluster(real, limits.minClusterSize, creator);
  m.cluster = real.length ? cluster.hold : undefined;
  atMost(cluster.dev ? `Wallets the dev paid for (${cluster.size})` : `Same-funder cluster (${cluster.size} wallets)`, m.cluster, limits.maxClusterHold);

  const zero = traders.length
    ? blockZero({ holders, traders, created, supply, seconds: limits.blockZeroSeconds, mint, curve })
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
  m.sniperHold = first(num(stat.top70_sniper_hold_rate), num(listing.top70_sniper_hold_rate));
  atMost('Snipers still hold', m.sniperHold, limits.maxSniperHold, false);
  atMost('Sell tax', num(security.sell_tax), limits.maxSellTax, false);
  if (flag(first(security.is_wash_trading, listing.is_wash_trading))) {
    fails.push('Wash trading detected');
    checks.push({ name: 'Wash trading', status: 'fail' });
    hard = true;
  }

  const burn = first(security.burn_status, listing.burn_status);
  if (!onCurve && burn === 'none') warnings.push('LP not burned');
  if (!onCurve && (burn === undefined || burn === '')) checks.push({ name: 'LP burned', status: 'not checked' });
  // How many coins the dev has made, and how many of those ever left the launchpad.
  const launched = first(num(info.dev?.creator_created_count), num(stat.creator_created_count), num(listing.creator_created_count));
  const graduated = first(num(info.dev?.creator_open_count), num(listing.creator_created_open_count));
  if (launched > 20) warnings.push(`Dev has launched ${launched} coins${graduated !== undefined ? `, ${graduated} made it off the launchpad` : ''}`);
  else if (graduated > 20) warnings.push(`Dev has launched ${graduated} coins`);
  const selfHeld = num(holders.find((w) => w.address === mint)?.amount_percentage);
  if (selfHeld > 0.1) warnings.push(`Token contract holds ${pct(selfHeld)}`);
  if (programHeld > 0.02) warnings.push(`Program accounts (a vault, lock or contract) hold ${pct(programHeld)}: counted as holders`);
  if (real.length && cluster.coverage < 0.5) warnings.push(`Funding source known for only ${pct(cluster.coverage)} of top holders`);

  if (onCurve) delete m.liquidity;

  const verdict = fails.length ? 'reject' : unknown.length ? 'unverified' : 'pass';
  return { verdict, fails, unknown, warnings, metrics: m, checks, hard };
}

// Cheap rejection using fields already in the listing row, before spending requests.
// Returns the reasons (none = carry on to the full check).
export function obviousReject(row, limits) {
  const out = [];
  const over = (name, value, limit) => {
    if (!(num(value) > limit)) return;
    const [a, b] = pctVs(num(value), limit);
    out.push(`${name} ${a} (max ${b})`);
  };
  if (flag(row.renounced_mint) === false) out.push('Mint authority not renounced');
  if (flag(row.renounced_freeze_account) === false) out.push('Freeze authority not renounced');
  if (flag(row.is_wash_trading) === true) out.push('Wash trading detected');
  over('Rug ratio', row.rug_ratio, limits.maxRugRatio);
  over('Bundler volume', first(row.bundler_rate, row.bundler_trader_amount_rate), limits.maxBundlerVolume);
  over('Top 10 holders', row.top_10_holder_rate, limits.maxTop10);
  return out;
}
