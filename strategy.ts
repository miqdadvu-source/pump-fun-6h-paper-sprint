// Runner: a launch runner-hunter for the Pump.fun 6h Paper Sprint.
//
// Idea (from the dev window, not copied from any pilot): most pump.fun coins
// dump, but a fat right tail runs 2x-15x from its create price. A fixed
// take-profit caps those runners and is what makes the pilots lose money
// (the sniper's +15% TP loses 0.48 SOL on the dev window). So this bot buys
// small stakes in fresh launches that pass a rug filter and show early
// momentum, then lets winners run under a trailing stop and cuts losers at
// a hard stop. No fixed TP.
//
// Entry (v2l, two tiers; both require a positive net buy flow in the last
// 10 slots, a creator buy <= 2.5 SOL, and the creator not having sold):
// - Tier 1: age 5-60 slots, real SOL reserve 0.3-30 SOL, <= 3 distinct
//   non-dev buyers (anti-bundle), price up >= 30% from create.
// - Tier 2 (guardrail insurance): <= 5 distinct non-dev buyers, but only
//   on a price up >= 100% from create — the very strongest launches.
// Later entry avoids the create-pump latency tax and the immediate dump.
// One entry per coin, stake 0.1 SOL (the 1% order cap binds).
// Exit: trailing stop 15% from peak (armed once up 5%), hard stop -20%,
// max hold 10 slots, exit when the creator sells while held.
//
// Deterministic: every decision comes from the event stream only. No clock,
// no env, no Math.random. All arithmetic is bigint.

import type { Batch, BotState, OrderInput, Pubkey } from './vendor/makefun-bot.ts';

const BPS = 10000n;
const FEE_BPS = 125n;

export interface Params {
  minAge: number;
  maxAge: number;
  stakeLamports: bigint;
  minBuyLamports: bigint;
  minRealSol: bigint;
  maxRealSol: bigint;
  maxDevBuy: bigint;
  maxBuyers: number;
  maxEntriesPerCoin: number;
  /** Buy only when the price is up this much (bps) from the create price. */
  minRunupBps: number;
  /**
   * Guardrail-insurance tier: coins with more buyers (up to maxBuyers2) may
   * still enter, but only on a much stronger run-up (minRunupBps2). This
   * keeps the coin count safely above the 20-coin guardrail on an unseen
   * window without letting the looser filter's losers dominate.
   */
  maxBuyers2: number;
  minRunupBps2: number;
  /** Buy only when the net buy flow (lamports) in the last flowWindow slots is above this. */
  minFlowLamports: bigint;
  flowWindow: number;
  trailBps: number;
  trailArmBps: number;
  slBps: number;
  maxHold: number;
  exitOnDevSell: boolean;
  buySlippageBps: number;
}

export const DEFAULT_PARAMS: Params = {
  minAge: 5,
  maxAge: 60, // v2h test: wider window for guardrail margin
  stakeLamports: 100_000_000n, // 0.1 SOL — v2f showed the 1% cap binds, stake is not the lever
  minBuyLamports: 5_000_000n, // 0.005 SOL
  minRealSol: 300_000_000n, // 0.3 SOL
  maxRealSol: 30_000_000_000n, // 30 SOL
  maxDevBuy: 2_500_000_000n, // 2.5 SOL
  maxBuyers: 3,
  maxEntriesPerCoin: 1,
  minRunupBps: 3000, // v2d: price up >= 30% from create
  maxBuyers2: 5, // v2l: guardrail-insurance tier, stricter
  minRunupBps2: 10000, // v2l: ... but only on >= 100% run-up
  minFlowLamports: 0n, // net buy flow positive in the last flowWindow slots
  flowWindow: 10,
  trailBps: 1500, // 15% trailing stop
  trailArmBps: 500, // arm once up 5%
  slBps: 2000, // hard stop -20%
  maxHold: 10, // slots — v2d (best): short hold
  exitOnDevSell: true,
  buySlippageBps: 10000,
};

interface Tick {
  slot: number;
  isBuy: boolean;
  sol: bigint;
}

interface Coin {
  mint: Pubkey;
  createSlot: number;
  creator: Pubkey;
  /** Create-time reserves: the run-up is measured against them. */
  vq0: bigint;
  vt0: bigint;
  devBuy: bigint;
  trades: number;
  buyers: Set<Pubkey>;
  devSold: boolean;
  /** Trades of the last flowWindow slots (older ones dropped as new ones come). */
  recent: Tick[];
  entries: number;
  done: boolean;
  complete: boolean;
}

interface Held {
  openedSlot: number;
  peak: bigint; // best liquidation value seen (lamports)
}

export interface Strategy {
  onBatch(state: BotState, batch: Batch): OrderInput[];
}

/** What selling `tokens` against (vq, vt) would pay after curve fees. */
function sellValue(tokens: bigint, vq: bigint, vt: bigint): bigint {
  if (tokens <= 0n || vt <= 0n) return 0n;
  const q = (tokens * vq) / (vt + tokens);
  return q - (q * FEE_BPS + BPS - 1n) / BPS;
}

export function createStrategy(params: Params = DEFAULT_PARAMS): Strategy {
  const P = params;
  const coins = new Map<Pubkey, Coin>();
  const held = new Map<Pubkey, Held>();
  const selling = new Set<Pubkey>();

  function readEvents(batch: Batch): void {
    for (const e of batch.events) {
      if (e.event === 'CreateEvent') {
        coins.set(e.mint, {
          mint: e.mint,
          createSlot: e.slot,
          creator: e.creator,
          vq0: BigInt(e.virtual_quote_reserves),
          vt0: BigInt(e.virtual_token_reserves),
          devBuy: 0n,
          trades: 0,
          buyers: new Set(),
          devSold: false,
          recent: [],
          entries: 0,
          done: false,
          complete: false,
        });
      } else if (e.event === 'TradeEvent') {
        const c = coins.get(e.mint);
        if (c === undefined) continue;
        const sol = BigInt(e.sol_amount);
        c.trades += 1;
        c.recent.push({ slot: e.slot, isBuy: e.is_buy, sol });
        while (c.recent.length > 0 && e.slot - c.recent[0].slot > P.flowWindow) c.recent.shift();
        const isDev = e.user === c.creator;
        if (e.is_buy) {
          if (isDev) c.devBuy += sol;
          else c.buyers.add(e.user);
        } else if (isDev) {
          c.devSold = true;
        }
      } else if (e.event === 'CompleteEvent') {
        const c = coins.get(e.mint);
        if (c !== undefined) c.complete = true;
      }
    }
    // A sell that filled frees the mint from "selling" and drops its peak
    // tracking; a rejected/failed sell only frees it from "selling" so the
    // next batch can retry the exit (the peak record stays).
    for (const f of batch.fills) {
      if (f.side === 'sell') {
        selling.delete(f.mint);
        if (f.status === 'filled') held.delete(f.mint);
      }
    }
  }

  function exits(state: BotState, batch: Batch): OrderInput[] {
    const out: OrderInput[] = [];
    for (const [mint, pos] of state.positions) {
      const curve = state.curves.get(mint);
      if (curve === undefined || curve.complete) continue;
      if (selling.has(mint)) continue;
      const h = held.get(mint);
      if (h === undefined) continue;
      const value = sellValue(pos.token_amount, curve.virtual_quote_reserves, curve.virtual_token_reserves);
      if (value > h.peak) h.peak = value;
      const cost = pos.cost_lamports;
      const armed = h.peak >= (cost * BigInt(BPS + BigInt(P.trailArmBps))) / BPS;
      const trailHit = armed && value <= (h.peak * BigInt(BPS - BigInt(P.trailBps))) / BPS;
      const stopHit = value <= (cost * BigInt(BPS - BigInt(P.slBps))) / BPS;
      const stale = batch.slot - h.openedSlot > P.maxHold;
      const coin = coins.get(mint);
      const devSold = P.exitOnDevSell && coin !== undefined && coin.devSold;
      if (trailHit || stopHit || stale || devSold) {
        out.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10000 });
        selling.add(mint);
        const c = coins.get(mint);
        if (c !== undefined) c.done = true;
        // held stays until the sell fills (see readEvents).
      }
    }
    return out;
  }

  function entries(state: BotState, batch: Batch): OrderInput[] {
    const out: OrderInput[] = [];
    const txFee = state.txFeeLamports();
    // Track the cash this batch's buys will consume, so a busy batch does
    // not send more buys than the account can pay for.
    let free = state.freeCashLamports();
    const openCount = state.committedPositionCount();
    if (openCount >= 5) return out;
    let room = 5 - openCount;
    for (const [mint, c] of coins) {
      if (room <= 0 || out.length >= 16) break;
      if (free < P.minBuyLamports + txFee) break;
      if (c.done || c.complete || c.entries >= P.maxEntriesPerCoin) continue;
      const age = batch.slot - c.createSlot;
      if (age < P.minAge || age > P.maxAge) continue;
      if (c.trades < 1) continue;
      if (c.devBuy > P.maxDevBuy) continue;
      if (c.devSold) continue;
      // (buyer count is enforced by the tiered momentum check below)
      const curve = state.curves.get(mint);
      if (curve === undefined || curve.complete) continue;
      const realSol = curve.real_quote_reserves;
      if (realSol < P.minRealSol || realSol > P.maxRealSol) continue;
      // Momentum: price up from create, net buy flow positive. Two tiers:
      // the strict tier (<= maxBuyers at >= minRunupBps) and the insurance
      // tier (<= maxBuyers2 at >= minRunupBps2) for guardrail margin.
      if (c.vq0 > 0n && c.vt0 > 0n) {
        const runup = (curve.virtual_quote_reserves * c.vt0 * BPS) / (curve.virtual_token_reserves * c.vq0);
        const tier1 = c.buyers.size <= P.maxBuyers && runup >= BPS + BigInt(P.minRunupBps);
        const tier2 = c.buyers.size <= P.maxBuyers2 && runup >= BPS + BigInt(P.minRunupBps2);
        if (!tier1 && !tier2) continue;
      }
      let flow = 0n;
      for (const t of c.recent) {
        if (batch.slot - t.slot > P.flowWindow) continue;
        flow += t.isBuy ? t.sol : -t.sol;
      }
      if (flow <= P.minFlowLamports) continue;
      if (state.positions.has(mint) || selling.has(mint)) continue;
      const cap = state.maxBuyLamports(mint);
      let amount = P.stakeLamports;
      if (amount > cap) amount = cap;
      const avail = free - txFee;
      if (amount > avail) amount = avail;
      if (amount < P.minBuyLamports) continue;
      out.push({ side: 'buy', mint, quote_lamports: amount, max_slippage_bps: P.buySlippageBps });
      free -= amount + txFee;
      c.entries += 1;
      held.set(mint, { openedSlot: batch.slot, peak: 0n });
      room -= 1;
    }
    return out;
  }

  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      readEvents(batch);
      // A buy that filled starts tracking its peak from its cost.
      for (const f of batch.fills) {
        if (f.side === 'buy' && f.status === 'filled') {
          const h = held.get(f.mint);
          const pos = state.positions.get(f.mint);
          if (h !== undefined && pos !== undefined && h.peak === 0n) {
            h.peak = pos.cost_lamports;
          }
        }
      }
      const sell = exits(state, batch);
      const buy = entries(state, batch);
      const orders = [...sell, ...buy].slice(0, 16);
      return orders;
    },
  };
}
