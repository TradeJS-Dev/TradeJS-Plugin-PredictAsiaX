const pkg = require('@tradejs/plugin-predictasiax');
const outcomes = [];
exports.outcomes = outcomes;
exports.connectorEntries = [
  {
    name: 'Offline',
    providers: ['fixture'],
    creator: async () => ({
      universe: 'crypto',
      kline: async () => {
        throw Error('Expected frozen candles');
      },
      getTickers: async () => [],
      getPositions: async () => [],
      getOpenPositionPnl: async () => 0,
    }),
  },
];
exports.strategyEntries = [
  {
    defaults: {},
    parseConfig: (config) => config,
    manifest: {
      name: 'QuoteProbe',
      contextRequirements: {
        dataProviders: [pkg.quoteRequirement('outcomeMidPct')],
      },
    },
    createCore:
      async ({ strategyApi }) =>
      async () => {
        const context = await strategyApi.getDecisionBaseContext();
        const mid = pkg.quoteValue(context?.providers, 'outcomeMidPct');
        outcomes.push(mid);
        return strategyApi.skip(mid === null ? 'BASELINE' : 'QUOTE_' + mid);
      },
  },
];
