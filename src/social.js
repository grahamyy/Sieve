// Social traction, read from data the safety check has already fetched (no extra requests).
// Everything here is written by the coin's creator or by strangers, so links are rebuilt
// from strictly checked pieces and names are cut down to plain characters.
import { num, flag } from './util.js';

const yes = (v) => v === true || num(v) > 0 || flag(v) === true;
const plain = (v) => String(v ?? '').replace(/[^A-Za-z0-9_ .-]/g, '').trim().slice(0, 24);

// The first value that is actually filled in ("" and null count as missing).
const EMPTY = new Set(['', '-', '--', 'n/a', 'na', 'none', 'null', 'undefined', 'nil']);
const filled = (...vals) => vals.find((v) => v !== undefined && v !== null && !EMPTY.has(String(v).trim().toLowerCase()));
// True if either source says so: a 0 in one must not hide a 1 in the other.
const either = (...vals) => vals.some(yes);
const most = (...vals) => Math.max(0, ...vals.map((v) => (Array.isArray(v) ? v.length : num(v) || 0)));

const RESERVED = new Set(['home', 'i', 'search', 'explore', 'intent', 'share', 'hashtag', 'settings', 'messages', 'notifications', 'compose']);
function xHandle(v) {
  // A full address must be on x.com or twitter.com; a bare handle may stand alone.
  const m = String(v ?? '').trim().match(/^(?:(?:https?:\/\/)?(?:www\.|mobile\.)?(?:x|twitter)\.com\/|@)?([A-Za-z0-9_]{1,15})\/?(?:\?[^\s]*)?$/);
  return m && !RESERVED.has(m[1].toLowerCase()) && !/^\d+$/.test(m[1]) ? m[1] : undefined;
}
function telegram(v) {
  const m = String(v ?? '').trim().match(/^(?:https?:\/\/)?(?:www\.)?(?:t\.me\/|telegram\.me\/|@)((?:joinchat\/)?[A-Za-z0-9_+-]{3,64})\/?$/);
  return m ? `https://t.me/${m[1]}` : undefined;
}
function website(v) {
  try {
    const u = new URL(String(v ?? '').trim());
    return u.protocol === 'https:' && !u.username && !u.password && u.href.length <= 200 ? u.href : undefined;
  } catch { return undefined; }
}

export function socialOf(info = {}, row = {}, holders = []) {
  const link = info?.link || {};
  const dev = info?.dev || {};
  row = row || {};
  const rows = Array.isArray(holders) ? holders : [];
  const tagsOf = (h) => (Array.isArray(h?.tags) ? h.tags : []);
  // What the coin lists, and separately what is safe enough to turn into a button.
  const rawX = filled(link.twitter_username, row.twitter_username, row.twitter_handle, row.twitter);
  const rawTg = filled(link.telegram, row.telegram);
  const rawWeb = filled(link.website, row.website);
  const handle = xHandle(rawX);
  const tg = telegram(rawTg);
  const web = website(rawWeb);

  const known = rows.filter((h) => h && !h.end_holding_at && tagsOf(h).some((t) => t === 'kol' || t === 'renowned'));
  // Only X usernames are shown (a free-text display name could say anything).
  const names = known.map((h) => xHandle(h.twitter_username)).filter(Boolean).map((n) => `@${n}`).slice(0, 3);
  const kols = Math.max(known.length, most(info?.wallet_tags_stat?.renowned_wallets, row.renowned_count));

  const flags = [];
  const renames = most(dev.twitter_name_change_history, row.twitter_rename_count);
  if (renames > 0) flags.push(`X account was renamed ${renames === 1 ? 'once' : `${renames} times`}`);
  const reused = most(dev.twitter_create_token_count, row.twitter_create_token_count);
  if (reused > 1) flags.push(`X account has been used for ${reused} coins`);
  const deleted = most(dev.twitter_del_post_token_count, row.twitter_del_post_token_count);
  if (deleted > 0) flags.push('X account has deleted posts about other coins');
  if (yes(row.twitter_dup)) flags.push('X account is shared with another coin');
  if (yes(row.telegram_dup)) flags.push('Telegram is shared with another coin');
  if (yes(row.website_dup)) flags.push('Website is shared with another coin');
  if (either(row.image_dup, info?.image_dup_count)) flags.push('Logo is also used by another coin');
  if (!rawX && !rawTg && !rawWeb) flags.push('No X, Telegram or website');

  const good = [];
  if (kols > 0) good.push(`${kols} well-known wallet${kols === 1 ? '' : 's'} holding${names.length ? ` (${names.join(', ')})` : ''}`);
  if (either(dev.dexscr_ad, row.dexscr_ad, dev.dexscr_update_link, row.dexscr_update_link)) good.push('Dexscreener paid');
  if (either(dev.dexscr_boost_fee, row.dexscr_boost_fee)) good.push('boosted');
  if (either(dev.dexscr_trending_bar, row.dexscr_trending_bar)) good.push('on the trending bar');
  if (either(dev.cto_flag, row.cto_flag)) good.push('community takeover');
  const have = [rawX && 'X', rawTg && 'Telegram', rawWeb && 'website'].filter(Boolean);
  if (have.length) good.push(have.join(' + '));

  let host;
  // The end of a hostname is what identifies the site, so a long one is never cut there.
  try { host = web ? new URL(web).hostname : undefined; } catch { /* no host */ }
  if (host && host.length > 24) host = `…${host.slice(-23)}`;
  return {
    x: handle ? `https://x.com/${handle}` : undefined, tg, web, host,
    kols, flags,
    line: good.join(' · '),
  };
}
