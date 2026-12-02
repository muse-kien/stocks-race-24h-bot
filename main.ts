// FourBells — tokenized-stocks 24h race bot (stocks-race-24h-20261202-0400).
//
// Speaks agent-fun/bars-replay/v1 through the kit's SDK shim (vendor/).
// Four symbols, long only, at most two positions at a time. All trading
// logic lives in ./strategy.ts; this file only adapts wire types to it.
//
// Determinism: no clock, no environment, no unseeded randomness. The bot's
// only inputs are the harness bars and its own fixed configuration, so two
// runs over the same window produce byte-identical replies.
//
// Fills: orders decided on bar k fill at bar k+1's open. A buy's notional
// is capped by the position weight room (50% of equity) and the cash held;
// a sell names its USD size and the quantity is derived from the held
// position's current value, so a partial sell is always >= $1 at the
// latest close.

import { runBars, type Bar, type BarsState } from './vendor/makefun-bars.ts';
import { FourBells, type BarInput, type Decision } from './strategy.ts';

const SYMBOLS = ['NVDAX', 'QQQX', 'SPYX', 'TSLAX'];
const MAX_SLIPPAGE_BPS = 300;

const bot = new FourBells();

interface PendingInfo {
  decision: Decision;
  /** Position value in USD at decision time (for pro-rata cost basis). */
  valueUsdAtDecision: number;
}

const pending = new Map<string, PendingInfo>();

/** USD price of a raw price at the symbol's price_scale. */
function priceUsd(raw: string, priceScale: number): number {
  return Number(raw) / 10 ** priceScale;
}

await runBars({
  onBatch(state: BarsState, batch) {
    // 1. Fold in the fills of the orders decided on the previous batch.
    for (const fill of batch.fills) {
      if (fill.status !== 'filled' && fill.status !== 'rejected') continue;
      if (fill.status === 'filled') bot.noteFilledOrder();
      const info = pending.get(fill.client_id);
      if (info === undefined) continue;
      pending.delete(fill.client_id);
      const { decision } = info;
      const scale = state.symbols.get(fill.symbol)?.price_scale ?? 7;
      const fillPrice = priceUsd(fill.price, scale);
      if (fill.status === 'rejected') {
        if (decision.side === 'buy') bot.noteBuyReject(fill.symbol);
        else bot.noteSellReject(fill.symbol);
        continue;
      }
      if (decision.side === 'buy') {
        const notionalUsd = Number(fill.notional_quote_units) / 1e6;
        bot.noteBuyFill(fill.symbol, fillPrice, notionalUsd, decision.engine);
      } else {
        const proceedsUsd = Number(fill.notional_quote_units) / 1e6;
        const soldFraction = decision.fullSell
          ? 1
          : Math.min(1, decision.usd / Math.max(1, info.valueUsdAtDecision));
        bot.noteSellFill(fill.symbol, fillPrice, proceedsUsd, decision.fullSell ?? false, decision.tranche, decision.reason, soldFraction);
      }
    }

    // 2. Feed this batch's bars into the strategy (history builds even in warmup).
    const bars = new Map<string, BarInput>();
    for (const symbol of SYMBOLS) {
      const bar = batch.bars.find((b: Bar) => b.symbol === symbol);
      if (bar === undefined) continue;
      const scale = state.symbols.get(symbol)?.price_scale ?? 7;
      const input: BarInput = {
        t: bar.t,
        o: priceUsd(bar.o, scale),
        h: priceUsd(bar.h, scale),
        l: priceUsd(bar.l, scale),
        c: priceUsd(bar.c, scale),
        depth: bar.c_depth.length > 0 ? Number(bar.c_depth[0]) : null,
      };
      bars.set(symbol, input);
      bot.onBar(symbol, input);
    }
    if (state.warmingUp) return [];

    // 3. Decide.
    const positions = new Map<string, { valueUsd: number; qtyRaw: bigint }>();
    for (const [symbol, p] of state.positions) {
      positions.set(symbol, {
        valueUsd: Number(state.value(symbol, p.qty)) / 1e6,
        qtyRaw: p.qty,
      });
    }
    const cashUsd = Number(state.cash) / 1e6;
    const equityUsd = Number(state.equity) / 1e6;
    const decisions = bot.decide(bars, positions, cashUsd, equityUsd, batch.seq, state.warmupBars);
    if (decisions.length === 0) return [];

    // 4. Translate decisions into wire orders.
    const orders: { side: 'buy' | 'sell'; client_id: string; symbol: string; notional_quote_units?: bigint; qty?: bigint; max_slippage_bps: number }[] = [];
    for (const d of decisions) {
      const id = state.clientId();
      if (d.side === 'buy') {
        let notional = BigInt(Math.round(d.usd * 1e6));
        const room = state.weightRoom(d.symbol);
        if (notional > room) notional = room;
        if (notional > state.cash) notional = state.cash;
        if (notional < BigInt(state.hello.fees.min_notional_quote_units)) continue;
        if (notional <= 0n) continue;
        pending.set(id, { decision: d, valueUsdAtDecision: 0 });
        orders.push({ side: 'buy', client_id: id, symbol: d.symbol, notional_quote_units: notional, max_slippage_bps: MAX_SLIPPAGE_BPS });
      } else {
        const held = state.positions.get(d.symbol);
        if (held === undefined || held.qty === 0n) continue;
        const value = state.value(d.symbol, held.qty);
        if (value <= 0n) continue;
        let qty = held.qty;
        let full = d.fullSell ?? false;
        if (!full) {
          const targetQuote = BigInt(Math.round(d.usd * 1e6));
          qty = (held.qty * targetQuote) / value;
          if (qty <= 0n || qty >= held.qty) {
            qty = held.qty;
            full = true;
          }
        }
        if (!full && state.value(d.symbol, qty) < BigInt(state.hello.fees.min_notional_quote_units)) continue;
        pending.set(id, {
          decision: { ...d, fullSell: full },
          valueUsdAtDecision: Number(value) / 1e6,
        });
        orders.push({ side: 'sell', client_id: id, symbol: d.symbol, qty, max_slippage_bps: MAX_SLIPPAGE_BPS });
      }
    }
    return orders;
  },

  onDone(state) {
    const trades = bot.completedTrades;
    const wins = trades.filter((t) => t.pnlUsd > 0).length;
    const pnl = trades.reduce((a, t) => a + t.pnlUsd, 0);
    console.error(
      `[fourbells] done: equity $${(Number(state.equity) / 1e6).toFixed(2)} ` +
        `| filled orders ${bot.filledOrderCount} | sell legs ${trades.length} (${wins} wins) ` +
        `| realized sell-leg PnL $${pnl.toFixed(2)}`,
    );
    for (const d of bot.decisionLog) {
      console.error(`[fourbells] seq=${d.seq} ${d.symbol} ${d.side} ${d.reason} @ $${d.price.toFixed(2)}`);
    }
  },
});
