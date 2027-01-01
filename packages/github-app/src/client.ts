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

const maxLinkLength = 4096;
const maxLinkEntries = 64;
const maxLinkParams = 32;
const tokenChar = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]$/;

const isOws = (code: number) => code === 0x20 || code === 0x09;
const isControl = (code: number) => code < 0x20 || code === 0x7f;

function parseNextLinkTarget(link: string): string | undefined {
  if (link.length > maxLinkLength) throw new DeliveryError('response');
  for (let k = 0; k < link.length; k++) {
    const code = link.charCodeAt(k);
    if (isControl(code) && code !== 0x09) throw new DeliveryError('response');
  }

  let i = 0;
  let entries = 0;
  let nextTarget: string | undefined;

  while (i < link.length) {
    if (++entries > maxLinkEntries) throw new DeliveryError('response');
    while (i < link.length && isOws(link.charCodeAt(i))) i++;
    if (i >= link.length) {
      if (entries === 1) return undefined;
      throw new DeliveryError('response');
    }
    if (link[i] !== '<') throw new DeliveryError('response');
    i++;

    const uriStart = i;
    while (i < link.length && link[i] !== '>') {
      const ch = link[i]!;
      if (ch === '<' || isOws(ch.charCodeAt(0))) throw new DeliveryError('response');
      i++;
    }
    if (i >= link.length || i === uriStart) throw new DeliveryError('response');
    const uri = link.slice(uriStart, i);
    i++;

    let params = 0;
    let relValue: string | undefined;
    for (;;) {
      while (i < link.length && isOws(link.charCodeAt(i))) i++;
      if (i >= link.length || link[i] === ',') break;
      if (link[i] !== ';') throw new DeliveryError('response');
      if (++params > maxLinkParams) throw new DeliveryError('response');
      i++;

      while (i < link.length && isOws(link.charCodeAt(i))) i++;
      const nameStart = i;
      while (i < link.length && tokenChar.test(link[i]!)) i++;
      if (i === nameStart) throw new DeliveryError('response');
      const name = link.slice(nameStart, i).toLowerCase();
      if (name === 'rel*') throw new DeliveryError('response');
      if (name === 'rel' && relValue !== undefined) throw new DeliveryError('response');

      while (i < link.length && isOws(link.charCodeAt(i))) i++;
      let value: string | undefined;
      if (i < link.length && link[i] === '=') {
        i++;
        while (i < link.length && isOws(link.charCodeAt(i))) i++;
        if (i >= link.length) throw new DeliveryError('response');
        if (link[i] === '"') {
          i++;
          let decoded = '';
          let closed = false;
          while (i < link.length) {
            const ch = link[i]!;
            if (ch === '\\') {
              i++;
              if (i >= link.length) throw new DeliveryError('response');
              decoded += link[i]!;
              i++;
            } else if (ch === '"') {
              i++;
              closed = true;
              break;
            } else {
              decoded += ch;
              i++;
            }
          }
          if (!closed) throw new DeliveryError('response');
          value = decoded;
        } else {
          const valStart = i;
          while (i < link.length && tokenChar.test(link[i]!)) i++;
          if (i === valStart) throw new DeliveryError('response');
          value = link.slice(valStart, i);
        }
      } else if (name === 'rel') {
        throw new DeliveryError('response');
      }

      if (name === 'rel') relValue = value;
    }

    if (relValue !== undefined) {
      const trimmed = relValue.trim();
      const tokens = trimmed ? trimmed.toLowerCase().split(/[ \t]+/) : [];
      if (tokens.includes('next')) {
        if (nextTarget !== undefined) throw new DeliveryError('response');
        nextTarget = uri;
      }
    }

    if (i < link.length) {
      if (link[i] !== ',') throw new DeliveryError('response');
      i++;
      while (i < link.length && isOws(link.charCodeAt(i))) i++;
      if (i >= link.length) throw new DeliveryError('response');
    }
  }

  return nextTarget;
}

function nextCursor(link: string | null): string | undefined {
  if (!link) return undefined;
  const target = parseNextLinkTarget(link);
  if (!target) return undefined;
  let url: URL;
  try {
    url = new URL(target);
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

function throwIfStopped(signal: AbortSignal, isTimedOut: () => boolean): void {
  if (isTimedOut()) throw new DeliveryError('timeout');
  if (signal.aborted) throw new DeliveryError('cancelled');
}

async function body(
  response: Response,
  signal: AbortSignal,
  isTimedOut: () => boolean,
): Promise<unknown> {
  throwIfStopped(signal, isTimedOut);
  if (!response.body) throw new DeliveryError('response');
  const reader = response.body.getReader();
  let cancelPromise: Promise<void> | undefined;
  const cancelReader = () => (cancelPromise ??= reader.cancel().catch(() => {}));
  let rejectAbort: ((reason: DeliveryError) => void) | undefined;
  const aborted = new Promise<never>((_resolve, reject) => {
    rejectAbort = reject;
  });
  aborted.catch(() => {});
  const onAbort = () => {
    void cancelReader();
    rejectAbort?.(new DeliveryError(isTimedOut() ? 'timeout' : 'cancelled'));
  };
  signal.addEventListener('abort', onAbort, { once: true });
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      throwIfStopped(signal, isTimedOut);
      const readPromise = reader.read();
      readPromise.catch(() => {});
      const { done, value } = await Promise.race([readPromise, aborted]);
      throwIfStopped(signal, isTimedOut);
      if (done) break;
      size += value.length;
      if (size > limit) throw new DeliveryError('response');
      chunks.push(value);
    }
    const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
    throwIfStopped(signal, isTimedOut);
    return parsed;
  } catch (error) {
    throwIfStopped(signal, isTimedOut);
    if (error instanceof DeliveryError) throw error;
    throw new DeliveryError('response');
  } finally {
    signal.removeEventListener('abort', onAbort);
    await cancelReader();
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
  const isTimedOut = () => timedOut;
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
      throwIfStopped(controller.signal, isTimedOut);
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
      if (timedOut || controller.signal.aborted) {
        await response.body?.cancel().catch(() => {});
        throw new DeliveryError(timedOut ? 'timeout' : 'cancelled');
      }
      if (response.status !== 200) {
        await response.body?.cancel().catch(() => {});
        throw new DeliveryError('http', response.status);
      }
      deliveries.push(...metadata(await body(response, controller.signal, isTimedOut)));
      throwIfStopped(controller.signal, isTimedOut);
      cursor = nextCursor(response.headers.get('link'));
      if (!cursor) break;
      if (seen.has(cursor)) throw new DeliveryError('response');
      seen.add(cursor);
      if (page === 2) complete = false;
      throwIfStopped(controller.signal, isTimedOut);
    }
    throwIfStopped(controller.signal, isTimedOut);
    return { deliveries, complete };
  } catch (error) {
    throwIfStopped(controller.signal, isTimedOut);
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
