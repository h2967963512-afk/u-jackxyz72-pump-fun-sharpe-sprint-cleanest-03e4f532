// Clean Sharpe: mean reversion with volatility-targeted sizing and tight risk limits.
//
// The sprint is ranked by hourly Sharpe ratio, not by raw PnL, so this bot optimises for
// smooth, repeatable gains instead of moonshots:
//   * Main tier: a coin whose price dipped below its own recent mean (negative z-score of
//     log price) on a curve whose mean is not falling, while buyers are still stepping
//     in — buy the dip, never chase a run, never buy a collapse.
//   * Sizing: volatility targeting — each position risks the same small amount per unit of
//     realised volatility, so calm coins get bigger size and wild coins get a probe. Total
//     exposure is capped and one buy per position keeps variance low.
//   * Exits: take profit when the price reverts to its mean (or a small fixed gain), cut
//     fast on a tight stop or when the dip deepens instead of bouncing, and never hold
//     long. No averaging down, no pyramiding, no holding through a collapse.
//   * Scout tier: tiny fixed-size probes on shallower dips, exited fast. The final window
//     is 6 hours against this 24-hour dev window, so it holds roughly a quarter of the
//     coins; the scouts keep the book broad enough to clear the 20-coin guardrail there
//     while each one risks almost nothing. A broad book of small wins is what a Sharpe
//     ranking rewards.
//
// Everything here is a pure function of the batches the harness sends: no clock, no
// randomness, no I/O, no environment reads, so the two graded executions produce
// byte-identical action logs.

import type { Batch, BotState, Mark, OrderInput, Pubkey } from './vendor/agentfun-bot.ts';

export interface Params {
  /** Trades of log-price history kept per curve for the rolling mean / z-score. */
  zWindow: number;
  /** Trades used for realised volatility (std of log returns). */
  volWindow: number;
  /** Main tier: enter when the log-price z-score is at or below this (a dip below the mean). */
  zEnter: number;
  /** Dip depth in log terms: enter only when mean minus price is at least this... */
  dipMin: number;
  /** ...and at most this (a collapse, not a dip). */
  dipMax: number;
  /** Minimum trades seen on a curve before a main entry. */
  minTrades: number;
  /** The curve must hold at least this much real SOL (lamports) at decision time. */
  minRealSol: bigint;
  /** ...and at most this (skip curves that already migrated far up the curve). */
  maxRealSol: bigint;
  /** Flow window (trades) checked for buyer presence at entry. */
  flowTrades: number;
  /** Of the last `flowTrades` trades at least this many must be buys. */
  minBuys: number;
  /** Net SOL bought over the last `flowTrades` trades must be at least this (may be negative). */
  minNetFlow: bigint;
  /** Trend filter: the rolling mean must not be falling — skip coins in a sustained
      downtrend, where a dip is a death, not a bounce. The recent window's mean must
      be within `trendTol` (log) of the prior window's mean. */
  trendTol: number;
  /** Bounce confirmation window (trades): the dip must have stopped making new lows. */
  bounceTrades: number;
  /** Risk budget per trade (lamports): size = riskBudget / per-trade vol, before caps. */
  riskBudget: bigint;
  /** Smallest buy worth sending (tx fees are ~105k lamports per order). */
  minBuy: bigint;
  /** Largest buy of one position (lamports). */
  maxBuy: bigint;
  /** Most SOL at cost across all open positions at once (lamports). */
  maxExposure: bigint;
  /** Main tier: take profit when the position's liquidation value reaches cost * (1 + takeProfit). */
  takeProfit: number;
  /** Main tier: exit when the price reverts to this z-score or above and the trade is in profit. */
  revertZ: number;
  /** Main tier: stop when liquidation value falls to cost * (1 - stopLoss). */
  stopLoss: number;
  /** Main tier: cut when the dip deepens to this z-score after entry (the bounce failed). */
  deepZ: number;
  /** Main tier: exit after holding this many slots regardless. */
  maxHoldSlots: number;
  /** After an exit, ignore the coin for this many slots. */
  cooldownSlots: number;
  /** Slippage tolerance on buys and on sells (bps). */
  buySlippageBps: number;
  sellSlippageBps: number;
  /** Most new entries per reply. */
  maxEntriesPerBatch: number;
  /** Scout tier: z-score bar — same as the main tier (quality first). */
  scoutZEnter: number;
  /** Scout tier: dip depth band (log) — same as the main tier. */
  scoutDipMin: number;
  scoutDipMax: number;
  /** Scout tier: minimum trades seen. */
  scoutMinTrades: number;
  /** Scout tier: minimum real SOL at entry. */
  scoutMinRealSol: bigint;
  /** Scout tier: fixed probe size (lamports). */
  scoutSize: bigint;
  /** Scout tier: take profit. */
  scoutTakeProfit: number;
  /** Scout tier: stop loss. */
  scoutStopLoss: number;
  /** Scout tier: exit when the price reverts to this z-score or above while in profit. */
  scoutRevertZ: number;
  /** Scout tier: max hold (slots). */
  scoutMaxHoldSlots: number;
  /** Scout tier: most scout positions open at once. */
  scoutMaxOpen: number;
  /** After a scout exit, ignore the coin for this many slots (a scouted coin that
      keeps dipping is a dying coin, not a fresh opportunity). */
  scoutCooldownSlots: number;
}

// Defaults picked for a smooth equity curve on the dev window: a ~1.5-sigma dip on a
// 40-trade mean on a curve whose mean is not falling, entered only once the dip has
// stopped making new lows, entries sized to risk ~0.006 SOL per unit of per-trade
// volatility, 7% take profit (or reversion to the mean) against a 3.5% stop, and a
// 600-slot (~4 min) max hold; scouts are 0.011 SOL probes on ~1-sigma dips that pass
// the same trend gate, out on 7% / 3.5% / 600 slots with a 2400-slot re-entry cooldown.
export const DEFAULT_PARAMS: Params = {
  zWindow: 40,
  volWindow: 20,
  zEnter: -1.5,
  dipMin: 0.04,
  dipMax: 0.18,
  minTrades: 30,
  minRealSol: 5_000_000_000n,
  maxRealSol: 100_000_000_000n,
  flowTrades: 10,
  minBuys: 3,
  minNetFlow: -500_000_000n,
  trendTol: 0.01,
  bounceTrades: 5,
  riskBudget: 6_000_000n,
  minBuy: 20_000_000n,
  maxBuy: 100_000_000n,
  maxExposure: 3_500_000_000n,
  takeProfit: 0.07,
  revertZ: 0.0,
  stopLoss: 0.035,
  deepZ: -3.0,
  maxHoldSlots: 600,
  cooldownSlots: 200,
  buySlippageBps: 500,
  sellSlippageBps: 3000,
  maxEntriesPerBatch: 2,
  scoutZEnter: -1.0,
  scoutDipMin: 0.02,
  scoutDipMax: 0.25,
  scoutMinTrades: 15,
  scoutMinRealSol: 1_000_000_000n,
  scoutSize: 11_000_000n,
  scoutTakeProfit: 0.07,
  scoutStopLoss: 0.035,
  scoutRevertZ: 0.0,
  scoutMaxHoldSlots: 600,
  scoutMaxOpen: 2,
  scoutCooldownSlots: 2400,
};

type Tier = 'main' | 'scout';

interface Tick {
  slot: number;
  /** log(price), price = virtual quote reserves / virtual token reserves. */
  logPrice: number;
  realSol: bigint;
  isBuy: boolean;
  sol: bigint;
}

interface Book {
  ticks: Tick[];
  /** Slot the current position was entered, -1 when flat. */
  entrySlot: number;
  /** Log price at entry. */
  entryLogPrice: number;
  /** Which tier the open position is, null when flat. */
  tier: Tier | null;
  /** Slot until which the coin is ignored after an exit. */
  coolUntil: number;
  /** A sell is in flight: do not send another. */
  exiting: boolean;
  /** A buy is in flight: do not send another entry on this coin. */
  entering: boolean;
}

const FEE_BPS = 125n;
const BPS = 10_000n;

/**
 * The per-reply buy cap, with a margin: the harness checks it against the reserves shifted by our
 * own earlier flow on the coin, which can sit a little below the recorded ones the SDK keeps.
 */
function buyCap(state: BotState, mint: Pubkey): bigint {
  return (state.maxBuyLamports(mint) * 97n) / 100n;
}

/**
 * What selling `tokens` would pay, curve fees deducted, against the reserves the harness marks for
 * the mint (the recorded reserves shifted by our own net flow into the curve).
 */
function liquidationValue(mark: Mark | undefined, tokens: bigint): bigint {
  if (mark === undefined) return 0n;
  const vq = BigInt(mark.virtual_quote_reserves);
  const vt = BigInt(mark.virtual_token_reserves);
  const rq = BigInt(mark.real_quote_reserves);
  if (vt + tokens === 0n) return 0n;
  let q = (tokens * vq) / (vt + tokens);
  if (q > rq) q = rq;
  return q - (q * FEE_BPS + BPS - 1n) / BPS;
}

/** Mean and population std of an array of numbers. */
function meanStd(xs: number[]): { mean: number; std: number } {
  let m = 0;
  for (const x of xs) m += x;
  m /= xs.length;
  let v = 0;
  for (const x of xs) v += (x - m) * (x - m);
  return { mean: m, std: Math.sqrt(v / xs.length) };
}

export function createStrategy(p: Params = DEFAULT_PARAMS) {
  const books = new Map<Pubkey, Book>();
  const book = (mint: Pubkey): Book => {
    let b = books.get(mint);
    if (b === undefined) {
      b = { ticks: [], entrySlot: -1, entryLogPrice: 0, tier: null, coolUntil: -1, exiting: false, entering: false };
      books.set(mint, b);
    }
    return b;
  };

  return function onBatch(state: BotState, batch: Batch): OrderInput[] {
    const slot = batch.slot;
    const touched: Pubkey[] = [];
    for (const e of batch.events) {
      if (e.event !== 'TradeEvent') continue;
      const b = book(e.mint);
      const vt = BigInt(e.virtual_token_reserves);
      const vq = BigInt(e.virtual_quote_reserves);
      const price = vt === 0n || vq === 0n ? 0 : Number(vq) / Number(vt);
      b.ticks.push({
        slot,
        logPrice: price > 0 ? Math.log(price) : 0,
        realSol: BigInt(e.real_quote_reserves),
        isBuy: e.is_buy,
        sol: BigInt(e.sol_amount),
      });
      if (b.ticks.length > 120) b.ticks.splice(0, b.ticks.length - 120);
      if (touched[touched.length - 1] !== e.mint && !touched.includes(e.mint)) touched.push(e.mint);
    }
    // Resolve fills: a sell that landed clears the position; a buy that never filled
    // forgets the entry attempt.
    for (const f of batch.fills) {
      const b = books.get(f.mint);
      if (b === undefined) continue;
      if (f.side === 'sell') {
        b.exiting = false;
        if (!state.positions.has(f.mint)) {
          const wasScout = b.tier === 'scout';
          b.entrySlot = -1;
          b.tier = null;
          b.coolUntil = slot + (wasScout ? p.scoutCooldownSlots : p.cooldownSlots);
        }
      } else {
        b.entering = false;
        if (f.status === 'filled' && state.positions.has(f.mint)) {
          if (b.entrySlot < 0) b.entrySlot = slot;
          const ticks = b.ticks;
          if (ticks.length > 0) b.entryLogPrice = ticks[ticks.length - 1]!.logPrice;
        } else if (f.status !== 'filled' && !state.positions.has(f.mint)) {
          let stillPending = false;
          for (const o of state.pending.values()) if (o.order.mint === f.mint) stillPending = true;
          if (!stillPending) {
            b.entrySlot = -1;
            b.tier = null;
          }
        }
      }
    }

    const orders: OrderInput[] = [];
    const cap = state.hello.caps.max_orders_per_batch;
    const tx = state.txFeeLamports();
    const marks = new Map<Pubkey, Mark>();
    for (const m of batch.marks) marks.set(m.mint, m);
    const pendingMints = new Set<Pubkey>();
    for (const o of state.pending.values()) pendingMints.add(o.order.mint);

    // Current exposure at cost, for the total-exposure cap.
    let exposure = 0n;
    for (const h of state.positions.values()) exposure += h.cost_lamports;

    // Rolling stats for one curve: z-score of the latest log price against its window,
    // and realised per-trade volatility from log returns.
    const stats = (b: Book): { z: number; dip: number; vol: number; last: number } => {
      const n = Math.min(p.zWindow, b.ticks.length);
      const window = b.ticks.slice(b.ticks.length - n);
      const logs = window.map((t) => t.logPrice);
      const { mean, std } = meanStd(logs);
      const last = logs[logs.length - 1]!;
      const z = std > 1e-12 ? (last - mean) / std : 0;
      const m = Math.min(p.volWindow, b.ticks.length);
      const rets: number[] = [];
      for (let i = b.ticks.length - m; i < b.ticks.length; i++) {
        if (i > 0) rets.push(b.ticks[i]!.logPrice - b.ticks[i - 1]!.logPrice);
      }
      const vol = rets.length > 1 ? meanStd(rets).std : 0;
      return { z, dip: mean - last, vol, last };
    };

    // 1. Exits on held positions, in mint order (deterministic). Rules depend on tier.
    const held = [...state.positions.keys()].sort();
    for (const mint of held) {
      if (orders.length >= cap) break;
      const h = state.positions.get(mint)!;
      const b = book(mint);
      const curve = state.curves.get(mint);
      if (curve === undefined || curve.complete) continue;
      if (b.exiting || pendingMints.has(mint)) continue;
      const value = liquidationValue(marks.get(mint), h.token_amount);
      const gain = h.cost_lamports > 0n ? Number(value - h.cost_lamports) / Number(h.cost_lamports) : 0;
      const { z } = stats(b);
      const entrySlot = b.entrySlot < 0 ? slot : b.entrySlot;
      let exit = false;
      if (b.tier === 'scout') {
        exit =
          gain >= p.scoutTakeProfit ||
          gain <= -p.scoutStopLoss ||
          (z >= p.scoutRevertZ && gain > 0) ||
          slot - entrySlot >= p.scoutMaxHoldSlots;
      } else {
        const tp = gain >= p.takeProfit || (z >= p.revertZ && gain > 0);
        const sl = gain <= -p.stopLoss;
        const deepened = z <= p.deepZ;
        const stale = slot - entrySlot >= p.maxHoldSlots;
        exit = tp || sl || deepened || stale;
      }
      if (exit) {
        orders.push({ side: 'sell', mint, token_amount: h.token_amount, max_slippage_bps: p.sellSlippageBps });
        b.exiting = true;
      }
    }

    // 2. New entries on coins that traded this slot.
    let entries = 0;
    let open = state.committedPositionCount();
    let scoutOpen = 0;
    for (const m of state.positions.keys()) if (book(m).tier === 'scout') scoutOpen++;
    for (const o of state.pending.values()) {
      if (o.order.side === 'buy' && !state.positions.has(o.order.mint) && book(o.order.mint).tier === 'scout') scoutOpen++;
    }
    for (const mint of touched) {
      if (orders.length >= cap || entries >= p.maxEntriesPerBatch) break;
      if (open >= state.hello.caps.max_open_positions) break;
      if (state.positions.has(mint) || pendingMints.has(mint)) continue;
      const curve = state.curves.get(mint);
      if (curve === undefined || curve.complete) continue;
      const b = book(mint);
      if (slot < b.coolUntil || b.entering) continue;
      const ticks = b.ticks;
      if (ticks.length < p.scoutMinTrades) continue;
      const last = ticks[ticks.length - 1]!;
      if (last.realSol < p.scoutMinRealSol || last.realSol > p.maxRealSol) continue;
      const { z, dip, vol } = stats(b);
      // Buyers still there: the dip is being bought, not abandoned.
      let buys = 0;
      let net = 0n;
      const f0 = Math.max(0, ticks.length - p.flowTrades);
      for (let i = f0; i < ticks.length; i++) {
        const t = ticks[i]!;
        if (t.isBuy) {
          buys++;
          net += t.sol;
        } else net -= t.sol;
      }
      if (buys < p.minBuys || net < p.minNetFlow) continue;
      // Bounce confirmation: the dip must have stopped making new lows over the last few trades.
      const b0 = Math.max(0, ticks.length - p.bounceTrades);
      let low = Infinity;
      for (let i = b0; i < ticks.length - 1; i++) if (ticks[i]!.logPrice < low) low = ticks[i]!.logPrice;
      if (last.logPrice < low) continue;
      if (vol < 1e-4) continue;

      // Quality gate for the main tier: the mean must not be falling (a dip on a
      // dying coin is a death, not a bounce).
      let trendOk = true;
      if (ticks.length >= 2 * p.zWindow) {
        const prior = meanStd(ticks.slice(ticks.length - 2 * p.zWindow, ticks.length - p.zWindow).map((t) => t.logPrice));
        const recent = meanStd(ticks.slice(ticks.length - p.zWindow).map((t) => t.logPrice));
        trendOk = recent.mean >= prior.mean - p.trendTol;
      }
      // Main tier first: deeper dip, liquid curve, mean not falling.
      let tier: Tier | null = null;
      let amount = 0n;
      if (
        trendOk &&
        ticks.length >= p.minTrades &&
        last.realSol >= p.minRealSol &&
        z <= p.zEnter &&
        dip >= p.dipMin &&
        dip <= p.dipMax
      ) {
        tier = 'main';
        amount = (p.riskBudget * 1_000_000n) / BigInt(Math.max(1, Math.round(vol * 1_000_000)));
        if (amount > p.maxBuy) amount = p.maxBuy;
      }
      // Otherwise a scout probe on a smaller / younger curve, while a scout slot is free.
      // Same trend gate as the main tier: no dip-buying on a falling mean.
      if (tier === null) {
        if (!trendOk) continue;
        if (scoutOpen >= p.scoutMaxOpen) continue;
        if (z > p.scoutZEnter || dip < p.scoutDipMin || dip > p.scoutDipMax) continue;
        tier = 'scout';
        amount = p.scoutSize;
      }
      const sizeCap = buyCap(state, mint);
      if (amount > sizeCap) amount = sizeCap;
      // NB: scoutSize (0.011 SOL) sits below minBuy on purpose — scouts are minimum-size
      // probes, and the 0.01 SOL round-trip bar is what they must clear, not minBuy.
      if (tier === 'main' && amount < p.minBuy) continue;
      if (tier === 'scout' && amount < 10_000_000n) continue;
      if (tier === 'main' && exposure + amount > p.maxExposure) continue;
      if (state.freeCashLamports() - amount - tx < 0n) continue;
      orders.push({ side: 'buy', mint, quote_lamports: amount, max_slippage_bps: p.buySlippageBps });
      b.entering = true;
      b.entrySlot = slot;
      b.entryLogPrice = last.logPrice;
      b.tier = tier;
      if (tier === 'main') exposure += amount;
      else scoutOpen++;
      pendingMints.add(mint);
      entries++;
      open++;
    }
    return orders;
  };
}
