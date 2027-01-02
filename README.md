# Sieve

A Solana memecoin scanner with a tested score, three setups and one safety gate.

| Tab | What fires it |
| --- | --- |
| Alpha | Coins 3 hours to 3 days old in the best tenth of a score learned from past coins. In testing they gained 50% first more often than other coins and crashed less, and the average pick about broke even. See docs/winner.md |
| Smart buys | A smart money wallet bought $100+ in the last 36 hours and still holds 80%+. Newest first; phone alerts need 2+ wallets and a buy under an hour old |
| .786 | $5k+ daily volume, ran 2x+, pulled back to between .68 and .84 on a normal or a log chart, and went quiet. Looks back 4 days. The classic .786 and $50k+ volume rank higher |
| New <100k | Under 3 hours old, under $100k, with real 1h volume, trades, holders and buyers |

## Safety gate (every alert must pass)

Each screen (Alpha, Smart buys, .786, New <100k, Check) has its own copy of these limits in its
Filters panel, so changing one screen leaves the others alone.

Rejects: any wallet over 5%, top 10 over 30%, heavy bundling, wallets sharing one funder,
big buys in the first 2 seconds, many fresh wallets, mint or freeze authority still live,
thin liquidity, wash trading, high rug ratio. If required data is missing the coin is
**unverified** and never alerts. All numbers are in `config.js`.

## Hosted on Railway (free plan)

Railway deploys this repo and runs `npm start`. Open the generated domain on your phone
and follow the page: add `APP_PASSWORD` (10+ characters) and `GMGN_API_KEY` under the
service's Variables. To skip the password, set `OPEN_ACCESS=true` instead: anyone with the
web address can then view the scanner. Attach a volume to keep history across restarts. Phone alerts go to an
ntfy topic shown in the Results tab. In Safari, Share, then Add to Home Screen.

## Run it on a computer (Node 20+, nothing to install)

1. `npm run keygen`, open the link, create a GMGN API key with trading **off**.
2. Copy `.env.example` to `.env` and paste the key in.
3. `npm run check` runs the five example coins through every filter.
4. `npm start`, then open http://127.0.0.1:8787

Setting `APP_PASSWORD` turns on the sign-in screen and makes the app listen on your network.
Over plain HTTP, do not open it to the internet.

Telegram alerts also work: set `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID`.

## Tuning

Let it run a few days, then read the Results tab. Loosen or tighten one setting in
`config.js` at a time. Results only count while the app is running.

## Limits

- Built from GMGN's published client and docs; not yet run against the live API.
- Prices of listed coins are followed through DEX Screener (free, 30 coins a request); finding and checking coins uses GMGN.
- Smart money labels come from GMGN. "Learn wallets" adds your own.
- GMGN's live smart-money feed only reaches back minutes. Sieve saves it in `trades.jsonl` and fills
  older buys from the holder lists of the 100 coins with the most smart wallets, so some can be missed.
- Block-zero and holder checks look at the top 100 wallets, and timestamps are to the second.
- Passing every filter does not make a coin safe. Most memecoins lose money.

`npm test` runs the logic tests against made-up data.

## Filters

Tap **⚙ Filters** on any scan tab. **Save filters** changes what gets scanned, listed and alerted.
With `OPEN_ACCESS=true` anyone who has the web address can change them, so keep it to yourself
(or set `APP_PASSWORD`). Very loose filters use more GMGN requests, so scans slow down.

## Charts

**▸ Chart** on a coin opens candles for 5m, 15m, 1h or 4h, updated every 20 seconds while open.
