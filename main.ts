// Runner: launch runner-hunter for the Pump.fun 6h Paper Sprint.
//
// Buy small stakes in fresh launches that pass a rug filter, then let the
// winners run under a trailing stop and cut losers at a hard stop. No fixed
// take-profit: the dev window shows a fat right tail (23% of coins reach 2x,
// 6.5% reach 5x, max ~15x) and capping it is what makes the pilots lose.

import { runBot } from './vendor/makefun-bot.ts';
import { createStrategy } from './strategy.ts';

const strategy = createStrategy();

await runBot({
  onBatch: (state, batch) => strategy.onBatch(state, batch),
});
