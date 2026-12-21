import {
  matchesMarket,
  parseLink,
  validMarketId,
  windowOf,
  type Link,
} from './link';
import {
  data,
  endpoint,
  integer,
  minute,
  object,
  price,
  read,
  timestamp,
  type CollectorIO,
} from './protocol';

export const tradeWidgetResources = {
  app: { url: 'https://api.predictasiax.com/v1/connect/apps/{id}' },
  fee: { url: 'https://api.predictasiax.com/v1/builders/{id}/fee' },
  market: { url: endpoint },
} as const;

export type BuilderFee = { makerBps: number; takerBps: number };
export type TradeWidgetOptions = {
  link: Link;
  clientId: string;
  builderId: string;
  maxBuilderFee?: BuilderFee;
};
export type TradeWidgetInfo = Readonly<{
  marketId: string;
  question: string;
  clientId: string;
  appName: string;
  builderId: string;
  builderFee: BuilderFee;
  checkedAt: number;
  expiresAt: number;
}>;

// Produces a request body only. Account administration stays with the host.
export function builderFeeSettings(fee: BuilderFee) {
  const values = object(fee);
  if (
    Object.keys(values).some((key) => key !== 'makerBps' && key !== 'takerBps')
  )
    throw Error('Unexpected fee field');
  return {
    maker_bps: integer(values.makerBps, 0, 50),
    taker_bps: integer(values.takerBps, 0, 100),
  };
}
function identifiers(clientId: string, builderId: string) {
  if (
    typeof clientId !== 'string' ||
    !/^client_[A-Za-z0-9_-]{1,100}$/.test(clientId) ||
    typeof builderId !== 'string' ||
    !/^bld_[A-Za-z0-9_-]{1,100}$/.test(builderId)
  )
    throw Error('Expected public PredictAsiaX client and builder IDs');
}
const maxSessionMs = 15 * minute;
export async function collectTradeWidget(
  io: CollectorIO,
  options: TradeWidgetOptions,
): Promise<TradeWidgetInfo> {
  const {
    clientId,
    builderId,
    maxBuilderFee = { makerBps: 0, takerBps: 0 },
  } = options;
  if (
    Object.keys(options).some(
      (k) => !['clientId', 'builderId', 'link', 'maxBuilderFee'].includes(k),
    )
  )
    throw Error('Unknown widget option');
  identifiers(clientId, builderId);
  const ceiling = builderFeeSettings(maxBuilderFee);
  const link = parseLink(options.link);
  const checkedAt = Date.now();
  const { from, to } = windowOf(link);
  if (link.historical || checkedAt < from || checkedAt >= to)
    throw Error('Widget requires a current prospective link');
  const deadline = Math.min(to, checkedAt + minute);
  const app = data(await read(io, 'app', clientId, {}, deadline));
  if (
    app.client_id !== clientId ||
    app.builder_id !== builderId ||
    app.status !== 'approved' ||
    app.trading_enabled !== true ||
    !Array.isArray(app.allowed_scopes) ||
    !app.allowed_scopes.includes('orders:create') ||
    typeof app.name !== 'string' ||
    !app.name.trim()
  )
    throw Error('Unexpected app or trading permission unavailable');

  const fee = data(await read(io, 'fee', builderId, {}, deadline));
  const current = object(fee.current);
  const makerBps = integer(current.maker_bps, 0, 50),
    takerBps = integer(current.taker_bps, 0, 100);
  if (
    fee.builder_id !== builderId ||
    makerBps > ceiling.maker_bps ||
    takerBps > ceiling.taker_bps
  )
    throw Error('Unexpected builder or fee above host limit');
  const expiresAt = Math.min(
    to,
    checkedAt + maxSessionMs,
    fee.pending === null
      ? Infinity
      : timestamp(object(fee.pending).effective_at_ms),
  );
  if (Date.now() >= expiresAt) throw Error('Recheck builder fee');

  const market = object(
    data(
      await read(
        io,
        'market',
        link.marketId,
        {},
        Math.min(deadline, expiresAt),
      ),
    ).market,
  );
  const prices = object(market.prices);
  const now = Date.now();
  if (
    !matchesMarket(market, link) ||
    market.status !== 'open' ||
    Object.keys(prices).length !== 2 ||
    (market.opens_at_ms !== null && timestamp(market.opens_at_ms) > now)
  )
    throw Error('Expected the reviewed open binary market');
  price(prices.yes);
  price(prices.no);
  if (now < checkedAt || now >= Math.min(deadline, expiresAt))
    throw Error('Widget check expired');
  return {
    clientId,
    builderId,
    appName: app.name,
    marketId: link.marketId,
    question: link.question,
    builderFee: { makerBps, takerBps },
    checkedAt,
    expiresAt,
  };
}

/** Call on an explicit user action with fresh data from your trusted server. */
export function mountTradeWidget(
  container: HTMLElement,
  info: TradeWidgetInfo,
) {
  const {
    clientId,
    builderId,
    marketId,
    appName,
    question,
    builderFee,
    checkedAt,
    expiresAt,
  } = info;
  identifiers(clientId, builderId);
  const now = Date.now();
  if (
    !validMarketId(marketId) ||
    typeof appName !== 'string' ||
    !appName.trim() ||
    typeof question !== 'string' ||
    !question.trim() ||
    timestamp(checkedAt) > now ||
    now - checkedAt >= minute ||
    timestamp(expiresAt) <= now ||
    expiresAt - checkedAt > maxSessionMs
  )
    throw Error('Invalid or expired widget information');
  const rates = builderFeeSettings(builderFee);
  const url = new URL('https://widget.predictasiax.com/trade');
  url.searchParams.set('market', marketId);
  url.searchParams.set('app', clientId);
  const doc = container.ownerDocument;
  const panel = doc.createElement('section');
  const summary = doc.createElement('p');
  summary.textContent =
    appName +
    ' — ' +
    question +
    ' · Builder fee if approved: maker ' +
    rates.maker_bps / 100 +
    '%, taker ' +
    rates.taker_bps / 100 +
    '%. Other fees may apply.';
  const frame = doc.createElement('iframe');
  frame.title = 'PredictAsiaX — ' + question;
  frame.referrerPolicy = 'no-referrer';
  frame.width = '100%';
  frame.height = '640';
  frame.src = url.href;
  panel.append(summary, frame);
  container.replaceChildren(panel);
  const timer = setTimeout(close, expiresAt - now);
  function close() {
    clearTimeout(timer);
    panel.remove();
  }
  return close;
}
