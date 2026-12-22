import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createObserveInputs,
  createQuoteInput,
  quoteRequirement,
  quoteValue,
  indicatorEntries,
  dataProviderEntries,
  hashRules,
  planCollection,
} from '../dist/index.js';

const minute = 60000,
  hour = 60 * minute,
  now = Date.UTC(2026, 11, 10, 12, 30, 20);
const link = {
  eventId: 'economy:decision-12',
  marketId: 'rate_2026-12',
  side: 'Yes',
  question: 'No change in December?',
  rulesHash: await hashRules(
    'No change in December?',
    'Review the December decision only.',
  ),
  version: 1,
  validFrom: now - 48 * hour,
  confirmedAt: now - 36 * hour,
  eventAt: now + hour,
  closesAt: now + 2 * hour,
};
const options = { reconstructionDelayMs: minute, candleInterval: '1m' };
const [quote, history, candles] = createObserveInputs(link, options);
const [plugin] = dataProviderEntries;
const source = (input) => plugin.datasets.find((d) => d.id === input.dataset);
const empty = () => ({ bids: [], asks: [] });
const level = (price, size = '10') => ({
  price: String(price),
  size: String(size),
});
function book(at = now) {
  return {
    data: {
      market_id: link.marketId,
      as_of_ms: at,
      yes: { bids: [level(0.57), level(0.59, 1)], asks: [level(0.65)] },
      no: { bids: [level(0.39, 4)], asks: [level(0.41, 2)] },
    },
  };
}
function market(changes = {}) {
  return {
    data: {
      market: {
        id: link.marketId,
        question: link.question,
        status: 'open',
        closes_at_ms: link.closesAt,
        ...changes,
      },
    },
  };
}
async function collect(input, responses = {}, args = {}, calls = []) {
  const q = {
    subjects: ['global'],
    from: now - 2 * hour,
    to: now + minute,
    params: input.params,
    operation: input.dataset === quote.dataset ? 'sync' : 'backfill',
    maxRequests: 4,
    signal: new AbortController().signal,
    ...args,
  };
  const io = {
    supportsPathId: true,
    async *read(request) {
      calls.push(request);
      assert.equal(request.pathId, link.marketId);
      const response = { market: market(), book: book(), ...responses }[
        request.resource
      ];
      const bytes = new TextEncoder().encode(
        JSON.stringify(
          typeof response === 'function' ? response(request) : response,
        ),
      );
      yield bytes.slice(0, 7);
      yield bytes.slice(7);
    },
  };
  const pages = await Array.fromAsync(source(input).collect(q, io));
  assert.equal(pages.at(-1).complete, true);
  assert.equal(pages.at(-1).cursor, null);
  for (const partial of pages.slice(0, -1)) {
    assert.equal(partial.complete, false);
    assert.ok(partial.cursor);
  }
  return pages
    .flatMap((page) => page.rows)
    .map((row) => ({
      ...row,
      availableAt: row.availableAt ?? Date.now(),
      observedAt: Date.now(),
    }));
}
function project(input, rows, asOf = now, mode = 'observe') {
  return source(input).project(
    { rows, asOf, mode, subject: 'global' },
    input.params,
  );
}

test('refuses old transports before a request and stops on malformed metadata', async (t) => {
  t.mock.method(Date, 'now', () => now);
  const q = {
    params: quote.params,
    operation: 'sync',
    maxRequests: 2,
    from: now,
    to: now + minute,
  };
  const legacy = {
    read() {
      assert.fail('Must not dispatch a placeholder');
    },
  };
  await assert.rejects(
    Array.fromAsync(source(quote).collect(q, legacy)),
    /path identifiers/,
  );
  const calls = [];
  await assert.rejects(
    collect(quote, { market: market({ status: null }) }, {}, calls),
    /metadata/,
  );
  assert.deepEqual(
    calls.map((x) => x.resource),
    ['market'],
  );
});

test('observes by default, scopes each input and refuses invalid links and budgets', () => {
  assert.deepEqual(
    plugin.datasets.map((d) => d.id),
    [
      'predictasiax.outcomeQuotes',
      'predictasiax.outcomeHistory',
      'predictasiax.outcomeCandles',
    ],
  );
  for (const input of [quote, history, candles]) {
    const ds = source(input);
    assert.equal(ds.observeOnly, input !== quote);
    assert.equal(input.projectionVersion, input === quote ? 3 : 1);
    assert.equal(input.mode, 'observe');
    assert.deepEqual(ds.parseParams(input.params), input.params);
    assert.ok(Object.values(ds.fields).every((f) => !f.ai));
    assert.throws(() => ds.parseParams({ ...input.params, apiKey: 'invalid' }));
  }
  for (const change of [
    { side: 'maybe' },
    { marketId: '../wrong' },
    { eventAt: link.confirmedAt },
    { rulesHash: '' },
    { version: 0 },
  ])
    assert.throws(() => createObserveInputs({ ...link, ...change }));
  assert.throws(() => createObserveInputs(link, { maxAgeMs: 120001 }));
  assert.throws(() =>
    createObserveInputs(link, { ...options, candleInterval: '3m' }),
  );
  assert.throws(() => createObserveInputs(link, { candleInterval: '1d' }));
  assert.throws(() => createObserveInputs({ ...link, historical: true }));
  const retro = createObserveInputs({ ...link, historical: true }, options);
  assert.deepEqual(
    retro.map((x) => x.dataset),
    [history.dataset, candles.dataset],
  );
  assert.throws(() =>
    source(quote).parseParams({ ...quote.params, historical: true }),
  );
  const ledger = { remaining: 3, lastSlot: null };
  const job = planCollection(link, now, ledger);
  assert.equal(job.maxRequests, 3);
  assert.equal(job.to - job.from, minute);
  assert.equal(
    planCollection(link, now + 1, { ...ledger, lastSlot: job.slot }),
    null,
  );
  assert.equal(
    planCollection(link, now, { remaining: 1, lastSlot: null }),
    null,
  );
  assert.equal(planCollection(link, link.eventAt, ledger), null);
  assert.equal(planCollection(link, link.confirmedAt - 1, ledger), null);
  assert.equal(planCollection({ ...link, closesAt: now }, now, ledger), null);
});

test('skips historical links when scheduling live quotes and still validates them', () => {
  const ledger = { remaining: 3, lastSlot: null };
  const retro = { ...link, historical: true, confirmedAt: link.eventAt + 1 };
  assert.equal(planCollection(retro, now, ledger), null);
  assert.equal(planCollection(retro, retro.confirmedAt, ledger), null);
  assert.throws(() => planCollection({ ...retro, marketId: '' }, now, ledger));
});

test('keeps the v1 archive key stable across property orders and default flags', async (t) => {
  t.mock.method(Date, 'now', () => now);
  const expected =
    '8b091d43deb7b0b984828d382b62c1e02fd9d8784b84655b0e016bbce8ab5e3d:' + now;
  for (const params of [
    link,
    {
      historical: false,
      ...Object.fromEntries(Object.entries(link).reverse()),
    },
  ]) {
    const [row] = await collect(quote, {}, { params });
    assert.equal(row.key, expected);
  }
});

test('exposes an opt-in chart and typed strategy fields without activating history', () => {
  const [entry] = indicatorEntries;
  assert.equal(entry.indicator.enabled, false);
  assert.equal(entry.renderer.provider.dataset, quote.dataset);
  for (const field of [
    ...entry.renderer.figures,
    ...entry.renderer.provider.metrics,
  ])
    assert.ok(source(quote).fields[field.key]);
  assert.deepEqual(createQuoteInput(link), quote);
  assert.deepEqual(createQuoteInput(link, 'required'), {
    ...quote,
    mode: 'required',
  });
  assert.throws(() =>
    createQuoteInput({ ...link, historical: true }, 'optional'),
  );
  assert.throws(() => createQuoteInput(link, 'live'));
  assert.throws(() => quoteRequirement());
  assert.throws(() => quoteRequirement('price'));
  assert.throws(() => quoteRequirement('bestBidSize', 'bestBidSize'));
  assert.deepEqual(quoteRequirement('outcomeMidPct'), {
    dataset: quote.dataset,
    projectionVersion: 3,
    schemaVersion: 1,
    fields: ['outcomeMidPct'],
  });
  const read = (status, value) =>
    quoteValue(
      { [quote.dataset]: { status, values: { outcomeMidPct: value } } },
      'outcomeMidPct',
    );
  assert.equal(read('available', 0), 0);
  assert.equal(read('partial', 47), 47);
  assert.equal(read('unavailable', 47), null);
  assert.equal(read('stale', 47), null);
  assert.equal(read('available', null), null);
  assert.equal(quoteValue(undefined, 'outcomeMidPct'), null);
});

test('uses only timely observed daily anchors from the same event', async (t) => {
  const anchor = now - 24 * hour;
  let at = anchor - 2 * minute;
  t.mock.method(Date, 'now', () => at);
  const raw = book(at);
  raw.data.yes = { bids: [level(0.54)], asks: [level(0.56)] };
  raw.data.no = empty();
  const [old] = await collect(quote, { book: raw }, { from: at });
  at = now;
  const [current] = await collect(quote);
  const delta = (row) =>
    project(quote, [row, current], now, 'required').values
      .outcomeMidChange24hPp;
  assert.ok(source(quote).lookbackMs >= 24 * hour + 2 * minute);
  assert.equal(delta(old), 5);
  assert.equal(delta({ ...old, availableAt: anchor + 1 }), null);
  assert.equal(delta({ ...old, provenance: 'reconstructed' }), null);
  assert.equal(
    delta({
      ...old,
      value: { ...old.value, sourceAt: old.value.sourceAt - 1 },
    }),
    null,
  );
  assert.equal(delta({ ...old, value: { ...old.value, version: 2 } }), null);
  assert.equal(
    project(quote, [current]).missing.outcomeMidChange24hPp,
    'no_day_anchor',
  );
});

test('combines both sides, sums equal prices and never uses a late hour anchor', async (t) => {
  let at = now - hour;
  t.mock.method(Date, 'now', () => at);
  const older = book(at);
  older.data.yes = { bids: [level(0.53)], asks: [level(0.55)] };
  older.data.no = empty();
  const [prior] = await collect(quote, { book: older });
  at = now;
  const calls = [];
  const rows = await collect(quote, {}, {}, calls);
  assert.deepEqual(
    calls.map((r) => r.resource),
    ['market', 'book'],
  );
  assert.equal(calls[1].deadlineAt, now + minute);
  assert.deepEqual(project(quote, [prior, ...rows]).values, {
    outcomeMidPct: 60,
    outcomeSpreadPp: 2,
    outcomeMidChange1hPp: 6,
    outcomeMidChange24hPp: null,
    bestBidSize: 3,
    bestAskSize: 4,
  });
  assert.equal(
    project(quote, [{ ...prior, availableAt: now - hour + 1 }, ...rows]).values
      .outcomeMidChange1hPp,
    null,
  );
  assert.equal(project(quote, rows, now - 1).status, 'unavailable');
  assert.equal(project(quote, rows, now + 120001).status, 'stale');
  assert.equal(project(quote, rows, link.eventAt).status, 'unavailable');
  for (const mode of ['optional', 'required'])
    assert.deepEqual(project(quote, rows, now, mode), project(quote, rows));
  assert.equal(
    project(quote, [{ ...rows[0], provenance: 'reconstructed' }]).status,
    'unavailable',
  );
  const [no] = createObserveInputs({ ...link, side: 'No' });
  assert.equal(project(no, rows).status, 'unavailable');
  assert.deepEqual(project(no, await collect(no)).values, {
    outcomeMidPct: 40,
    outcomeSpreadPp: 2,
    outcomeMidChange1hPp: null,
    outcomeMidChange24hPp: null,
    bestBidSize: 4,
    bestAskSize: 3,
  });
  for (const change of [
    { version: 2 },
    { eventId: 'other' },
    { rulesHash: 'a'.repeat(64) },
  ]) {
    const [other] = createObserveInputs({ ...link, ...change });
    assert.equal(project(other, rows).status, 'unavailable');
  }
});

test('allows bounded source clock skew only after both timestamps and archive availability', async (t) => {
  t.mock.method(Date, 'now', () => now);
  const [row] = await collect(quote, { book: book(now + 24) });
  const readAt = (r, time) =>
    project(quote, [r], time, 'required').values.outcomeMidPct;
  assert.equal(readAt(row, now + 23), undefined);
  assert.equal(readAt(row, now + 24), 60);
  assert.equal(readAt({ ...row, availableAt: now + 50 }, now + 49), undefined);
  assert.equal(readAt({ ...row, availableAt: now + 50 }, now + 50), 60);
  assert.equal(readAt(row, now + 120001), undefined);
  assert.equal(
    readAt(
      { ...row, value: { ...row.value, sourceAt: now + 1001 } },
      now + 2000,
    ),
    undefined,
  );
  const [current] = await collect(quote);
  const prior = {
    ...row,
    eventAt: now - hour,
    observedAt: now - hour,
    availableAt: now - hour,
    value: { ...row.value, receivedAt: now - hour, sourceAt: now - hour + 24 },
  };
  assert.equal(
    project(quote, [prior, current], now).values.outcomeMidChange1hPp,
    null,
  );
  assert.equal(
    project(quote, [prior, current], now + 24).values.outcomeMidChange1hPp,
    0,
  );
});

test('rejects invalid snapshots, expired windows and unrelated markets without reviving an old quote', async (t) => {
  let at = now;
  t.mock.method(Date, 'now', () => at);
  const rows = await collect(quote);
  at++;
  for (const [reason, patch] of [
    ['incomplete_book', { no: empty(), yes: empty() }],
    ['incomplete_book', { yes: { bids: [level(0.6)], asks: [] }, no: empty() }],
    [
      'wide_spread',
      { yes: { bids: [level(0.3)], asks: [level(0.6)] }, no: empty() },
    ],
    [
      'crossed_book',
      { yes: { bids: [level(0.7)], asks: [level(0.6)] }, no: empty() },
    ],
    ['invalid_timestamp', { as_of_ms: at + 1 }],
  ]) {
    const next = await collect(quote, {
      book: { data: { ...book(at).data, ...patch } },
    });
    const gap = project(quote, [...rows, ...next], at);
    assert.equal(gap.status, 'unavailable');
    assert.equal(gap.missing.outcomeMidPct, reason);
  }
  for (const patch of [
    { status: 'settled' },
    { closes_at_ms: link.eventAt },
    { question: 'A different question?' },
  ]) {
    const calls = [];
    const next = await collect(quote, { market: market(patch) }, {}, calls);
    assert.equal(calls.length, 1);
    assert.equal(project(quote, [...rows, ...next], at).status, 'unavailable');
  }
  await assert.rejects(
    collect(quote, { market: market({ id: 'other' }) }),
    /market id/,
  );
  await assert.rejects(
    collect(quote, { book: { data: { market_id: 'other' } } }),
    /book/,
  );
  await assert.rejects(collect(quote, {}, { maxRequests: 1 }), /budget/);
  await assert.rejects(
    collect(quote, {
      book: () => {
        at = link.eventAt;
        return book();
      },
    }),
    /cutoff/,
  );
});

test('reconstructed ticks respect explicit delay, event cutoff and sample spacing', async (t) => {
  t.mock.method(Date, 'now', () => now);
  const point = { time: now - 2 * minute, probability: 0.68 };
  const rows = await collect(history, {
    history: [
      { ...point, time: now - 3 * hour },
      point,
      { ...point, time: now },
    ],
  });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].provenance, 'reconstructed');
  assert.equal(project(history, rows, now - minute - 1).status, 'unavailable');
  assert.deepEqual(project(history, rows, now - minute).values, {
    outcomePricePct: 68,
  });
  assert.equal(project(history, rows, now).status, 'unavailable');
  const [no] = createObserveInputs(
    { ...link, side: 'No', historical: true, confirmedAt: now },
    options,
  );
  assert.equal(
    project(no, await collect(no, { history: [point] }), now - minute).values
      .outcomePricePct,
    32,
  );
  await assert.rejects(
    collect(history, { history: [point, point] }),
    /Duplicate/,
  );
  await assert.rejects(
    collect(history, { history: [{ ...point, probability: 1.2 }] }),
    /decimal/,
  );
  await assert.rejects(
    collect(history, { market: market({ question: 'changed' }) }),
    /changed/,
  );
  await assert.rejects(collect(history, { history: [] }), /eligible/);
  await assert.rejects(collect(history, {}, { operation: 'sync' }), /backfill/);
});

const bar = (start_ms, patch = {}) => ({
  start_ms,
  open: '0.3',
  high: '0.4',
  low: '0.2',
  close: '0.25',
  volume: '20',
  volume_usdt: '5.5',
  trades: 5,
  ...patch,
});
const batch = (query, items) => ({
  ok: true,
  data: {
    market_id: link.marketId,
    interval: query.interval,
    side: query.side,
    start_ms: Number(query.start_ms),
    end_ms: Number(query.end_ms) + 1,
    candles: items,
  },
});
test('uses UTC buckets, excludes open candles and leaves gaps uncovered', async (t) => {
  t.mock.method(Date, 'now', () => now);
  const end = now - 20000;
  const args = { from: end - 5 * minute + 1, to: now + hour };
  const rows = await collect(
    candles,
    {
      candles: ({ query }) => {
        assert.equal(query.start_ms, String(end - 4 * minute));
        assert.equal(query.end_ms, String(end - 1));
        assert.equal(query.limit, '4');
        return batch(query, [
          bar(end - 4 * minute),
          bar(end - minute, {
            open: '0.4',
            high: '0.4',
            low: '0.4',
            close: '0.4',
            volume: '0',
            volume_usdt: '0',
            trades: 0,
          }),
        ]);
      },
    },
    args,
  );
  assert.deepEqual(
    rows.map((row) => !!row.value.missing),
    [false, true, true, false],
  );
  assert.equal(
    project(candles, rows, end - 2 * minute - 1).status,
    'unavailable',
  );
  const result = project(candles, rows, end - 2 * minute);
  assert.deepEqual(result.values, {
    openPct: 30,
    highPct: 40,
    lowPct: 20,
    closePct: 25,
    volume: 20,
    volumeUsdt: 5.5,
    trades: 5,
  });
  assert.equal(result.periodEnd, end - 3 * minute);
  assert.equal(project(candles, rows, end - minute).status, 'unavailable');
  assert.equal(
    project(candles, rows, end + minute).diagnostics.carriedForward,
    true,
  );
  await assert.rejects(
    collect(
      candles,
      {
        candles: ({ query }) =>
          batch(query, [bar(end - minute, { high: '0.1' })]),
      },
      args,
    ),
    /Inconsistent/,
  );
  await assert.rejects(
    collect(
      candles,
      { candles: ({ query }) => batch(query, [bar(end - 1)]) },
      args,
    ),
    /Misaligned/,
  );
});

test('splits candle windows at 1000 buckets and checks budget and returned side', async (t) => {
  t.mock.method(Date, 'now', () => now);
  const args = { from: now - 20000 - 1001 * minute, to: now, maxRequests: 3 };
  const calls = [];
  const responses = {
    candles: ({ query }) => batch(query, [bar(Number(query.start_ms))]),
  };
  const rows = await collect(candles, responses, args, calls);
  assert.deepEqual(
    calls.slice(1).map((c) => c.query.limit),
    ['1000', '1'],
  );
  assert.equal(rows.length, 1001);
  assert.equal(rows.filter((row) => !row.value.missing).length, 2);
  await assert.rejects(
    collect(candles, { candles: ({ query }) => batch(query, []) }, args),
    /No eligible candles/,
  );
  await assert.rejects(
    collect(candles, responses, { ...args, maxRequests: 2 }),
    /budget/,
  );
  await assert.rejects(
    collect(
      candles,
      { candles: ({ query }) => batch({ ...query, side: 'no' }, []) },
      args,
    ),
    /Unexpected candle/,
  );
});
