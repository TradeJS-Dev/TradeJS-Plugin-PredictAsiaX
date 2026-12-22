import {
  binding,
  identity,
  matching,
  matchesMarket,
  quoteParams,
  windowOf,
  type Link,
} from './link';
import {
  data,
  day,
  decimal,
  hour,
  list,
  object,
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

type Level = { price: number; size: number };
// A venue clock can lead the collector slightly. Neither clock may lead a decision.
const maxClockLeadMs = 1000;
function best(direct: unknown, opposite: unknown, bid: boolean) {
  let level: Level | undefined;
  for (const [orders, invert] of [
    [list(direct), false],
    [list(opposite), true],
  ] as const) {
    for (const item of orders) {
      const x = object(item);
      const value = price(x.price);
      const p = invert ? round(1 - value) : value;
      const size = decimal(x.size);
      if (!size) throw Error('Empty order');
      if (!level || (bid ? p > level.price : p < level.price))
        level = { price: p, size };
      else if (p === level.price) level.size = round(level.size + size);
    }
  }
  return level;
}

function book(raw: unknown, link: Link): DataParams {
  const b = data(raw);
  if (b.market_id !== link.marketId) throw Error('Unexpected book');
  const sourceAt = timestamp(b.as_of_ms);
  const yes = object(b.yes),
    no = object(b.no);
  const [side, other] = link.side === 'Yes' ? [yes, no] : [no, yes];
  // A complementary offer is a bid on this side at 1 - price, and conversely.
  const bid = best(side.bids, other.asks, true);
  const ask = best(side.asks, other.bids, false);
  return {
    sourceAt,
    bid: bid?.price ?? null,
    bidSize: bid?.size ?? null,
    ask: ask?.price ?? null,
    askSize: ask?.size ?? null,
  };
}
export async function* quotes(q: DataRequest, io: CollectorIO) {
  const p = quoteParams(q.params);
  const w = windowOf(p),
    now = Date.now(),
    to = Math.min(q.to, w.to);
  if (
    q.operation !== 'sync' ||
    q.maxRequests < 2 ||
    q.maxRequests > 4 ||
    now < Math.max(q.from, w.from) ||
    now >= to
  )
    throw Error('Invalid live window or budget');
  const market = object(
    data(await read(io, 'market', p.marketId, {}, to)).market,
  );
  const state = !matchesMarket(market, p)
    ? 'changed'
    : market.status === 'open'
      ? 'active'
      : 'closed';
  const quote =
    state === 'active'
      ? book(await read(io, 'book', p.marketId, {}, to), p)
      : {};
  const receivedAt = Date.now();
  if (receivedAt >= to) throw Error('Response after cutoff');
  const key = (await binding(p)) + ':' + receivedAt;
  const meta = { subject: 'global', provenance: 'observed' } as const;
  yield {
    rows: [
      {
        ...meta,
        kind: 'tick' as const,
        eventAt: receivedAt,
        sequence: key,
        key,
        publishedAt: null,
        value: { ...identity(p), ...quote, state, receivedAt },
      },
    ],
    coverage: [{ ...meta, from: receivedAt, to: receivedAt + 1 }],
    cursor: null,
    complete: true,
  };
}

export function projectBook(
  reader: DataReader,
  params: DataParams,
): DataProjection {
  const p = quoteParams(params);
  const unavailable = (reason: string): DataProjection => ({
    status: 'unavailable',
    values: {},
    missing: { outcomeMidPct: reason },
  });
  const window = windowOf(p);
  if (reader.asOf < window.from) return unavailable('not_confirmed');
  if (reader.asOf >= window.to) return unavailable('event_ended');
  const rows = matching(reader, p, 'book')
    .filter(
      (row) =>
        row.kind === 'tick' &&
        row.provenance === 'observed' &&
        row.observedAt <= row.availableAt,
    )
    .sort(
      (a, b) => b.availableAt - a.availableAt || b.observedAt - a.observedAt,
    );
  const stopped = rows.find((row) => row.value.state !== 'active');
  if (stopped)
    return unavailable(
      stopped.value.state === 'closed' ? 'market_closed' : 'market_changed',
    );
  function sample(t: number) {
    const row = rows.find((x) => x.availableAt <= t);
    if (!row || row.kind !== 'tick') return 'no_observation';
    const { bid, ask, bidSize, askSize, sourceAt, receivedAt } = row.value;
    if (
      typeof sourceAt !== 'number' ||
      typeof receivedAt !== 'number' ||
      row.eventAt !== receivedAt ||
      sourceAt - receivedAt > maxClockLeadMs ||
      sourceAt > t ||
      receivedAt > t ||
      sourceAt < window.from
    )
      return 'invalid_timestamp';
    if (t - Math.min(sourceAt, receivedAt) > p.maxAgeMs) return 'stale';
    if (
      typeof bid !== 'number' ||
      typeof ask !== 'number' ||
      typeof bidSize !== 'number' ||
      typeof askSize !== 'number' ||
      bidSize <= 0 ||
      askSize <= 0 ||
      bid < 0 ||
      ask > 1
    )
      return 'incomplete_book';
    if (bid > ask) return 'crossed_book';
    const spread = round(100 * (ask - bid));
    if (spread > p.maxSpreadPp) return 'wide_spread';
    return {
      mid: round(50 * (bid + ask)),
      spread,
      bidSize,
      askSize,
      sourceAt,
      receivedAt,
    };
  }
  const current = sample(reader.asOf);
  if (current === 'stale') return { status: 'stale', values: {} };
  if (typeof current === 'string') return unavailable(current);
  const change = (offset: number) => {
    const prior = sample(reader.asOf - offset);
    return typeof prior === 'string' ? null : round(current.mid - prior.mid);
  };
  const hourly = change(hour);
  const daily = change(day);
  return {
    values: {
      outcomeMidPct: current.mid,
      outcomeSpreadPp: current.spread,
      outcomeMidChange1hPp: hourly,
      outcomeMidChange24hPp: daily,
      bestBidSize: current.bidSize,
      bestAskSize: current.askSize,
    },
    diagnostics: { sourceAt: current.sourceAt, receivedAt: current.receivedAt },
    missing: {
      ...(hourly === null ? { outcomeMidChange1hPp: 'no_hour_anchor' } : {}),
      ...(daily === null ? { outcomeMidChange24hPp: 'no_day_anchor' } : {}),
    },
  };
}
