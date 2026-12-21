import { backfill, latest } from './history';
import { historyParams } from './link';
import {
  data,
  day,
  decimal,
  hour,
  integer,
  list,
  minute,
  object,
  page,
  price,
  read,
  round,
  timestamp,
  type CollectorIO,
  type DataParams,
  type DataProjection,
  type DataReader,
  type DataRequest,
} from './protocol';

const widths = {
  '1m': minute,
  '5m': 5 * minute,
  '15m': 15 * minute,
  '30m': 30 * minute,
  '1h': hour,
  '4h': 4 * hour,
  '1d': day,
};
export type CandleInterval = keyof typeof widths;
function validInterval(x: unknown): x is CandleInterval {
  return typeof x === 'string' && Object.hasOwn(widths, x);
}
export function candleParams(raw: unknown) {
  const p = historyParams(raw, ['interval']);
  const interval = object(raw).interval;
  if (!validInterval(interval)) throw Error('Unsupported candle interval');
  return { ...p, interval };
}
function candle(x: Record<string, unknown>) {
  const open = price(x.open),
    high = price(x.high),
    low = price(x.low),
    close = price(x.close);
  const volume = decimal(x.volume),
    volumeUsdt = decimal(x.volumeUsdt),
    trades = integer(x.trades, 0);
  if (
    low > Math.min(open, close) ||
    high < Math.max(open, close) ||
    (trades === 0 && (volume !== 0 || volumeUsdt !== 0 || low !== high))
  )
    throw Error('Inconsistent candle');
  return { open, high, low, close, volume, volumeUsdt, trades };
}

export async function* candles(q: DataRequest, io: CollectorIO) {
  const p = candleParams(q.params);
  const w = await backfill(q, io, p),
    width = widths[p.interval];
  const first = Math.ceil(w.from / width) * width,
    last = Math.floor(w.to / width) * width;
  const size = 1000 * width,
    side = p.side.toLowerCase();
  if (first >= last || Math.ceil((last - first) / size) + 1 > q.maxRequests)
    throw Error('No closed candle or insufficient budget');
  let total = 0;
  for (let from = first; from < last; from += size) {
    const result = page();
    const to = Math.min(last, from + size);
    const batch = data(
      await read(io, 'candles', p.marketId, {
        interval: p.interval,
        side,
        start_ms: String(from),
        end_ms: String(to - 1),
        limit: String((to - from) / width),
      }),
    );
    if (
      batch.market_id !== p.marketId ||
      batch.side !== side ||
      batch.interval !== p.interval ||
      batch.start_ms !== from ||
      batch.end_ms !== to
    )
      throw Error('Unexpected candle window');
    const bars = new Map<number, ReturnType<typeof candle>>();
    let previous = from - width;
    for (const item of list(batch.candles)) {
      const x = object(item),
        start = timestamp(x.start_ms),
        end = start + width;
      if (start % width || start <= previous || start < from || end > to)
        throw Error('Misaligned or repeated candle');
      previous = start;
      bars.set(start, candle({ ...x, volumeUsdt: x.volume_usdt }));
    }
    for (let start = from; start < to; start += width) {
      const end = start + width;
      const availableAt = end + w.delay;
      if (availableAt >= w.cutoff) continue;
      const bar = bars.get(start);
      const meta = {
        subject: 'global',
        provenance: 'reconstructed',
        availableAt,
      } as const;
      result.rows.push({
        ...meta,
        kind: 'period',
        start,
        end,
        key: [w.key, p.interval, start].join(':'),
        publishedAt: null,
        value: {
          ...w.value,
          interval: p.interval,
          // A later backfill must supersede a missing bar under its original key.
          ...(bar ?? { missing: true }),
        },
      });
      if (bar) result.coverage.push({ ...meta, from: start, to: end });
    }
    // Let the host enforce its byte budget as each page arrives. It seals all
    // pages atomically, including a final empty interval with earlier trades.
    total += result.coverage.length;
    if (to === last && !total) throw Error('No eligible candles');
    yield {
      ...result,
      complete: to === last,
      cursor: to === last ? null : String(to),
    };
  }
}
export function projectCandles(
  reader: DataReader,
  raw: DataParams,
): DataProjection {
  const p = candleParams(raw),
    row = latest(reader, p, p.interval);
  if (
    !row ||
    row.kind !== 'period' ||
    row.value.missing === true ||
    reader.asOf - row.availableAt >= widths[p.interval]
  )
    return { status: 'unavailable', values: {} };
  const c = candle(row.value);
  return {
    periodEnd: row.end,
    values: {
      openPct: round(100 * c.open),
      highPct: round(100 * c.high),
      lowPct: round(100 * c.low),
      closePct: round(100 * c.close),
      volume: c.volume,
      volumeUsdt: c.volumeUsdt,
      trades: c.trades,
    },
    diagnostics: { carriedForward: c.trades === 0 },
  };
}
