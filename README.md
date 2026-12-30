# PredictAsiaX for TradeJS

[По-русски](./README.ru.md)

Plot the midpoint of a reviewed outcome below the price chart. A strategy can
read the same archived quotes at candle close and replay them offline.
The plugin never places orders, signs requests or supplies AI Gate inputs.
Credit [PredictAsiaX](https://predictasiax.com/)
wherever you display its prices. Check the [API terms](https://docs.predictasiax.com/api-terms)
for regional access, attribution and storage before collecting.

> **[Trading risks](https://docs.tradejs.dev/introduction/trading-risks)**
>
> Data can be delayed or incomplete. The data and examples do not constitute investment advice. Trading can result in losses.

## Install

Use Node.js 24, Yarn 4 and PostgreSQL. Install the plugin in your Project.
For the indicator, use matching TradeJS packages built from
[fddfaf95](https://github.com/TradeJS-Dev/TradeJS/commit/fddfaf95cd0d3603e385b765ffc0c3d2dff0060b)
or a later compatible release with `indicatorInputs`, the indicator series
route and `CollectorIO.supportsPathId`.

```sh
yarn add --exact @tradejs/plugin-predictasiax@0.1.2
```

Register the package in `tradejs.config.ts`. Choose a stable archive scope
unique to this Project and license. Supply a reviewed `link` as shown below.

```ts
import { defineConfig } from '@tradejs/core/config';
import { basePreset } from '@tradejs/base';
import { createQuoteInput } from '@tradejs/plugin-predictasiax';

export default defineConfig(basePreset, {
  dataProviders: ['@tradejs/plugin-predictasiax'],
  indicators: ['@tradejs/plugin-predictasiax'],
  indicatorInputs: [createQuoteInput(link)],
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

Registration starts no polling. Run the planner once per minute per event,
sharing a single reservation across symbols and strategies. Use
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

| Dataset                       | Interpretation                                                                                                                                                                                                                                              |
| ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `predictasiax.outcomeQuotes`  | Combines direct and complementary orders. Returns midpoint, spread, best sizes and changes over 1 and 24 hours. Missing anchors give `null`. One-sided, crossed, stale or wide books have no midpoint. Defaults are 120 seconds and five percentage points. |
| `predictasiax.outcomeHistory` | Sparse price samples for up to 90 trailing days. The provider probability is treated as YES. NO uses its complement. Each sample expires one minute after availability.                                                                                     |
| `predictasiax.outcomeCandles` | Completed UTC bars, OHLC in percent, volume in shares and USDT, and trade count. A zero-trade carry is marked `carriedForward`. Intervals are `1m`, `5m`, `15m`, `30m`, `1h`, `4h`, `1d`.                                                                   |

Only `diagnostic: true` in the host data run exposes reconstructed samples.
The delay starts at the price timestamp or bar end. Reconstructed data never
fills a book gap. Use `data:coverage` without parameters or a request budget
to check versions and exclusions. Its `gaps` field excludes reconstructed data.
On a repeat candle import, a missing bucket replaces the old value with an
unavailable marker. An entirely empty import fails and leaves the previous
snapshot intact. Sparse price samples have no fixed schedule, so an absent
sample does not delete a previously archived price. Pin the snapshot and inputs for replay.
Stop polling and remove the inputs to disable observation.

## Chart, strategies and backtests

Select **Indicators → PredictAsiaX** in Dashboard. Move the cursor to a closed
candle to see the question, outcome, midpoint, changes in percentage points,
spread, sizes and quote time in UTC. A missing quote breaks the line. For
example, a move from 55% to 60% in 24 hours is +5 percentage points. Only
quotes already available at each comparison time count. Changing the event
starts a new series.

The chart uses `observe` and never activates a strategy filter. To use the
midpoint in a strategy, declare it in the manifest and configure the input
separately. Request only the fields the rule needs.

```ts
import {
  createQuoteInput,
  quoteRequirement,
  quoteValue,
} from '@tradejs/plugin-predictasiax';

// Strategy manifest
const contextRequirements = {
  dataProviders: [quoteRequirement('outcomeMidPct')],
};
// Project strategy configuration or backtest
const dataInputs = [createQuoteInput(link, 'optional')];
// Inside the strategy's decision function
const context = await strategyApi.getDecisionBaseContext();
const mid = quoteValue(context?.providers, 'outcomeMidPct');
```

In `optional` mode, keep the original rule when `mid === null`. A zero is
valid. In `required` mode the engine blocks new entries if a requested value
is missing. Open positions can still be managed. Missing daily history does
not block a rule that requires only the midpoint.

Pass the JSON array of inputs as `--dataInputs` to the backtest. For replay,
also pass the saved `dataRun.snapshot` as JSON in `--dataSnapshot`. Keep the
exact package versions and event rules. The chart of a saved test uses its
own inputs and snapshot. A test without them has no series. Quote projection
version 3 reads archive schema 1. Use the original build to replay earlier versions.
If the venue clock leads the collector by up to one second, a quote can be used
only after both timestamps and archive availability. The earlier timestamp
determines its age. Larger clock differences in that direction invalidate the quote.

The backtest records provider names and versions in `dataRun.packages`.
In `dataSummary`, the decision window runs from `firstAsOf` to `last.asOf`.
For each requested field, divide `coverage[dataset][field].available` by
`decisions` to get its coverage. The adjacent `missing` counts show why values
were absent, for example `wide_spread` or `no_day_anchor`.

## Verify the archive

Build a local test tarball in the plugin repository.

```sh
yarn install --immutable
yarn checks
yarn pack -o predictasiax.tgz
```

Run from a test Project with local PostgreSQL settings in `.env`. The test
installs the tarball offline, uses temporary tables and simulated HTTP,
and checks chart values, a test strategy and offline replay. Set `POLYMARKET_PACKAGE_ROOT` to a
built Polymarket package to verify both providers together.

```sh
export TRADEJS_FRAMEWORK_REPOSITORY_ROOT=/path/to/TradeJS
export PREDICTASIAX_TARBALL=/path/to/predictasiax.tgz
node --env-file=.env --test ../tradejs-plugin-predictasiax/test/archive.integration.mjs
```
