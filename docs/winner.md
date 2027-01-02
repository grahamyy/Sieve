# The Alpha score since Jan 2, 2027

**In short:** its picks gained 50% before losing 30% more often than other coins (35 against 25 in 100)
and crashed far less (10 against 28). After costs the average pick about broke even. It is not a
money maker, and in the smallest test group it found no more winners than chance.

## Data
- 2,246 coins from the [Dexpion open data set](https://github.com/alicaneroglu0-bot/dexpion-open-data) (CC BY 4.0), launched Nov 16 to Dec 27, 2026, picked at random, dead coins included.
- GMGN: 15-minute candles of each coin's first 100 hours and its 100 biggest buyers.
- Every hour of every coin from 3 hours to 76 hours old is a row: what could be seen then, and what came next. A coin counts once, however many hours it has.
- Entry 15 minutes after the score. Sold at +50%, at -30% or after 12 hours, less 4%. If a candle touches both, it is a loss. A crash through the stop fills where it landed.

## Score
Boosted trees (800 small ones, `src/trees.js` on branch `lab2`) on 45 numbers from the chart (`src/winner.js`) and on how
buyers' past coins did for anyone 15 minutes behind them (`src/wallets.js`). 90 and up is the best tenth of the hours it learned from.
Settings were chosen on the first two groups below, each tested by a model that had not seen it.

## Results (best tenth against any coin)

| Group | Picks | +50% first | Halved | Average |
| --- | --- | --- | --- | --- |
| Launched before Dec 8 (learned from Dec 8 to 17) | 230 | 34% / 20% | 20% / 32% | -3% / -13% |
| Dec 8 to 17 (learned from before Dec 8) | 93 | 36% / 22% | 18% / 34% | 0% / -15% |
| Final: Dec 18 to 27, 113 coins, looked at once | 23 | 22% / 21% | 4% / 48% | -10% / -15% |
| Dec 18 to 27, 161 coins used for the first Alpha score, never for this one | 103 | 38% / 27% | 12% / 19% | +3% / -2% |

The last group was added after the final one turned out too small to say much. The app shows both late groups together.
The first Alpha score's best tenth on the same coins: -13% and -13% in the first two groups, -12% and -5% in the late ones.

## What did not work
- **Following wallets on their own.** A wallet's own past profit said nothing about its next coin. What happened to coins after it bought looked useful at first
  (best quarter of wallets -5%, worst -18%) but not on the final coins (-19% against -20% for all).
- **New coins, 30 minutes to 3 hours old.** Nothing separated them. A first good result came from buyer lists that gave away the future, and disappeared once that was removed and entry was 15 minutes late.
- **The .786 setup.** Classic zone: 33% reached +50% first, -9% on average (236 picks); any coin in the same list 24%, -12%. The wider zone adds about a third more picks that do like any other coin, so they rank lower. On the final coins: 38%, -2% (24 picks).

## Not tested
The safety limits, pool size, trades and holder counts: their past values cannot be fetched or give away the future.
Every busy coin is now written down live and followed for 12 hours (Results, Running test), which is the test that counts.

## Files
The model and the wallet book are on the Railway volume (`winnermodel.json`, `walletbook.json`), made by branch `lab2`. Without them Sieve runs and Alpha stays empty.
