# Pump.fun 6H Paper Sprint 2

[![Bounty](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e)
[![Rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e/cloudberry08/pumpfun-6h-paper-sprint-2/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e)
[![Reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e/cloudberry08/pumpfun-6h-paper-sprint-2/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e)

A deterministic paper-trading bot for make.fun's `pumpfun-replay` template
(`pumpfun-forward-6h`, ranked by `net_pnl`). Entry for the
[Pump.fun 6H Paper Sprint: Free Entry, Top 10 Paid](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e)
bounty, by @cloudberry.

## Strategy: launch-pop scalp

Buy a fresh launch in its first few slots, before the crowd arrives (at most
2 distinct buyers), and sell the launch pop: take profit at +10%, cut at
-12%, never hold past 10 slots. One buy per coin, sized by the 1% reserve
cap, never pyramided. A drawdown only halves new size, never halts the bot.

This is the second sprint in this series. The first sprint's bot
(sniper-plus: early crowd entries, pyramids to 2.5 SOL, +150% take-profit)
finished #1,993 of 2,089 with -1.97 SOL on its final window — it bought
after the crowd, capped its winners, and its 22% drawdown halt sidelined it
early. This entry does the opposite: buy before the crowd, bank the small
pop fast, keep the drawdown tiny.

## Dev-window results (official grader, `grade-local --driver process`)

- Net **-0.25 SOL** on the frozen 24h dev window (1222 mints), max drawdown
  **0.032**, 382 distinct mints.
- The dev window is dump-dominated (median coin peaks 1.24x), so no tested
  strategy is positive on it; the scalp is the closest to breakeven. A
  crowd-riding variant (buy >=6 buyers + >=2 SOL inflow, bank half at +15%,
  15% trailing stop) scored -0.94 SOL, and every pyramiding variant lost
  -5.5 to -9.9 SOL with drawdowns up to 0.99 — so this entry does not
  pyramid. The ride leg is still in `strategy.ts`, disabled
  (`maxRideOpen: 0`), for future work.

## Run

`main.ts` runs on Node 22 with no dependencies and no arguments. The grader
runs it bare as `node /bot/main.ts`; it reads batches from stdin and replies
with orders. Deterministic: no clock, no randomness, no I/O.

## Files

- `main.ts` — entrypoint: hands the strategy to the replay shim.
- `strategy.ts` — the bot: scalp leg (ships) + ride leg (disabled).
- `vendor/makefun-bot.ts` — the house protocol shim, copied from the kit's
  `sdk/ts/makefun-bot.ts`.
- `LICENSE` — MIT.
