import type {
  DataProviderPlugin,
  IndicatorPluginDefinition,
  DataRequirement,
  DataInput,
  CollectorIO,
} from '@tradejs/types';
import * as plugin from '@tradejs/plugin-predictasiax';
plugin satisfies DataProviderPlugin;
plugin satisfies IndicatorPluginDefinition;
declare const link: plugin.Link;
plugin.createQuoteInput(link, 'optional') satisfies DataInput;
plugin.indicatorEntries[0]!.renderer.provider.dataset satisfies string;
plugin.quoteRequirement(
  'outcomeMidPct',
  'outcomeMidChange24hPp',
) satisfies DataRequirement;
// @ts-expect-error reconstructed fields must not be used by a strategy
plugin.quoteRequirement('outcomePricePct');
declare const inputs: ReturnType<typeof plugin.createObserveInputs>;
inputs satisfies readonly DataInput[];
declare const host: CollectorIO;
host.read({ resource: 'market', pathId: 'sample-market', query: {} });
host.supportsPathId satisfies true | undefined;
