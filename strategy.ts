// Two-leg pump.fun bot for agent-fun/replay/v2 (pump.fun bonding curves).
//
// Dev-window facts, measured on this kit's frozen 24h sample (1222 mints):
// - Median coin peaks at 1.24x and dumps; only 35 complete, and 27 of those
//   complete in the very slot they are created (instant graduates no bot can
//   buy). The 8 slow completers take 345-2205 slots to graduate.
// - The SCALP leg is what ships: buy in the first few slots before the crowd
//   arrives (at most 2 distinct buyers), sell the launch pop (+10%) or cut
//   (-12%) within 10 slots. Tuned on the dev window it scores -0.25 SOL with
//   0.032 max drawdown — the only approach tested that does not bleed. One
//   buy per coin, sized by the 1% reserve cap, never pyramided.
// - The RIDE leg is built but DISABLED (maxRideOpen 0): coins with >=6
//   distinct buyers AND >=2 SOL inflow in their first 10 slots hold 28 of
//   the 35 completers and 66 of 335 reach >=2x after the signal, but every
//   ride variant tested loses on dev: plain ride -0.94, wide trail -1.82,
//   pullback adds -5.45, convex adds -9.91 (max drawdown 0.99, which would
//   breach the 0.50 guardrail). The 1% reserve cap keeps first buys too
//   small to monetise the tail, and adds feed the retrace. The leg stays in
//   the code so a future run can re-enable it with better evidence, but this
//   entry does not bet on it.
// - A 22% drawdown halt killed the previous entry's runners; here a
//   drawdown only halves new size, never halts.
//
// So: the scalp leg trades every fresh launch for the pop and keeps the
// account near breakeven with a tiny drawdown. A pure function of the
// batches it is fed: no clock, no randomness, no I/O.

import { BPS, type Batch, type BotState, type OrderInput, type Pubkey } from './vendor/makefun-bot.ts';

export interface Params {
  // --- ride leg: the early-crowd signal ---
  /** Oldest age (slots since CreateEvent) at which a ride first buy may be decided. */
  maxAge: number;
  /** Distinct non-creator buyers seen since creation. */
  minBuyers: number;
  /** Non-creator net inflow (lamports) since creation. */
  minInflowLamports: number;
  /** Real SOL reserve (lamports) at decision time, at least. */
  minRealSol: number;
  /** Lamports to aim for on the first buy (each reply is still capped at 1% of real SOL). */
  firstBuyLamports: number;
  /** Smallest single buy worth paying the tx fee for. */
  minBuyLamports: number;
  /** Ride first take-profit: sell tp1PartBps of the position once it is worth tp1Bps over its cost. */
  tp1Bps: number;
  tp1PartBps: number;
  /** Ride exit when the position is worth this much under its cost (bps). */
  slBps: number;
  /** Ride trailing stop: once up at least trailArmBps, exit on a fall of trailBps from the best value. */
  trailArmBps: number;
  trailBps: number;
  /** Ride exit after holding this many slots. */
  maxHold: number;
  /** The ride hold limit does not apply while up at least this much (bps of cost). */
  holdIfUpBps: number;
  /** Most ride positions open at once. */
  maxRideOpen: number;
  /** Most lamports at cost across ride positions at once. */
  maxRideExposureLamports: number;
  /** Ride adds: most adds per coin. */
  maxRideAdds: number;
  /** Ride adds: most lamports into one coin, at most. */
  maxRideStakeLamports: number;
  // --- scalp leg ---
  /** Oldest age (slots) at which a scalp first buy may be decided. */
  snpMaxAge: number;
  /** Distinct non-creator buyers seen since creation, at most. */
  snpMaxBuyers: number;
  /** Lamports to aim for on a scalp buy (capped at 1% of real SOL). */
  snpStakeLamports: number;
  /** Scalp exit when the position is worth this much over its cost (bps). */
  snpTpBps: number;
  /** Scalp exit when the position is worth this much under its cost (bps). */
  snpSlBps: number;
  /** Scalp exit after holding this many slots. */
  snpMaxHold: number;
  // --- shared ---
  /** Exit when no trade has hit the coin for this many slots. */
  staleSlots: number;
  /** Exit when the creator sells while held. */
  exitOnDevSell: boolean;
  /** Cash reserve (lamports) never spent on buys, so exits can always pay tx fees. */
  cashReserveLamports: number;
  /** While equity is below this share (bps) of its peak, new buys are halved. */
  drawdownHalveBps: number;
}

export const DEFAULT_PARAMS: Params = {
  maxAge: 10,
  minBuyers: 6,
  minInflowLamports: 2_000_000_000,
  minRealSol: 300_000_000,
  firstBuyLamports: 100_000_000,
  minBuyLamports: 5_000_000,
  tp1Bps: 1_500,
  tp1PartBps: 5_000,
  slBps: 800,
  trailArmBps: 1_500,
  trailBps: 1_500,
  maxHold: 2_000,
  holdIfUpBps: 2_500,
  maxRideOpen: 0,
  maxRideExposureLamports: 3_000_000_000,
  maxRideAdds: 40,
  maxRideStakeLamports: 3_000_000_000,
  snpMaxAge: 5,
  snpMaxBuyers: 2,
  snpStakeLamports: 100_000_000,
  snpTpBps: 1_000,
  snpSlBps: 1_200,
  snpMaxHold: 10,
  staleSlots: 1_000_000,
  exitOnDevSell: true,
  cashReserveLamports: 50_000_000,
  drawdownHalveBps: 7_000,
};

interface Tick {
  slot: number;
  isBuy: boolean;
  sol: bigint;
  user: Pubkey;
}

type Leg = 'ride' | 'scalp';

interface Coin {
  mint: Pubkey;
  createSlot: number;
  creator: Pubkey;
  buySol: bigint;
  buyers: Set<Pubkey>;
  devSold: boolean;
  lastTradeSlot: number;
  recent: Tick[];
  buysSent: number;
  leg: Leg | null;
  /** Decision price (vq/vt as a pair) of the last buy sent. */
  lastBuyVq: bigint;
  lastBuyVt: bigint;
  /** Never buy it again (exited, filtered out for good, or completed). */
  done: boolean;
  complete: boolean;
}

interface Held {
  openedSlot: number;
  txPaid: bigint;
  best: bigint;
  invested: bigint;
  tookTp1: boolean;
  leg: Leg;
}

export interface Strategy {
  onBatch(state: BotState, batch: Batch): OrderInput[];
}

const FEE_BPS = 125n;

/** What selling `tokens` against (vq, vt) would pay after curve fees (protocol + creator, 95 + 30 bps). */
function sellValue(tokens: bigint, vq: bigint, vt: bigint): bigint {
  if (tokens <= 0n || vt <= 0n) return 0n;
  const q = (tokens * vq) / (vt + tokens);
  return q - (q * FEE_BPS + BPS - 1n) / BPS;
}

/** Split a sell of `tokens` into pieces, each small enough that the quote it
 * draws stays under 90% of the curve's real SOL reserve: one big sell on a
 * drained curve is refused for max_order_size, pieces fill. Returns [] when
 * even the room allows no piece small enough (caller retries when the
 * reserve recovers). */
function sellOrders(mint: Pubkey, tokens: bigint, vq: bigint, vt: bigint, rq: bigint, room: number): OrderInput[] {
  if (tokens <= 0n || room <= 0) return [];
  let n = 1n;
  if (rq > 0n && vt > 0n) {
    const need = (tokens * vq * 10n) / (vt * rq * 9n) + 1n;
    if (need > n) n = need;
  }
  if (n > BigInt(room)) return [];
  if (n <= 1n) return [{ side: 'sell', mint, token_amount: tokens, max_slippage_bps: 10_000 }];
  const out: OrderInput[] = [];
  const piece = tokens / n;
  if (piece === 0n) return [{ side: 'sell', mint, token_amount: tokens, max_slippage_bps: 10_000 }];
  for (let i = 0n; i < n; i++) {
    const amt = i === n - 1n ? tokens - piece * (n - 1n) : piece;
    out.push({ side: 'sell', mint, token_amount: amt, max_slippage_bps: 10_000 });
  }
  return out;
}

export function createStrategy(params: Params = DEFAULT_PARAMS): Strategy {
  const P = params;
  const coins = new Map<Pubkey, Coin>();
  const held = new Map<Pubkey, Held>();
  /** Mints with a sell in flight. */
  const selling = new Set<Pubkey>();
  let peakEquity = 10_000_000_000n;

  function readEvents(batch: Batch): void {
    for (const e of batch.events) {
      if (e.event === 'CreateEvent') {
        coins.set(e.mint, {
          mint: e.mint,
          createSlot: e.slot,
          creator: e.creator,
          buySol: 0n,
          buyers: new Set(),
          devSold: false,
          lastTradeSlot: e.slot,
          recent: [],
          buysSent: 0,
          leg: null,
          lastBuyVq: 0n,
          lastBuyVt: 1n,
          done: false,
          complete: false,
        });
      } else if (e.event === 'TradeEvent') {
        const c = coins.get(e.mint);
        if (c === undefined) continue;
        const sol = BigInt(e.sol_amount);
        c.lastTradeSlot = e.slot;
        c.recent.push({ slot: e.slot, isBuy: e.is_buy, sol, user: e.user });
        const isDev = e.user === c.creator;
        if (e.is_buy) {
          c.buySol += sol;
          if (!isDev) c.buyers.add(e.user);
        } else if (isDev) {
          c.devSold = true;
        }
      } else {
        const c = coins.get(e.mint);
        if (c !== undefined) {
          c.complete = true;
          c.done = true;
        }
      }
    }
  }

  /** Non-creator net inflow since creation. */
  function inflowSinceCreation(c: Coin): bigint {
    let net = 0n;
    for (const t of c.recent) {
      if (t.user === c.creator) continue;
      net += t.isBuy ? t.sol : -t.sol;
    }
    return net;
  }

  function hasPendingBuy(state: BotState, mint: Pubkey): boolean {
    for (const p of state.pending.values()) if (p.order.mint === mint && p.order.side === 'buy') return true;
    return false;
  }

  function hasPendingSell(state: BotState, mint: Pubkey): boolean {
    for (const p of state.pending.values()) if (p.order.mint === mint && p.order.side === 'sell') return true;
    return false;
  }

  function equity(state: BotState, batch: Batch): bigint {
    let e = BigInt(state.cash);
    const tx = state.txFeeLamports();
    const marks = new Map<Pubkey, { vq: bigint; vt: bigint }>();
    for (const m of batch.marks) marks.set(m.mint, { vq: BigInt(m.virtual_quote_reserves), vt: BigInt(m.virtual_token_reserves) });
    for (const [mint, pos] of state.positions) {
      let mk = marks.get(mint);
      if (mk === undefined) {
        const cv = state.curves.get(mint);
        if (cv === undefined) continue;
        mk = { vq: BigInt(cv.virtual_quote_reserves), vt: BigInt(cv.virtual_token_reserves) };
      }
      const v = sellValue(BigInt(pos.token_amount), mk.vq, mk.vt) - tx;
      if (v > 0n) e += v;
    }
    return e;
  }

  return {
    onBatch(state, batch) {
      readEvents(batch);
      const orders: OrderInput[] = [];
      const cap = state.hello.caps.max_orders_per_batch;
      const tx = state.txFeeLamports();
      const marks = new Map<Pubkey, { vq: bigint; vt: bigint }>();
      for (const m of batch.marks) marks.set(m.mint, { vq: BigInt(m.virtual_quote_reserves), vt: BigInt(m.virtual_token_reserves) });

      // Track fills: record buys, drop positions that are gone.
      for (const f of batch.fills) {
        if (f.client_id.startsWith('_')) {
          held.delete(f.mint);
          selling.delete(f.mint);
          continue;
        }
        if (f.side === 'buy' && f.status === 'filled' && !held.has(f.mint)) {
          const leg = coins.get(f.mint)?.leg ?? 'ride';
          held.set(f.mint, { openedSlot: f.slot, txPaid: BigInt(f.tx_fee_lamports), best: 0n, invested: BigInt(f.quote_lamports), tookTp1: false, leg });
        }
        if (f.status !== 'rejected') {
          const h = held.get(f.mint);
          if (h !== undefined) h.txPaid += BigInt(f.tx_fee_lamports);
        }
      }
      for (const mint of [...selling]) if (!hasPendingSell(state, mint)) selling.delete(mint);
      for (const mint of [...held.keys()]) {
        if (!state.positions.has(mint) && !selling.has(mint) && !hasPendingBuy(state, mint)) held.delete(mint);
      }

      // Drawdown sizing: halve new buys while equity is far below its peak, never halt.
      const eq = equity(state, batch);
      if (eq > peakEquity) peakEquity = eq;
      const sizeScale = eq * BPS < peakEquity * BigInt(P.drawdownHalveBps) ? 2n : 1n;

      // Exits first, by leg.
      for (const [mint, pos] of state.positions) {
        if (orders.length >= cap) break;
        if (selling.has(mint)) continue;
        const c = coins.get(mint);
        let h = held.get(mint);
        if (h === undefined) {
          const leg = c?.leg ?? 'ride';
          h = { openedSlot: state.slot, txPaid: tx, best: 0n, invested: BigInt(pos.cost_lamports), tookTp1: false, leg };
          held.set(mint, h);
        }
        let mk = marks.get(mint);
        if (mk === undefined) {
          const cv = state.curves.get(mint);
          if (cv === undefined) continue;
          mk = { vq: BigInt(cv.virtual_quote_reserves), vt: BigInt(cv.virtual_token_reserves) };
        }
        const value = sellValue(BigInt(pos.token_amount), mk.vq, mk.vt) - tx;
        const basis = BigInt(pos.cost_lamports) + h.txPaid;
        if (value > h.best) h.best = value;
        let exit = false;
        if (h.leg === 'scalp') {
          // Scalp: bank the pop in full, cut fast, never hold past 10 slots.
          if (basis > 0n) {
            if (value * BPS >= basis * (BPS + BigInt(P.snpTpBps))) exit = true;
            if (value * BPS <= basis * (BPS - BigInt(P.snpSlBps))) exit = true;
          }
          if (state.slot - h.openedSlot >= P.snpMaxHold) exit = true;
        } else {
          // Ride: bank half at the first take-profit, trail the rest.
          if (basis > 0n) {
            if (!h.tookTp1 && value * BPS >= basis * (BPS + BigInt(P.tp1Bps))) {
              const part = (BigInt(pos.token_amount) * BigInt(P.tp1PartBps)) / BPS;
              if (part > 0n && part < BigInt(pos.token_amount)) {
                const curve = state.curves.get(mint);
                const rq = curve === undefined ? 0n : BigInt(curve.real_quote_reserves);
                const sells = sellOrders(mint, part, mk.vq, mk.vt, rq, cap - orders.length);
                if (sells.length > 0) {
                  orders.push(...sells);
                  selling.add(mint);
                  h.tookTp1 = true;
                  h.best = 0n;
                }
                continue;
              }
            }
            if (value * BPS <= basis * (BPS - BigInt(P.slBps))) exit = true;
            if (!exit && h.best * BPS >= basis * (BPS + BigInt(P.trailArmBps)) && value * BPS <= h.best * (BPS - BigInt(P.trailBps))) exit = true;
          }
          if (state.slot - h.openedSlot >= P.maxHold && value * BPS < basis * (BPS + BigInt(P.holdIfUpBps))) exit = true;
        }
        if (c !== undefined) {
          if (P.exitOnDevSell && c.devSold) exit = true;
          if (state.slot - c.lastTradeSlot >= P.staleSlots) exit = true;
        }
        if (!exit) continue;
        // A position worth less than a few tx fees is abandoned, not sold.
        if (value < tx * 3n) {
          held.delete(mint);
          if (c !== undefined) c.done = true;
          continue;
        }
        const curve = state.curves.get(mint);
        const rq = curve === undefined ? 0n : BigInt(curve.real_quote_reserves);
        const sells = sellOrders(mint, BigInt(pos.token_amount), mk.vq, mk.vt, rq, cap - orders.length);
        if (sells.length === 0) continue;
        orders.push(...sells);
        selling.add(mint);
        if (c !== undefined) c.done = true;
      }

      // Entries: scalp leg first (it buys before the crowd), then ride leg.
      let free = state.freeCashLamports();
      let open = state.committedPositionCount();
      let rideOpen = 0;
      let rideExposure = 0n;
      for (const [mint, h] of held) {
        if (h.leg === 'ride') {
          rideOpen += 1;
          rideExposure += h.invested;
        }
      }

      for (const c of coins.values()) {
        if (orders.length >= cap) break;
        if (c.done || c.complete) continue;
        const age = state.slot - c.createSlot;
        const curve = state.curves.get(c.mint);
        if (curve === undefined || curve.complete) continue;
        if (c.devSold) {
          if (c.buysSent === 0) c.done = true;
          continue;
        }
        const vq = BigInt(curve.virtual_quote_reserves);
        const vt = BigInt(curve.virtual_token_reserves);
        // --- convex adds on a running ride position: a little more every
        // batch while the price is still above the last buy and the position
        // is in profit, so size compounds with the reserve on the coins that
        // keep running, and stops the moment the coin turns. ---
        if (c.buysSent > 0 && c.leg === 'ride') {
          if (c.buysSent <= P.maxRideAdds && state.positions.has(c.mint) && !selling.has(c.mint) && !hasPendingBuy(state, c.mint)) {
            const h = held.get(c.mint);
            if (h !== undefined && vq * c.lastBuyVt >= c.lastBuyVq * vt) {
              const value = sellValue(BigInt(state.positions.get(c.mint)!.token_amount), vq, vt) - tx;
              const basis = BigInt(state.positions.get(c.mint)!.cost_lamports) + h.txPaid;
              if (value > basis && h.invested < BigInt(P.maxRideStakeLamports)) {
                const maxBuy = state.maxBuyLamports(c.mint);
                let amount = maxBuy;
                if (amount > BigInt(P.maxRideStakeLamports) - h.invested) amount = BigInt(P.maxRideStakeLamports) - h.invested;
                if (amount >= BigInt(P.minBuyLamports) && free >= amount + tx * 2n + BigInt(P.cashReserveLamports) && rideExposure + amount <= BigInt(P.maxRideExposureLamports)) {
                  orders.push({ side: 'buy', mint: c.mint, quote_lamports: amount, max_slippage_bps: 10_000 });
                  free -= amount + tx;
                  rideExposure += amount;
                  c.buysSent += 1;
                  c.lastBuyVq = vq;
                  c.lastBuyVt = vt;
                  h.invested += amount;
                }
              }
            }
          }
          continue;
        }
        if (c.buysSent > 0) continue;
        // --- scalp leg: fresh launch, almost no buyers yet ---
        if (age <= P.snpMaxAge && c.buyers.size <= P.snpMaxBuyers) {
          if (open >= state.hello.caps.max_open_positions) continue;
          if (BigInt(curve.real_quote_reserves) < BigInt(P.minRealSol)) continue;
          const maxBuy = state.maxBuyLamports(c.mint);
          let amount = BigInt(P.snpStakeLamports) / sizeScale;
          if (amount > maxBuy) amount = maxBuy;
          if (amount < BigInt(P.minBuyLamports)) continue;
          if (free < amount + tx * 2n + BigInt(P.cashReserveLamports)) continue;
          orders.push({ side: 'buy', mint: c.mint, quote_lamports: amount, max_slippage_bps: 10_000 });
          free -= amount + tx;
          c.buysSent += 1;
          c.leg = 'scalp';
          c.lastBuyVq = vq;
          c.lastBuyVt = vt;
          open += 1;
          continue;
        }
        // --- ride leg: the early crowd has arrived ---
        if (age > P.maxAge) {
          c.done = true;
          continue;
        }
        if (open >= state.hello.caps.max_open_positions) continue;
        if (rideOpen >= P.maxRideOpen) continue;
        if (BigInt(curve.real_quote_reserves) < BigInt(P.minRealSol)) continue;
        if (c.buyers.size < P.minBuyers) continue;
        if (inflowSinceCreation(c) < BigInt(P.minInflowLamports)) continue;
        const maxBuy = state.maxBuyLamports(c.mint);
        let amount = BigInt(P.firstBuyLamports) / sizeScale;
        if (amount > maxBuy) amount = maxBuy;
        if (amount < BigInt(P.minBuyLamports)) continue;
        if (free < amount + tx * 2n + BigInt(P.cashReserveLamports)) continue;
        if (rideExposure + amount > BigInt(P.maxRideExposureLamports)) continue;
        orders.push({ side: 'buy', mint: c.mint, quote_lamports: amount, max_slippage_bps: 10_000 });
        free -= amount + tx;
        c.buysSent += 1;
        c.leg = 'ride';
        c.lastBuyVq = vq;
        c.lastBuyVt = vt;
        open += 1;
        rideOpen += 1;
        rideExposure += amount;
      }
      return orders;
    },
  };
}
