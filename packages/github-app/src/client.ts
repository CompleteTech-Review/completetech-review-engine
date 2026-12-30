import { createAppJwt } from './app-auth.js';
import type { App } from './app-auth.js';

export type { App } from './app-auth.js';
export type Delivery = { id: number; deliveredAt: string; statusCode: number; redelivery: boolean };
export type DeliveryListing = { deliveries: Delivery[]; complete: boolean };
export type Reason =
  'configuration' | 'transport' | 'timeout' | 'cancelled' | 'http' | 'response' | 'busy';
export class DeliveryError extends Error {
  constructor(
    public readonly reason: Reason,
    public readonly status?: number,
  ) {
    super(`Delivery listing failed: ${reason}${status ? ` (${status})` : ''}`);
    this.name = 'DeliveryError';
  }
}

type Transport = typeof fetch;
const endpoint = 'https://api.github.com/app/hook/deliveries';
const limit = 256 * 1024;

function nextCursor(link: string | null): string | undefined {
  if (!link) return undefined;
  if (link.length > 4096) throw new DeliveryError('response');
  const matches = link.split(',').filter((part) => /;\s*rel="next"\s*$/.test(part));
  if (matches.length > 1) throw new DeliveryError('response');
  if (!matches.length) return undefined;
  const match = /^\s*<([^>]+)>;\s*rel="next"\s*$/.exec(matches[0]!);
  if (!match) throw new DeliveryError('response');
  let url: URL;
  try {
    url = new URL(match[1]!);
  } catch {
    throw new DeliveryError('response');
  }
  if (
    url.origin !== 'https://api.github.com' ||
    url.pathname !== '/app/hook/deliveries' ||
    url.username ||
    url.password ||
    url.hash ||
    [...url.searchParams.keys()].some((k) => k !== 'cursor' && k !== 'per_page') ||
    url.searchParams.getAll('cursor').length !== 1 ||
    url.searchParams.getAll('per_page').length > 1 ||
    (url.searchParams.has('per_page') && url.searchParams.get('per_page') !== '100')
  )
    throw new DeliveryError('response');
  const cursor = url.searchParams.get('cursor')!;
  if (!/^[A-Za-z0-9_-]{1,512}$/.test(cursor)) throw new DeliveryError('response');
  return cursor;
}

async function body(response: Response): Promise<unknown> {
  if (!response.body) throw new DeliveryError('response');
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > limit) throw new DeliveryError('response');
      chunks.push(value);
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
  } catch (error) {
    if (error instanceof DeliveryError) throw error;
    throw new DeliveryError('response');
  } finally {
    await reader.cancel().catch(() => {});
  }
}

function metadata(value: unknown): Delivery[] {
  if (!Array.isArray(value) || value.length > 100) throw new DeliveryError('response');
  return value.map((item: unknown) => {
    if (!item || typeof item !== 'object') throw new DeliveryError('response');
    const v = item as Record<string, unknown>;
    if (
      !Number.isSafeInteger(v.id) ||
      (v.id as number) < 1 ||
      typeof v.delivered_at !== 'string' ||
      !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(v.delivered_at) ||
      !Number.isFinite(Date.parse(v.delivered_at)) ||
      !Number.isInteger(v.status_code) ||
      (v.status_code as number) < 0 ||
      (v.status_code as number) > 599 ||
      typeof v.redelivery !== 'boolean'
    )
      throw new DeliveryError('response');
    return {
      id: v.id as number,
      deliveredAt: v.delivered_at,
      statusCode: v.status_code as number,
      redelivery: v.redelivery,
    };
  });
}

// This internal seam is not exported by the package; production always uses fetch.
async function execute(
  app: App,
  env: NodeJS.ProcessEnv,
  transport: Transport,
  signal?: AbortSignal,
): Promise<DeliveryListing> {
  let jwt: string;
  try {
    jwt = await createAppJwt(app, env);
  } catch {
    throw new DeliveryError('configuration');
  }
  const controller = new AbortController();
  const abort = () => controller.abort();
  if (signal?.aborted) throw new DeliveryError('cancelled');
  signal?.addEventListener('abort', abort, { once: true });
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, 10000);
  try {
    const deliveries: Delivery[] = [];
    const seen = new Set<string>();
    let cursor: string | undefined;
    let complete = true;
    for (let page = 0; page < 3; page++) {
      const url = new URL(endpoint);
      url.searchParams.set('per_page', '100');
      if (cursor) url.searchParams.set('cursor', cursor);
      const response = await transport(url, {
        method: 'GET',
        redirect: 'manual',
        signal: controller.signal,
        headers: {
          Accept: 'application/vnd.github+json',
          'User-Agent': 'ctr-app-deliveries',
          Authorization: `Bearer ${jwt}`,
          'X-GitHub-Api-Version': '2026-03-10',
        },
      });
      if (response.status !== 200) {
        await response.body?.cancel().catch(() => {});
        throw new DeliveryError('http', response.status);
      }
      deliveries.push(...metadata(await body(response)));
      cursor = nextCursor(response.headers.get('link'));
      if (!cursor) break;
      if (seen.has(cursor)) throw new DeliveryError('response');
      seen.add(cursor);
      if (page === 2) complete = false;
    }
    return { deliveries, complete };
  } catch (error) {
    if (timedOut) throw new DeliveryError('timeout');
    if (signal?.aborted) throw new DeliveryError('cancelled');
    if (error instanceof DeliveryError) throw error;
    throw new DeliveryError('transport');
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
  }
}

let active = false;
async function listListingInternal(
  app: App,
  env: NodeJS.ProcessEnv,
  transport: Transport,
  signal?: AbortSignal,
): Promise<DeliveryListing> {
  if (active) throw new DeliveryError('busy');
  active = true;
  try {
    return await execute(app, env, transport, signal);
  } finally {
    active = false;
  }
}

export async function listInternal(
  app: App,
  env: NodeJS.ProcessEnv,
  transport: Transport,
  signal?: AbortSignal,
): Promise<Delivery[]> {
  return (await listListingInternal(app, env, transport, signal)).deliveries;
}

export function listInternalWithCompleteness(
  app: App,
  env: NodeJS.ProcessEnv,
  transport: Transport,
  signal?: AbortSignal,
): Promise<DeliveryListing> {
  return listListingInternal(app, env, transport, signal);
}
