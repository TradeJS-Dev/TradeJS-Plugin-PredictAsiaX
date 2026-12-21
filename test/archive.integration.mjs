import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import {
  copyFileSync,
  mkdtempSync,
  mkdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';

test('collects PredictAsiaX in PostgreSQL and replays a pinned decision offline', async (t) => {
  // The host and plugin use only public package entry points. Run as a separate process.
  const plugin = resolve(import.meta.dirname, '..');
  const framework =
    process.env.TRADEJS_FRAMEWORK_REPOSITORY_ROOT ||
    resolve(plugin, '../investing');
  const host = createRequire(join(framework, 'package.json'));
  const root = mkdtempSync(join(tmpdir(), 'tradejs-predictasiax-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  process.env.PROJECT_CWD = root;
  process.env.PG_POOL_MAX = '1';
  process.env.PGOPTIONS = '-c search_path=pg_temp';
  const { closeTimescalePool } = host('@tradejs/infra/timescale/client');
  t.after(() => closeTimescalePool());
  const {
    collectProvider,
    createDataPlan,
    resolveDataFrame,
    loadDataProviders,
    providerCoverage,
  } = host('@tradejs/node/dataProviders');
  const { readProviderArchive } = host('@tradejs/infra/dataProviders');
  const scope = join(root, 'node_modules', '@tradejs');
  mkdirSync(scope, { recursive: true });
  const tarball = process.env.PREDICTASIAX_TARBALL;
  if (tarball) {
    writeFileSync(
      join(root, 'package.json'),
      '{"name":"pax-test","private":true}',
    );
    execFileSync(
      'npm',
      [
        'install',
        '--offline',
        '--ignore-scripts',
        '--no-audit',
        '--no-fund',
        '--legacy-peer-deps',
        resolve(tarball),
      ],
      { cwd: root },
    );
  } else symlinkSync(plugin, join(scope, 'plugin-predictasiax'), 'dir');
  const packages = ['@tradejs/plugin-predictasiax'];
  const polymarket = process.env.POLYMARKET_PACKAGE_ROOT;
  if (polymarket) {
    symlinkSync(resolve(polymarket), join(scope, 'plugin-polymarket'), 'dir');
    packages.push('@tradejs/plugin-polymarket');
  }
  symlinkSync(
    join(framework, 'node_modules', '@tradejs', 'types'),
    join(scope, 'types'),
    'dir',
  );
  const contract = join(root, 'host-contract.mts');
  copyFileSync(join(import.meta.dirname, 'host-contract.mts'), contract);
  execFileSync(
    process.execPath,
    [
      createRequire(import.meta.url).resolve('typescript/bin/tsc'),
      '--strict',
      '--target',
      'ES2022',
      '--module',
      'NodeNext',
      '--noEmit',
      contract,
    ],
    { cwd: root, stdio: 'inherit' },
  );
  writeFileSync(
    join(root, 'tradejs.config.cjs'),
    'module.exports=' + JSON.stringify({ dataProviders: packages }),
  );
  const catalog = await loadDataProviders(root);
  assert.equal(catalog.size, polymarket ? 5 : 3);
  if (polymarket) assert.ok(catalog.has('polymarket.outcomeQuotes'));

  const pkg = createRequire(join(root, 'package.json'))(
    '@tradejs/plugin-predictasiax',
  );
  const minute = 60000,
    at = Date.now(),
    start = Math.floor(at / minute) * minute - 4 * minute;
  const signal = new AbortController().signal;
  const subject = 'global';
  const request = (input, overrides = {}) => ({
    projectRoot: root,
    dataset: input.dataset,
    params: input.params,
    subjects: [subject],
    operation: 'sync',
    maxRequests: 4,
    from: start,
    to: at + minute,
    signal,
    ...overrides,
  });
  const archive = (q, snapshot) =>
    readProviderArchive({
      ...q,
      snapshot,
      subject,
      scope: snapshot.scope,
      schemaVersion: 1,
    });
  const read = async (input, snapshot, at, options = {}) => {
    const plan = await createDataPlan(root, 'BTCUSDT', undefined, {
      inputs: [input],
      snapshot,
      ...options,
    });
    const frame = await resolveDataFrame(plan, at);
    assert.deepEqual(frame.providers, {});
    assert.deepEqual(frame.signalDecision.inputs, {});
    assert.deepEqual(frame.features, []);
    assert.equal(frame.blocked, undefined);
    return frame.decision;
  };
  const replay = async (input, decision, diagnostic = false) => {
    const count = http.mock.callCount();
    const again = await read(input, null, decision.asOf, {
      diagnostic,
      expected: new Map([[decision.asOf, decision]]),
    });
    assert.deepEqual(again, decision);
    assert.equal(http.mock.callCount(), count);
  };
  const link = {
    eventId: 'economy:decision',
    marketId: 'test-rate',
    side: 'Yes',
    version: 1,
    question: 'No rate change?',
    rulesHash: await pkg.hashRules('No rate change?', 'Rules'),
    validFrom: start,
    confirmedAt: start,
    eventAt: at + 3600000,
    closesAt: at + 7200000,
  };
  const inputs = pkg.createObserveInputs(link, {
    reconstructionDelayMs: minute,
    candleInterval: '1m',
  });
  const [quote, history, candles] = inputs;
  for (const input of inputs)
    for (const mode of ['optional', 'required'])
      await assert.rejects(
        createDataPlan(root, 'BTCUSDT', undefined, {
          inputs: [{ ...input, mode }],
        }),
        /only supports observe/,
      );
  let closed = false,
    missingFirst = false;
  const http = t.mock.method(globalThis, 'fetch', async (url) => {
    assert.equal(url.origin, 'https://api.predictasiax.com');
    const path = '/v1/markets/' + link.marketId;
    switch (url.pathname) {
      case path:
        return Response.json({
          data: {
            market: {
              id: link.marketId,
              status: closed ? 'settled' : 'open',
              question: link.question,
              closes_at_ms: link.closesAt,
            },
          },
        });
      case path + '/book':
        return Response.json({
          data: {
            market_id: link.marketId,
            as_of_ms: at,
            yes: { bids: [{ price: '0.59', size: '4' }], asks: [] },
            no: { bids: [{ price: '0.39', size: '2' }], asks: [] },
          },
        });
      case path + '/price-history':
        return Response.json([{ time: start + minute, probability: 0.45 }]);
      case path + '/candles':
        return Response.json({
          data: {
            market_id: link.marketId,
            interval: '1m',
            side: 'yes',
            start_ms: start,
            end_ms: start + 4 * minute,
            candles: [
              {
                start_ms: missingFirst ? start + minute : start,
                open: '0.5',
                low: '0.45',
                high: '0.51',
                close: '0.46',
                volume: '3',
                volume_usdt: '1.44',
                trades: 2,
              },
            ],
          },
        });
      default:
        assert.fail('Unexpected path ' + url.pathname);
    }
  });
  const q = request(quote);
  const a = await collectProvider(q);
  const report = await providerCoverage(q);
  assert.deepEqual(report.snapshot, a.snapshot);
  assert.equal(report.subjects[0].versions, 1);
  assert.equal(report.subjects[0].excluded, 0);
  const [row] = (await archive(q, a.snapshot)).rows;
  const decision = await read(quote, a.snapshot, row.availableAt);
  assert.equal(decision.inputs[quote.dataset].values.outcomeMidPct, 60);
  if (polymarket) {
    const other = createRequire(join(root, 'package.json'))(
      '@tradejs/plugin-polymarket',
    );
    const [noBook] = other.createObserveInputs({
      eventId: 'us.fomc.decision:test',
      marketId: '123',
      conditionId: '0x' + '1'.repeat(64),
      tokenId: '456',
      side: 'Yes',
      rulesHash: link.rulesHash,
      version: 1,
      validFrom: start,
      validTo: link.eventAt,
      confirmedAt: start,
      observeUntil: link.eventAt,
    });
    const before = http.mock.callCount();
    const combined = await read(quote, a.snapshot, row.availableAt, {
      inputs: [noBook, quote],
    });
    assert.equal(combined.inputs[noBook.dataset].status, 'unavailable');
    assert.deepEqual(
      combined.inputs[quote.dataset],
      decision.inputs[quote.dataset],
    );
    assert.equal(http.mock.callCount(), before);
  }
  assert.equal(
    (await read(quote, a.snapshot, row.availableAt - 1)).inputs[quote.dataset]
      .status,
    'unavailable',
  );
  for (const [input, field, value] of [
    [history, 'outcomePricePct', 45],
    [candles, 'closePct', 46],
  ]) {
    const req = request(input, {
      operation: 'backfill',
      to: start + 4 * minute,
    });
    const { snapshot } = await collectProvider(req);
    const coverage = await providerCoverage(req);
    assert.equal(coverage.subjects[0].excluded, 1);
    assert.equal((await collectProvider(req)).updates, 0);
    const time = start + 2 * minute;
    assert.equal(
      (await read(input, snapshot, time)).inputs[input.dataset].status,
      'unavailable',
    );
    const diagnostic = await read(input, snapshot, time, { diagnostic: true });
    assert.equal(diagnostic.inputs[input.dataset].values[field], value);
    if (input === candles) {
      missingFirst = true;
      const changed = await collectProvider(req);
      assert.equal(changed.updates, 2);
      const after = await read(input, changed.snapshot, time, {
        diagnostic: true,
      });
      assert.equal(after.inputs[input.dataset].status, 'unavailable');
      const next = await read(input, changed.snapshot, time + minute, {
        diagnostic: true,
      });
      assert.equal(next.inputs[input.dataset].values[field], value);
      assert.equal((await collectProvider(req)).updates, 0);
    }
    await replay(input, diagnostic, true);
  }
  closed = true;
  const b = await collectProvider(q);
  assert.equal(b.requests, 1);
  assert.equal(
    (await read(quote, b.snapshot, Date.now() + 50)).inputs[quote.dataset]
      .status,
    'unavailable',
  );
  assert.deepEqual(await read(quote, a.snapshot, row.availableAt), decision);
  await replay(quote, decision);
});
