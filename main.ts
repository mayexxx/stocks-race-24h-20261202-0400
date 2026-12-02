import { runBars, type OrderInput } from './vendor/makefun-bars.ts';

const SYMBOLS = ['NVDAX', 'QQQX', 'SPYX', 'TSLAX'];
const LOOKBACK_BARS = 60;
const ENTRY_BPS = 100n;
const TAKE_PROFIT_BPS = 180n;
const STOP_LOSS_BPS = 100n;
const HOLD_BARS = 120;
const COOLDOWN_BARS = 30;
const WEIGHT_BPS = 5000n;
const BPS = 10000n;
const MAX_SLIPPAGE_BPS = 300;

const history = new Map<string, bigint[]>();
const entered = new Map<string, number>();
const exited = new Map<string, number>();

await runBars({
  onBatch(state, batch) {
    for (const fill of batch.fills) {
      if (fill.status !== 'filled') continue;
      if (fill.side === 'buy') entered.set(fill.symbol, batch.seq);
      else {
        entered.delete(fill.symbol);
        exited.set(fill.symbol, batch.seq);
      }
    }

    const orders: OrderInput[] = [];
    let cash = state.cash;
    for (const symbol of SYMBOLS) {
      const bar = batch.bars.find((item) => item.symbol === symbol);
      if (!bar) continue;
      const close = BigInt(bar.c);
      const closes = history.get(symbol) ?? [];
      // History excludes the current close, so its oldest retained value is 60 bars back.
      const previous = closes.length >= LOOKBACK_BARS ? closes[closes.length - LOOKBACK_BARS] : undefined;
      closes.push(close);
      if (closes.length > LOOKBACK_BARS) closes.shift();
      history.set(symbol, closes);

      const position = state.positions.get(symbol);
      if (position) {
        const value = state.value(symbol, position.qty, close);
        const age = batch.seq - (entered.get(symbol) ?? batch.seq);
        if (value * BPS >= position.cost * (BPS + TAKE_PROFIT_BPS) ||
            value * BPS <= position.cost * (BPS - STOP_LOSS_BPS) || age >= HOLD_BARS) {
          orders.push({ side: 'sell', symbol, qty: position.qty, max_slippage_bps: MAX_SLIPPAGE_BPS });
        }
      } else if (!state.warmingUp && previous !== undefined &&
                 batch.seq - (exited.get(symbol) ?? -COOLDOWN_BARS) >= COOLDOWN_BARS &&
                 close * BPS >= previous * (BPS + ENTRY_BPS)) {
        const target = state.equity * WEIGHT_BPS / BPS;
        const amount = target < cash ? target : cash;
        if (amount >= BigInt(state.hello.fees.min_notional_quote_units)) {
          orders.push({ side: 'buy', symbol, notional_quote_units: amount, max_slippage_bps: MAX_SLIPPAGE_BPS });
          cash -= amount;
        }
      }
    }
    return orders;
  },
});
