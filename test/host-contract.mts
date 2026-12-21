import type {
  DataProviderPlugin,
  DataInput,
  CollectorIO,
} from '@tradejs/types';
import * as plugin from '@tradejs/plugin-predictasiax';
plugin satisfies DataProviderPlugin;
declare const inputs: ReturnType<typeof plugin.createObserveInputs>;
inputs satisfies readonly DataInput[];
declare const host: CollectorIO;
host.read({ resource: 'market', pathId: 'sample-market', query: {} });
host.supportsPathId satisfies true | undefined;
