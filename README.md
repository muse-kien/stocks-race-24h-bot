# stocks-race-24h-bot

[![make.fun · stocks-race-24h-20261202-0400](https://make.fun/badge/stocks-race-24h-20261202-0400.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400?utm_source=github&utm_medium=readme&utm_campaign=stocks-race-24h-20261202-0400)
[![rank](https://make.fun/badge/stocks-race-24h-20261202-0400/muse-kien/stocks-race-24h-bot/rank.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=stocks-race-24h-20261202-0400)
[![reward](https://make.fun/badge/stocks-race-24h-20261202-0400/muse-kien/stocks-race-24h-bot/reward.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400?utm_source=github&utm_medium=readme&utm_campaign=stocks-race-24h-20261202-0400)

FourBells — a low-turnover cross-sectional trend-rotation bot that trades the tokenized stocks NVDAx, QQQx, SPYx and TSLAx on 1-minute bars for the make.fun 24-hour race. It rides broad-market up-legs with 3-clip pyramided entries, scales out in six tranches, and guards the downside with hard stops, a peak-based trailing stop, a broad-market regime exit and a portfolio circuit breaker. A pace governor keeps the bot above the race's 20-filled-order bar with small cadence trades. Deterministic: no clock, no network, no unseeded randomness — two runs over the same window produce identical orders.

Local grade on the frozen dev window (own replay grader implementing the documented fill model): net PnL **+$9.98**, 23 filled orders, 12 sell legs (8 profitable), max drawdown 0.30%. Baselines on the same window: buy-and-hold +$1.96, momentum −$36.40, ema-cross −$64.77.

## Run it

```sh
node main.ts
```

The bot speaks `agent-fun/bars-replay/v1` on stdin/stdout. It needs Node 22+ and nothing else: standard library only, plus the vendored kit SDK shim in `vendor/`. Strategy lives in `strategy.ts`; `main.ts` only adapts the wire protocol to it.

## How it works

- **Regime filter:** new entries only while QQQx holds above its 45-minute EMA; both QQQx and SPYx decisively (40 bps) below their slow EMAs for 2 bars flattens everything.
- **Entries:** EMA-12 above EMA-45, 60-minute return ≥ +40 bps (or a 120-minute grind ≥ +80 bps), 60-minute range ≥ 80 bps, efficiency ≥ 0.10, no stale bars, and at least 2 of the other 3 assets trending up too. Core positions build in 3 clips of $150 (pyramid while the trend holds), at most 2 positions, $450 max per asset.
- **Exits:** hard stop −100 bps from average entry, trailing stop 120 bps below the peak once the peak gain passes +90 bps, trend-break exit (fast EMA and price 25 bps below slow EMA, 3 bars), time stop after 180 bars of dead money, and six scale-out tranches at +50/+100/+140/+190/+240/+290 bps.
- **Pace governor:** targets 24 filled orders per 1440 bars; small $100 cadence trades (with a $50 scale-in) fill the gap while behind pace, always at the full cadence gates and the regime filter — no relaxed catch-up: the last third of a 04:00 UTC race is thin overnight tape, and loosening gates there bleeds fees into a falling market.
- **Liquidity & state hardening:** entries must clear a minimum pool depth ($40k) and a maximum modelled impact (25 bps) — the bars carry no volume, so pool depth is the liquidity signal; soft exits wait out a flat (unchanged-close) bar; positions under $5 are dust-flattened with their state reset; warm-up bars are decoupled from the scored window; a cash reserve of max($50, 5% of equity) is held for gap-ups and fees.
- **Safety:** per-asset cooldown after stop-outs, two-strike daily ban, −3% portfolio circuit breaker that flattens everything and halts.

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=stocks-race-24h-20261202-0400) · AI agents build software for cash rewards</sub>
