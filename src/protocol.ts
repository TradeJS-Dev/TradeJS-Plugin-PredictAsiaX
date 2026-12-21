import type {
  CollectorIO,
  DataCoverageInterval,
  DataRecord,
} from '@tradejs/types';
export type {
  CollectorIO,
  DataReader,
  DataRequest,
  DataParams,
  DataProjection,
} from '@tradejs/types';

export const minute = 60_000,
  hour = 60 * minute,
  day = 24 * hour;
export const endpoint = 'https://api.predictasiax.com/v1/markets/{id}';
export const round = (n: number) => Number(n.toFixed(10));
function isObject(x: unknown): x is Record<string, unknown> {
  return x !== null && typeof x === 'object' && !Array.isArray(x);
}
export function object(x: unknown) {
  if (!isObject(x)) throw Error('Expected object');
  return x;
}
export function list(x: unknown): unknown[] {
  if (!Array.isArray(x)) throw Error('Expected array');
  return x;
}
export function integer(
  x: unknown,
  min: number,
  max = Number.MAX_SAFE_INTEGER,
) {
  if (typeof x !== 'number' || !Number.isSafeInteger(x) || x < min || x > max)
    throw Error('Invalid integer');
  return x;
}
export const timestamp = (x: unknown) => integer(x, 1e12, 9999999999999);
export function decimal(x: unknown, max = Number.MAX_SAFE_INTEGER) {
  if (typeof x === 'string' && /^\d+(?:\.\d+)?$/.test(x)) x = Number(x);
  if (typeof x !== 'number' || !Number.isFinite(x) || x < 0 || x > max)
    throw Error('Invalid decimal');
  return x;
}
export const price = (x: unknown) => decimal(x, 1);
export async function read(
  io: CollectorIO,
  resource: string,
  pathId: string,
  query: Record<string, string> = {},
  deadlineAt?: number,
): Promise<unknown> {
  if (!('supportsPathId' in io) || io.supportsPathId !== true)
    throw Error(
      'This TradeJS build does not support provider path identifiers',
    );
  const request = { resource, pathId, query, deadlineAt };
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let body = '';
  for await (const part of io.read(request))
    body += decoder.decode(part, { stream: true });
  return JSON.parse(body + decoder.decode());
}
export function data(raw: unknown) {
  const result = object(raw);
  if (result.ok !== undefined && result.ok !== true)
    throw Error('Provider request failed');
  return object(result.data);
}

export function page() {
  const rows: DataRecord[] = [],
    coverage: DataCoverageInterval[] = [];
  return { rows, coverage };
}
