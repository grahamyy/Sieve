# Sieve

A Solana memecoin scanner with three setups and one safety gate.

| Tab | What fires it |
| --- | --- |
| Smart buys | 2+ smart money wallets bought in the last hour and still hold 80%+ |
| .786 | $5k+ daily volume, ran 2x+, pulled back to the 0.786 retracement, and went quiet. $50k+ is highlighted and listed first |
| New <100k | Under 3 hours old, under $100k, with real 1h volume, trades, holders and buyers |

## Safety gate (every alert must pass)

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
- Smart money labels come from GMGN. "Learn wallets" adds your own.
- Block-zero and holder checks look at the top 100 wallets, and timestamps are to the second.
- Passing every filter does not make a coin safe. Most memecoins lose money.

`npm test` runs the logic tests against made-up data.

## Filters

Tap **⚙ Filters** on any scan tab.

- **Apply on this phone** only hides coins on that device. It can narrow, never widen.
- **Save for scanner and alerts** changes what gets caught and alerted for everyone. With
  `OPEN_ACCESS=true` it needs the edit code printed in the server log at startup
  (set `EDIT_CODE` to choose your own). Very loose rules use more GMGN requests, so scans slow down.
