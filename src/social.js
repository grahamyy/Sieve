// Social traction, read from data the safety check has already fetched (no extra requests).
// Everything here is written by the coin's creator or by strangers, so links are rebuilt
// from strictly checked pieces and names are cut down to plain characters.
import { num, flag, first } from './util.js';

const yes = (v) => v === true || num(v) > 0 || flag(v) === true;
const plain = (v) => String(v ?? '').replace(/[^A-Za-z0-9_ .-]/g, '').trim().slice(0, 24);

function xHandle(v) {
  const m = String(v ?? '').trim().match(/^(?:https?:\/\/(?:www\.)?(?:x|twitter)\.com\/)?@?([A-Za-z0-9_]{1,15})\/?$/);
  return m ? m[1] : undefined;
}
function telegram(v) {
  const m = String(v ?? '').trim().match(/^(?:https?:\/\/)?(?:t\.me\/|telegram\.me\/|@)([A-Za-z0-9_+]{3,64})\/?$/);
  return m ? `https://t.me/${m[1]}` : undefined;
}
function website(v) {
  try {
    const u = new URL(String(v ?? '').trim());
    return u.protocol === 'https:' && !u.username && !u.password && u.href.length <= 200 ? u.href : undefined;
  } catch { return undefined; }
}

export function socialOf(info = {}, row = {}, holders = []) {
  const link = info.link || {};
  const dev = info.dev || {};
  const handle = xHandle(first(link.twitter_username, row.twitter_username, row.twitter_handle));
  const tg = telegram(first(link.telegram, row.telegram));
  const web = website(first(link.website, row.website));

  const known = holders.filter((h) => !h.end_holding_at && (h.tags || []).some((t) => t === 'kol' || t === 'renowned'));
  const names = known.map((h) => plain(h.twitter_username || h.name)).filter(Boolean).slice(0, 3);
  const kols = Math.max(known.length, num(first(info.wallet_tags_stat?.renowned_wallets, row.renowned_count)) || 0);

  const flags = [];
  const count = (v) => (Array.isArray(v) ? v.length : num(v));
  const renames = count(first(dev.twitter_name_change_history, row.twitter_rename_count));
  if (renames > 0) flags.push(`X account was renamed ${renames === 1 ? 'once' : `${renames} times`}`);
  const reused = num(first(dev.twitter_create_token_count, row.twitter_create_token_count));
  if (reused > 1) flags.push(`X account has been used for ${reused} coins`);
  const deleted = num(first(dev.twitter_del_post_token_count, row.twitter_del_post_token_count));
  if (deleted > 0) flags.push(`X account deleted posts about ${deleted === 1 ? 'another coin' : `${deleted} other coins`}`);
  if (yes(row.twitter_dup)) flags.push('X account is shared with another coin');
  if (yes(row.telegram_dup)) flags.push('Telegram is shared with another coin');
  if (yes(row.website_dup)) flags.push('Website is shared with another coin');
  if (yes(first(row.image_dup, info.image_dup_count))) flags.push('Logo is also used by another coin');
  if (!handle && !tg && !web) flags.push('No X, Telegram or website');

  const good = [];
  if (kols > 0) good.push(`${kols} well-known wallet${kols === 1 ? '' : 's'} holding${names.length ? ` (${names.join(', ')})` : ''}`);
  if (yes(first(dev.dexscr_ad, row.dexscr_ad)) || yes(first(dev.dexscr_update_link, row.dexscr_update_link))) good.push('Dexscreener paid');
  if (yes(first(dev.dexscr_boost_fee, row.dexscr_boost_fee))) good.push('boosted');
  if (yes(first(dev.dexscr_trending_bar, row.dexscr_trending_bar))) good.push('on the trending bar');
  if (yes(first(dev.cto_flag, row.cto_flag))) good.push('community takeover');
  const have = [handle && 'X', tg && 'Telegram', web && 'website'].filter(Boolean);
  if (have.length) good.push(have.join(' + '));

  return {
    x: handle ? `https://x.com/${handle}` : undefined, tg, web,
    kols, flags,
    line: good.join(' · '),
  };
}
