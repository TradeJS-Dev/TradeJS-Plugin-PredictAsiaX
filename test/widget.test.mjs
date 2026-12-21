import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequire } from 'node:module';
import {
  collectTradeWidget,
  mountTradeWidget,
  tradeWidgetResources,
  builderFeeSettings,
} from '@tradejs/plugin-predictasiax/widget';
import * as provider from '@tradejs/plugin-predictasiax';

test('only mounts the official frame from fresh data and removes it at the cutoff', async (t) => {
  const { io, time } = fixture(t);
  const info = await collectTradeWidget(io, options);
  const children = [];
  const container = {
    ownerDocument: {
      createElement: (tag) => ({
        tag,
        append(...nodes) {
          this.nodes = nodes;
        },
        remove() {
          const index = children.indexOf(this);
          if (index !== -1) children.splice(index, 1);
        },
      }),
    },
    replaceChildren(panel) {
      children.splice(0, children.length, panel);
    },
  };
  for (const change of [
    { clientId: 'sk_live_example' },
    { marketId: 'test&app=other' },
    { expiresAt: now },
    { checkedAt: now + 1 },
    { expiresAt: now + 16 * minute },
  ])
    assert.throws(() => mountTradeWidget(container, { ...info, ...change }));
  assert.equal(children.length, 0);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const close = mountTradeWidget(container, JSON.parse(JSON.stringify(info)));
  const [summary, frame] = children[0].nodes;
  assert.ok(summary.textContent.includes(info.appName));
  assert.equal(frame.tag, 'iframe');
  assert.equal(frame.referrerPolicy, 'no-referrer');
  assert.equal(
    frame.src,
    'https://widget.predictasiax.com/trade?market=test-market&app=' + clientId,
  );
  t.mock.timers.tick(end - now - 1);
  assert.equal(children.length, 1);
  t.mock.timers.tick(1);
  assert.equal(children.length, 0);
  close();
  const cancel = mountTradeWidget(container, info);
  cancel();
  assert.equal(children.length, 0);
  time(now + minute);
  assert.throws(() => mountTradeWidget(container, info), /expired/);
});

const minute = 60000,
  now = Date.UTC(2026, 11, 21, 10),
  end = now + 5 * minute;
const clientId = 'client_0123456789ab',
  builderId = 'bld_123456789abc';
const link = {
  eventId: 'test:review',
  marketId: 'test-market',
  side: 'No',
  question: 'Will the event occur?',
  rulesHash: 'a'.repeat(64),
  version: 1,
  validFrom: now - minute,
  confirmedAt: now - 50,
  eventAt: end,
  closesAt: end + minute,
};
const options = { clientId, builderId, link };

function fixture(t) {
  let at = now;
  t.mock.method(Date, 'now', () => at);
  const app = {
    client_id: clientId,
    builder_id: builderId,
    name: 'Test & Co.',
    status: 'approved',
    trading_enabled: true,
    allowed_scopes: ['orders:create'],
  };
  const fee = {
    builder_id: builderId,
    current: { maker_bps: 0, taker_bps: 0 },
    pending: null,
  };
  const market = {
    id: link.marketId,
    question: link.question,
    status: 'open',
    closes_at_ms: link.closesAt,
    opens_at_ms: null,
    prices: { yes: 0.6, no: 0.4 },
  };
  const payload = { app, fee, market: { market } },
    calls = [];
  const io = {
    supportsPathId: true,
    async *read(request) {
      calls.push(request);
      const bytes = new TextEncoder().encode(
        JSON.stringify({ data: payload[request.resource] }),
      );
      yield bytes.slice(0, 7);
      yield bytes.slice(7);
    },
  };
  return {
    app,
    fee,
    market,
    io,
    calls,
    time: (value) => {
      at = value;
    },
  };
}

test('widget is opt-in and does not change the provider or expose a trading client', () => {
  const cjs = createRequire(import.meta.url)(
    '@tradejs/plugin-predictasiax/widget',
  );
  assert.equal(typeof cjs.mountTradeWidget, 'function');
  assert.equal('mountTradeWidget' in provider, false);
  assert.equal(provider.dataProviderEntries[0].datasets.length, 3);
  assert.ok(
    provider.dataProviderEntries[0].datasets.every((d) => d.observeOnly),
  );
  assert.equal(provider.createObserveInputs(link)[0].mode, 'observe');
  assert.deepEqual(Object.keys(tradeWidgetResources).sort(), [
    'app',
    'fee',
    'market',
  ]);
});

test('reads only the three public resources for a reviewed market', async (t) => {
  const { io, calls } = fixture(t);
  const info = await collectTradeWidget(io, options);
  assert.deepEqual(
    calls.map((q) => [q.resource, q.pathId, q.query]),
    [
      ['app', clientId, {}],
      ['fee', builderId, {}],
      ['market', link.marketId, {}],
    ],
  );
  assert.equal(info.expiresAt, end);
  assert.equal(info.checkedAt, now);
  assert.deepEqual(info.builderFee, { makerBps: 0, takerBps: 0 });
  assert.equal(info.appName, 'Test & Co.');
  assert.equal(info.marketId, link.marketId);
  assert.equal(info.clientId, clientId);
  assert.equal(JSON.stringify(info).includes(link.rulesHash), false);
});

test('requires public identifiers and an active prospective link before any I/O', async (t) => {
  const { io, calls, time } = fixture(t);
  for (const change of [
    { clientId: 'sk_live_example' },
    { clientId: 'client_x?redirect=evil' },
    { builderId: 'user_abc' },
    { apiKey: 'forbidden' },
    { maxBuilderFee: { makerBps: -1, takerBps: 0 } },
    { link: { ...link, historical: true } },
    { link: { ...link, confirmedAt: now + 1 } },
  ]) {
    await assert.rejects(collectTradeWidget(io, { ...options, ...change }));
  }
  time(end);
  await assert.rejects(collectTradeWidget(io, options));
  assert.equal(calls.length, 0);
});

test('refuses incorrect app, fee and market responses or late arrivals', async (t) => {
  const f = fixture(t);
  for (const [section, changes] of [
    [
      'app',
      [
        { client_id: 'client_other' },
        { builder_id: 'bld_other' },
        { status: 'pending' },
        { trading_enabled: false },
        { allowed_scopes: ['markets:read'] },
      ],
    ],
    [
      'fee',
      [
        { builder_id: 'bld_other' },
        { current: { taker_bps: 1, maker_bps: 0 } },
        { current: { maker_bps: 0 } },
        { pending: { effective_at_ms: now } },
      ],
    ],
    [
      'market',
      [
        { id: 'wrong' },
        { question: 'different' },
        { status: 'settled' },
        { closes_at_ms: end },
        { opens_at_ms: now + 1 },
        { prices: { yes: 1, no: 0, maybe: 0 } },
        { prices: { yes: 1.2, no: 0 } },
      ],
    ],
  ]) {
    for (const change of changes) {
      const original = { ...f[section] };
      Object.assign(f[section], change);
      await assert.rejects(
        collectTradeWidget(f.io, options),
        undefined,
        JSON.stringify(change),
      );
      Object.assign(f[section], original);
    }
  }
  const delayed = {
    supportsPathId: true,
    async *read(q) {
      yield* f.io.read(q);
      if (q.resource === 'market') f.time(end);
    },
  };
  await assert.rejects(collectTradeWidget(delayed, options));
});

test('fee policy is explicit and a pending change ends the session before the rate changes', async (t) => {
  const { io, fee } = fixture(t);
  const maxBuilderFee = { makerBps: 3, takerBps: 10 };
  assert.deepEqual(builderFeeSettings(maxBuilderFee), {
    maker_bps: 3,
    taker_bps: 10,
  });
  for (const change of [
    { makerBps: 51 },
    { takerBps: 101 },
    { takerBps: 1.4 },
    { makerBps: '1' },
    { extra: true },
  ])
    assert.throws(() => builderFeeSettings({ ...maxBuilderFee, ...change }));
  fee.current = builderFeeSettings(maxBuilderFee);
  await assert.rejects(collectTradeWidget(io, options));
  fee.pending = { effective_at_ms: now + minute, maker_bps: 4, taker_bps: 20 };
  const info = await collectTradeWidget(io, { ...options, maxBuilderFee });
  assert.equal(info.expiresAt, now + minute);
  assert.deepEqual(info.builderFee, maxBuilderFee);
  fee.current.maker_bps++;
  await assert.rejects(collectTradeWidget(io, { ...options, maxBuilderFee }));
});
