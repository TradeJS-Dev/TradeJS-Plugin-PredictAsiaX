import {
  binding,
  historyParams,
  identity,
  matching,
  matchesMarket,
  windowOf,
} from './link';
import {
  data,
  day,
  hour,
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
type History = ReturnType<typeof historyParams>;
export async function backfill(q: DataRequest, io: CollectorIO, p: History) {
  const w = windowOf(p),
    now = Date.now();
  const from = Math.max(q.from, w.from),
    to = Math.min(q.to, w.to, now);
  if (q.operation !== 'backfill' || q.maxRequests < 2 || from >= to)
    throw Error('Expected non-empty backfill and request budget');
  const market = object(data(await read(io, 'market', p.marketId)).market);
  if (!matchesMarket(market, p)) throw Error('Market changed');
  const id = await binding(p);
  const delay = p.reconstructionDelayMs;
  return {
    from,
    to,
    now,
    cutoff: w.to,
    delay,
    key: id + ':' + delay,
    value: { ...identity(p), delay },
  };
}
const ranges = [
  ['1h', hour],
  ['6h', 6 * hour],
  ['1d', day],
  ['7d', 7 * day],
  ['30d', 30 * day],
  ['90d', 90 * day],
] as const;
export async function* history(q: DataRequest, io: CollectorIO) {
  const p = historyParams(q.params);
  const w = await backfill(q, io, p);
  // The service only accepts a trailing range. Do not label the full range as covered.
  const range = ranges.find(([, width]) => w.from >= w.now - width)?.[0];
  if (!range) throw Error('Price history is limited to the last 90 days');
  const result = page();
  let previous = 0;
  for (const item of list(await read(io, 'history', p.marketId, { range }))) {
    const x = object(item),
      at = timestamp(x.time),
      yes = price(x.probability);
    if (at <= previous) throw Error('Duplicate or unordered price');
    previous = at;
    const availableAt = at + w.delay;
    if (at < w.from || at >= w.to || availableAt >= w.cutoff) continue;
    const key = w.key + ':' + at;
    const meta = {
      subject: 'global',
      provenance: 'reconstructed',
      availableAt,
    } as const;
    result.rows.push({
      ...meta,
      kind: 'tick',
      eventAt: at,
      key,
      sequence: key,
      publishedAt: null,
      value: { ...w.value, price: p.side === 'Yes' ? yes : round(1 - yes) },
    });
    result.coverage.push({ ...meta, from: at, to: at + 1 });
  }
  if (!result.rows.length) throw Error('No eligible price history');
  yield { ...result, cursor: null, complete: true };
}
export function latest(reader: DataReader, p: History, interval?: string) {
  return matching(reader, p)
    .filter(
      (row) =>
        row.provenance === 'reconstructed' &&
        row.value.delay === p.reconstructionDelayMs &&
        (interval === undefined
          ? row.kind === 'tick' &&
            row.eventAt + p.reconstructionDelayMs === row.availableAt
          : row.kind === 'period' &&
            row.value.interval === interval &&
            row.end + p.reconstructionDelayMs === row.availableAt),
    )
    .sort((a, b) => b.availableAt - a.availableAt)[0];
}
export function projectHistory(
  reader: DataReader,
  raw: DataParams,
): DataProjection {
  const row = latest(reader, historyParams(raw));
  if (!row || row.kind !== 'tick' || reader.asOf - row.availableAt >= minute)
    return { status: 'unavailable', values: {} };
  return {
    values: { outcomePricePct: round(100 * price(row.value.price)) },
    diagnostics: { sourceAt: row.eventAt },
  };
}
