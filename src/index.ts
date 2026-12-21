import type { DataInput, DataProviderPlugin } from '@tradejs/types';
import { projectBook, quotes } from './book';
import {
  candles,
  candleParams,
  projectCandles,
  type CandleInterval,
} from './candles';
import { history, projectHistory } from './history';
import {
  historyParams,
  parseLink,
  quoteParams,
  type Link,
  type QuoteOptions,
} from './link';
import { day, endpoint, type DataParams } from './protocol';
export {
  hashRules,
  planCollection,
  type Link,
  type QuoteOptions,
} from './link';
export type { CandleInterval } from './candles';

const field = (unit: string, description: string) => ({
  scope: 'global' as const,
  unit,
  description,
  ai: false,
});
const base = {
  schemaVersion: 1,
  projectionVersion: 1,
  kind: 'features',
  discrete: true,
  observeOnly: true,
  subject: { kind: 'global' },
  lookbackMs: 3 * day,
  maxAgeMs: 2 * day,
} as const;
const market = { url: endpoint };
const book = {
  ...base,
  id: 'predictasiax.outcomeQuotes',
  lookbackMs: day,
  maxAgeMs: 120000,
  resources: { market, book: { url: endpoint + '/book' } },
  parseParams: quoteParams,
  collect: quotes,
  project: projectBook,
  fields: {
    outcomeMidPct: field('percent', 'Midpoint of the two-sided outcome book'),
    outcomeSpreadPp: field('pp', 'Best ask minus best bid'),
    outcomeMidChange1hPp: field('pp', 'One-hour midpoint change'),
    bestBidSize: field('shares', 'Size at the best consolidated bid'),
    bestAskSize: field('shares', 'Size at the best consolidated ask'),
  },
};
const prices = {
  ...base,
  id: 'predictasiax.outcomeHistory',
  resources: { market, history: { url: endpoint + '/price-history' } },
  parseParams: (raw: unknown) => historyParams(raw),
  collect: history,
  project: projectHistory,
  fields: { outcomePricePct: field('percent', 'Historical outcome price') },
};
const bars = {
  ...base,
  id: 'predictasiax.outcomeCandles',
  resources: { market, candles: { url: endpoint + '/candles' } },
  parseParams: candleParams,
  collect: candles,
  project: projectCandles,
  fields: {
    openPct: field('percent', 'Opening price'),
    highPct: field('percent', 'Highest price'),
    lowPct: field('percent', 'Lowest price'),
    closePct: field('percent', 'Closing price'),
    volume: field('shares', 'Volume in shares'),
    volumeUsdt: field('USDT', 'Notional traded'),
    trades: field('count', 'Trade count'),
  },
};
export const dataProviderEntries = [
  { id: 'predictasiax', apiVersion: 1, datasets: [book, prices, bars] },
] as const satisfies DataProviderPlugin['dataProviderEntries'];

function observe(
  dataset: typeof book | typeof prices | typeof bars,
  params: DataParams,
): DataInput {
  return {
    dataset: dataset.id,
    schemaVersion: dataset.schemaVersion,
    projectionVersion: dataset.projectionVersion,
    mode: 'observe',
    params,
  };
}
export function createObserveInputs(
  link: Link,
  options: QuoteOptions & {
    reconstructionDelayMs?: number;
    candleInterval?: CandleInterval;
  } = {},
): DataInput[] {
  const parsed = parseLink(link);
  const { maxAgeMs, maxSpreadPp, reconstructionDelayMs, candleInterval } =
    options;
  const inputs: DataInput[] = [];
  if (!parsed.historical)
    inputs.push(
      observe(book, quoteParams({ ...parsed, maxAgeMs, maxSpreadPp })),
    );
  if (reconstructionDelayMs !== undefined) {
    const p = historyParams({ ...parsed, reconstructionDelayMs });
    inputs.push(observe(prices, p));
    if (candleInterval !== undefined)
      inputs.push(
        observe(bars, candleParams({ ...p, interval: candleInterval })),
      );
  } else if (parsed.historical || candleInterval !== undefined)
    throw Error('Reconstruction requires an explicit delay');
  return inputs;
}
