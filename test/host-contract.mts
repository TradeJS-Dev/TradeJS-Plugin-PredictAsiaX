import type {
  DataProviderPlugin,
  DataInput,
  CollectorIO,
} from '@tradejs/types';
import * as plugin from '@tradejs/plugin-predictasiax';
import {
  collectTradeWidget,
  mountTradeWidget,
  type TradeWidgetOptions,
} from '@tradejs/plugin-predictasiax/widget';
plugin satisfies DataProviderPlugin;
declare const inputs: ReturnType<typeof plugin.createObserveInputs>;
inputs satisfies readonly DataInput[];
declare const host: CollectorIO;
host.read({ resource: 'market', pathId: 'sample-market', query: {} });
host.supportsPathId satisfies true | undefined;
declare const options: TradeWidgetOptions;
declare const container: HTMLElement;
const info = await collectTradeWidget(host, options);
mountTradeWidget(container, info) satisfies () => void;
