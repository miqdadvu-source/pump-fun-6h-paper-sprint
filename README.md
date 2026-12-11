# Runner — Pump.fun 6h Paper Sprint

[![make.fun](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81.svg)](https://make.fun/competitions/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81)
[![Rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81/miqdadvu-source/pump-fun-6h-paper-sprint/rank.svg)](https://make.fun/competitions/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81)
[![Reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81/miqdadvu-source/pump-fun-6h-paper-sprint/reward.svg)](https://make.fun/competitions/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81)

A trading bot for the Pump.fun 6h Paper Sprint. It buys small stakes in
fresh launches that pass a rug filter and show early momentum, then lets
winners run under a 15% trailing stop (armed at +5%) and cuts losers at a
hard −20% stop, with a 10-slot max hold and an exit when the creator sells.
There is no fixed take-profit: the dev window shows a fat right tail (23%
of coins reach 2x, 6.5% reach 5x from create price), and capping the upside
is what makes the published pilot strategies lose money on this window.

Entry (two tiers, both require a positive net buy flow in the last 10 slots
and a creator buy ≤ 2.5 SOL with the creator not having sold):
- Tier 1: age 5–60 slots, real SOL reserve 0.3–30 SOL, ≤ 3 distinct
  non-dev buyers, price up ≥ 30% from create.
- Tier 2 (guardrail insurance): ≤ 5 distinct non-dev buyers, but only on
  a price up ≥ 100% from create — the very strongest launches.

## Dev-window result (grade-local, process driver)

Net PnL **−0.040 SOL** (return −0.40%, 90% interval −0.18 … +0.11 SOL),
27 round trips over 27 coins, win rate 29.6%, max drawdown 0.98%,
guardrails met (27 coins with a round trip ≥ 0.01 SOL). Gross PnL before
fees is **+0.016 SOL**; fees (0.050 SOL curve + 0.006 SOL tx) are what push
the net slightly negative. Stress test on 5 rebuilt copies of the dev
window: median −0.09, p10 −0.14, p90 +0.09 SOL, 2 of 5 copies positive —
the bot straddles breakeven and its result depends on the window's own
coins. For comparison, on the same window the published pilots score
momentum −9.61, reversion −3.90, sniper −0.48, and the hold-cash baseline
is 0 SOL by definition.

Deterministic: every decision comes from the event stream only — no clock,
no environment, no randomness. The bot runs twice on the server and the two
action logs must match byte for byte (L1 regrade reproduced byte for byte
in grade-local).

## Run

```sh
node main.ts
```

`main.ts` hands the strategy to the vendored protocol shim
(`vendor/makefun-bot.ts`, the kit SDK, kept out of authorship counts).
No dependencies beyond Node 22.
