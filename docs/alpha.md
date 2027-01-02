# The first Alpha score (Jan 1, 2027)

Replaced on Jan 2 by the score in [winner.md](winner.md). Still worked out live so the two can be compared.

**In short:** a high score has meant far fewer collapses. It has not meant more winners, and
it has not been shown to make money.

## Data
- 2,535 past entries in Solana coins, Nov 16 to Dec 27, 2026, from the [Dexpion open data set](https://github.com/alicaneroglu0-bot/dexpion-open-data)
  (CC BY 4.0). It records coins as they were at the time, so coins that died are included. Kept: at least 3 hours old, $8k+ pool, 20+ trades in the
  hour, at most three entries per coin, three days apart.
- 15-minute candles for the 25 hours before and the 24 hours after each entry, from GMGN. GMGN sends at most 100 candles a request.
- Coins never appear in more than one set: design (Nov 16 to Dec 6), check (Dec 7 to 14), final (Dec 15 to 27).

## Score
1. Market points: age, pool size, turnover, trades, buy share, trade size, 1h and 24h change. Fitted on 4,238 Dexpion measurements from the design weeks.
2. Chart points on top: pullback depth, 4h move, volume against usual, range squeeze, candle size, higher lows, worst candle.
3. Points for a 50% rise, less points for a halving. 0-100 is the coin's place among the design and check coins.

Buy at the first trade after the hour, 4% total costs. If a candle touches both target and stop it counts as the stop. A crash through the stop fills at the crash price.

## Final set, 692 entries in 562 coins

| Score | Entries | Halved in a day | Doubled first | Average, +100%/-50% rule | +50% before -30% | Average, +50%/-30% rule |
| --- | --- | --- | --- | --- | --- | --- |
| 80 and up | 135 | 14% | 13% | -8% | 24% | -9% |
| 60 to 79 | 148 | 29% | 26% | +5% | 35% | -2% |
| Under 60 | 409 | 58% | 16% | -27% | 38% | -9% |
| All | 692 | 43% | 18% | -16% | 35% | -7% |

The +50%/-30% rule was tested first. The wider rule was then picked on the design and check sets, so its numbers here are a second look at the final set.

## Other things tried
- Named chart setups (pullback, breakout, tight base, dip in an uptrend, 30%+ in 4 hours): none beat the average in every set. Tight bases and uptrend dips did worst.
- Smart-wallet buying (184 coins, 2,088 coin-hours, 6 hours ahead): hours with a smart buy hit +50% more often (17% against 11%) and halved more often (11% against 4%). The average was the same.

## Not tested
Holder, bundler and social limits: their past values cannot be fetched. Alpha's own picks are tracked in Results.
The backtest code is in this repo's history (branch `lab`, commit b71975f).
