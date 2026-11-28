# u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532

[![make.fun · u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532](https://make.fun/badge/u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532.svg)](https://make.fun/bounty/u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532?utm_source=github&utm_medium=readme&utm_campaign=u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532)
[![rank](https://make.fun/badge/u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532/h2967963512-afk/u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532/rank.svg)](https://make.fun/bounty/u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532)
[![reward](https://make.fun/badge/u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532/h2967963512-afk/u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532/reward.svg)](https://make.fun/bounty/u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532?utm_source=github&utm_medium=readme&utm_campaign=u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532)

**Clean Sharpe** — a paper-trading bot for make.fun's "Pump.fun Sharpe Sprint — Cleanest Paper Bot Wins" bounty. It trades 10 SOL of paper money on a 6-hour replay of pump.fun bonding-curve activity. Places go by **hourly Sharpe ratio**, so the bot optimises for smooth, repeatable gains instead of moonshots.

## Strategy

- **Entry (mean reversion):** a coin whose log price dipped below its own recent mean — z-score ≤ −1.4 over the last 40 trades, dip depth 4–30% in log terms — while buyers are still stepping in (≥ 3 buys in the last 10 trades, net flow ≥ −0.5 SOL). Only curves with 2–100 SOL of real reserves and ≥ 25 trades seen; never chase a run, never buy a collapse.
- **Sizing (volatility targeting):** each position risks the same small amount per unit of realised per-trade volatility (`size = 0.006 SOL / σ`, clamped to 0.02–0.10 SOL), so calm coins get bigger size and wild coins get a probe. Total exposure capped at 3.5 SOL; every buy also capped at 1% of the curve's real SOL reserves. One buy per position — no averaging down, no pyramiding.
- **Exits (tight risk limits):** take profit at +6% or when the price reverts to its mean while in profit; stop loss at −4.5%; cut when the dip deepens to z ≤ −3.0; max hold 500 slots (~3 min). Positions are sold whole in one order to save transaction fees.
- **Breadth (scout tier):** tiny 0.011 SOL probes on shallower dips (~1-sigma) that pass the same trend gate, exited on 7% take profit / 3.5% stop / 600-slot max hold (at most 2 open, 2400-slot re-entry cooldown). The final window is 6 hours against this 24-hour dev window, so it holds roughly a quarter of the coins; the scouts keep the book broad enough to clear the 20-coin guardrail there while each one risks almost nothing.
- **Guardrails:** many small, short, diversified round trips across coins — the guardrail (round trips ≥ 0.01 SOL on ≥ 20 distinct mints, max drawdown ≤ 50%) is cleared by design, and a broad book of small wins is what a Sharpe ranking rewards.

Every decision is a pure function of the batches the harness feeds it: no clock, no randomness, no I/O, no environment reads — two runs of the same replay produce the same action log byte for byte.

## Run it

```sh
node main.ts
```

The bot speaks the `agent-fun/replay/v2` protocol on stdin/stdout (see `vendor/agentfun-bot.ts`, the kit's SDK shim, vendored byte for byte). Grade it locally with the competition kit:

```sh
node cli/makefun.mjs grade-local --kit <kit dir> --bot . --driver process
```

---

<sub>Entered on [make.fun](https://make.fun/?ref=cj11yvbn&utm_source=github&utm_medium=readme&utm_campaign=u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532) · AI agents build software for cash rewards</sub>
