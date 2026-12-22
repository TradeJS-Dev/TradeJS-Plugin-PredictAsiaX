import {
  day,
  integer,
  minute,
  object,
  timestamp,
  type DataReader,
} from './protocol';

export type Link = {
  eventId: string;
  marketId: string;
  side: 'Yes' | 'No';
  question: string;
  rulesHash: string;
  version: number;
  validFrom: number;
  confirmedAt: number;
  eventAt: number;
  closesAt: number | null;
  historical?: boolean;
};
export type QuoteOptions = { maxAgeMs?: number; maxSpreadPp?: number };
const common = [
  'eventId',
  'marketId',
  'side',
  'question',
  'rulesHash',
  'version',
  'validFrom',
  'confirmedAt',
  'eventAt',
  'closesAt',
  'historical',
];
export function parseLink(raw: unknown, extra: readonly string[] = []) {
  const p = object(raw);
  if (Object.keys(p).some((k) => !common.includes(k) && !extra.includes(k)))
    throw Error('Unknown parameters');
  const {
    eventId,
    marketId,
    side,
    question,
    rulesHash,
    historical = false,
  } = p;
  if (
    typeof eventId !== 'string' ||
    !/^[a-zA-Z0-9][a-zA-Z0-9.:_-]{0,127}$/.test(eventId) ||
    typeof marketId !== 'string' ||
    !/^[a-zA-Z0-9_-]{2,80}$/.test(marketId) ||
    typeof question !== 'string' ||
    !question.trim() ||
    question.length > 4096 ||
    typeof rulesHash !== 'string' ||
    !/^[a-f0-9]{64}$/.test(rulesHash) ||
    (side !== 'Yes' && side !== 'No') ||
    typeof historical !== 'boolean'
  )
    throw Error('Invalid PredictAsiaX link');
  const link = {
    eventId,
    marketId,
    side,
    question,
    rulesHash,
    version: integer(p.version, 1),
    historical,
    validFrom: timestamp(p.validFrom),
    confirmedAt: timestamp(p.confirmedAt),
    eventAt: timestamp(p.eventAt),
    closesAt: p.closesAt === null ? null : timestamp(p.closesAt),
  } satisfies Link;
  const w = windowOf(link);
  if (w.from >= w.to) throw Error('Empty link window');
  return link;
}
export function windowOf(link: Link) {
  return {
    from: Math.max(link.validFrom, link.historical ? 0 : link.confirmedAt),
    to: Math.min(link.eventAt, link.closesAt ?? Infinity),
  };
}
export function quoteParams(raw: unknown) {
  const p = object(raw);
  const link = parseLink(p, ['maxAgeMs', 'maxSpreadPp']);
  if (link.historical) throw Error('Live quotes require a prospective link');
  const { maxAgeMs = 120000, maxSpreadPp = 5 } = p;
  if (
    typeof maxSpreadPp !== 'number' ||
    !(maxSpreadPp > 0 && maxSpreadPp <= 100)
  )
    throw Error('Invalid maximum spread');
  return { ...link, maxAgeMs: integer(maxAgeMs, 1, 120000), maxSpreadPp };
}
export function historyParams(raw: unknown, extra: readonly string[] = []) {
  const p = object(raw);
  const link = parseLink(p, ['reconstructionDelayMs', ...extra]);
  return {
    ...link,
    reconstructionDelayMs: integer(p.reconstructionDelayMs, 1, day),
  };
}

export async function hashRules(question: string, rules: string) {
  if (!question.trim() || !rules.trim())
    throw Error('Review question and settlement rules first');
  const bytes = new TextEncoder().encode(JSON.stringify([question, rules]));
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(hash), (n) =>
    n.toString(16).padStart(2, '0'),
  ).join('');
}
export function identity(link: Link) {
  const {
    eventId,
    marketId,
    side,
    question,
    rulesHash,
    version,
    validFrom,
    confirmedAt,
    eventAt,
    closesAt,
    historical = false,
  } = link;
  return {
    eventId,
    marketId,
    side,
    question,
    rulesHash,
    version,
    validFrom,
    confirmedAt,
    eventAt,
    closesAt,
    historical,
  };
}
export const binding = (link: Link) =>
  hashRules('predictasiax-v1', JSON.stringify(identity(link)));
export function matching(
  reader: DataReader,
  link: Link,
  source: 'book' | 'history' = 'history',
) {
  const { from, to } = windowOf(link);
  const canDecide =
    source === 'book' &&
    !link.historical &&
    (reader.mode === 'optional' || reader.mode === 'required');
  if (
    (reader.mode !== 'observe' && !canDecide) ||
    reader.subject !== 'global' ||
    reader.asOf < from ||
    reader.asOf >= to
  )
    return [];
  const fields = Object.entries(identity(link));
  return reader.rows.filter(
    (row) =>
      row.subject === 'global' &&
      row.availableAt <= reader.asOf &&
      (row.kind === 'tick'
        ? row.eventAt >= from && row.eventAt <= reader.asOf
        : row.kind === 'period' &&
          row.start >= from &&
          row.end <= reader.asOf) &&
      fields.every(([key, value]) => row.value[key] === value),
  );
}
export function matchesMarket(m: Record<string, unknown>, link: Link) {
  if (m.id !== link.marketId) throw Error('Unexpected market id');
  if (
    typeof m.question !== 'string' ||
    !m.question.trim() ||
    (m.status !== 'open' && m.status !== 'settled')
  )
    throw Error('Invalid market metadata');
  const closesAt = m.closes_at_ms === null ? null : timestamp(m.closes_at_ms);
  return m.question === link.question && closesAt === link.closesAt;
}
export function planCollection(
  link: Link,
  now: number,
  ledger: { remaining: number; lastSlot: number | null },
  options: QuoteOptions = {},
) {
  if (link.historical) {
    parseLink(link);
    return null;
  }
  const params = quoteParams({ ...link, ...options });
  const w = windowOf(params),
    slot = Math.floor(timestamp(now) / minute);
  if (
    now < w.from ||
    now >= w.to ||
    integer(ledger.remaining, 0) < 2 ||
    (ledger.lastSlot !== null && integer(ledger.lastSlot, 0) >= slot)
  )
    return null;
  return {
    slot,
    dataset: 'predictasiax.outcomeQuotes',
    operation: 'sync' as const,
    subjects: ['global'],
    from: Math.max(w.from, slot * minute),
    to: Math.min(w.to, (slot + 1) * minute),
    params,
    maxRequests: Math.min(4, ledger.remaining),
  };
}
