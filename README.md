# PredictAsiaX for TradeJS

[По-русски](./README.ru.md)

Observe one reviewed binary outcome, archive its quotes and replay them offline.
Version 0.1.0 only supports `observe`. It never places orders, signs requests,
or supplies AI Gate inputs. Credit [PredictAsiaX](https://predictasiax.com/)
wherever you display its prices. Check the [API terms](https://docs.predictasiax.com/api-terms)
for regional access, attribution and storage before collecting.

## Install

Use Node.js 24, Yarn 4, PostgreSQL and TradeJS `3.1.31-beta.358` or later with
`CollectorIO.supportsPathId`. An older collector cannot substitute the market ID.
The types dependency alone does not provide this runtime capability.

```sh
yarn add @tradejs/plugin-predictasiax@0.1.0
```

Register the package in `tradejs.config.ts`. Choose a stable archive scope
unique to this Project and license.

```ts
import { defineConfig } from '@tradejs/core/config';
import { basePreset } from '@tradejs/base';

export default defineConfig(basePreset, {
  dataProviders: ['@tradejs/plugin-predictasiax'],
  dataProviderScope: 'pax-observations',
});
```

## Choose the outcome

Use the exact `data.market` from `GET https://api.predictasiax.com/v1/markets/{id}`.
The full directory may require a key. The plugin reads a specific market,
its [order book](https://docs.predictasiax.com/market-makers#book), price history
and candles without credentials. It does not search by title.

The example assumes your project supplies an event, market, reviewed settlement
text and a persistent per-link ledger. Times are UTC milliseconds. Set the
event cutoff independently of the exchange close. The earlier deadline is
exclusive. The collector checks ID, question and close time. The market response
does not include the full rules. Review those manually and increment `version`
after any change. Never backdate the first confirmation.

```ts
import {
  createObserveInputs,
  hashRules,
  planCollection,
  type Link,
} from '@tradejs/plugin-predictasiax';

const link: Link = {
  eventId: event.id,
  marketId: market.id,
  side: 'Yes',
  question: market.question,
  rulesHash: await hashRules(market.question, reviewedRules),
  version: 1,
  validFrom: event.windowStart,
  confirmedAt: event.verifiedAt,
  eventAt: event.cutoff,
  closesAt: market.closes_at_ms,
};
const dataInputs = createObserveInputs(link, {
  reconstructionDelayMs: 60_000,
  candleInterval: '1h',
});
const job = planCollection(link, Date.now(), ledger);
```

Assign `dataInputs` to the strategy in the Project. Omit the options for quotes
alone. A retrospective link needs `historical: true` and an explicit delay.
It can only produce reconstructed observations.

## Collect and inspect

Registration starts no polling. Run the planner once per minute with
`ledger = { remaining, lastSlot }` (initially `lastSlot: null`). If a job is
returned, persist its slot and deduct its request budget before dispatch.
Here `reserve` is the scheduler's atomic reservation, which must throw on a
duplicate or exhausted budget. The two to four requests include retries.

```ts
import { collectProvider } from '@tradejs/node/dataProviders';

if (job) {
  await reserve(job.slot, job.maxRequests);
  const report = await collectProvider({
    ...job,
    projectRoot: process.cwd(),
    signal: AbortSignal.timeout(60_000),
  });
  console.log(report.snapshot);
}
```

Alternatively, pass the job fields to `yarn exec tradejs data:sync` using
`--dataset`, `--subjects global`, `--from`, `--to`, `--maxRequests` and
`--params` (the JSON of `job.params`). For each historical input, use
`data:backfill` with that input's dataset and parameters and your time range.
One market check and one request per 1,000 candles are required before retries.
Split large imports to stay inside the host's archive budget.

Read `decision.inputs` from the saved snapshot. With a 0.59 bid and a 0.61 ask,
the midpoint is 60% and the spread is 2 percentage points.

| Dataset                       | Interpretation                                                                                                                                                                                                                                                       |
| ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `predictasiax.outcomeQuotes`  | Combines direct and complementary orders. Returns midpoint, spread, best sizes and change over one hour. Without a usable earlier quote the change is null. A one-sided, crossed or stale book has no midpoint. Defaults are 120 seconds and five percentage points. |
| `predictasiax.outcomeHistory` | Sparse price samples for up to 90 trailing days. The provider probability is treated as YES. NO uses its complement. Each sample expires one minute after availability.                                                                                              |
| `predictasiax.outcomeCandles` | Completed UTC bars, OHLC in percent, volume in shares and USDT, and trade count. A zero-trade carry is marked `carriedForward`. Intervals are `1m`, `5m`, `15m`, `30m`, `1h`, `4h`, `1d`.                                                                            |

Only `diagnostic: true` in the host data run exposes reconstructed samples.
The delay starts at the price timestamp or bar end. Reconstructed data never
fills a book gap. Use `data:coverage` without parameters or a request budget
to check versions and exclusions. Its `gaps` field excludes reconstructed data.
On a repeat candle import, a missing bucket replaces the old value with an
unavailable marker. An entirely empty import fails and leaves the previous
snapshot intact. Sparse price samples have no fixed schedule, so an absent
sample does not delete a previously archived price. Pin the snapshot and inputs for replay.
Stop polling and remove the inputs to disable observation.

## Verify the archive

Build a local test tarball in the plugin repository.

```sh
yarn install --immutable
yarn checks
yarn pack -o tradejs-plugin-predictasiax-0.1.0.tgz
```

Run from a test Project with local PostgreSQL settings in `.env`. The test
installs the tarball offline, uses temporary tables and simulated HTTP,
and verifies replay without network access. Set `POLYMARKET_PACKAGE_ROOT` to a
built Polymarket package to verify both providers together.

```sh
export TRADEJS_FRAMEWORK_REPOSITORY_ROOT=/path/to/TradeJS
export PREDICTASIAX_TARBALL=/path/to/tradejs-plugin-predictasiax-0.1.0.tgz
node --env-file=.env --test ../tradejs-plugin-predictasiax/test/archive.integration.mjs
```
