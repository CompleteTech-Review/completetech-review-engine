import { createPrivateKey, sign } from 'node:crypto';
import { constants } from 'node:fs';
import { open } from 'node:fs/promises';

export type App = 'review' | 'planner';
export type Delivery = { id: number; deliveredAt: string; statusCode: number; redelivery: boolean };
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
const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');

async function readKey(path: string): Promise<Buffer> {
  const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const info = await file.stat();
    if (!info.isFile() || info.size < 1 || info.size > 16384) throw new Error();
    const buffer = Buffer.alloc(info.size + 1);
    const { bytesRead } = await file.read(buffer, 0, buffer.length, 0);
    if (bytesRead !== info.size) throw new Error();
    return buffer.subarray(0, bytesRead);
  } finally {
    await file.close();
  }
}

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
): Promise<Delivery[]> {
  if (app !== 'review' && app !== 'planner') throw new DeliveryError('configuration');
  const prefix = app === 'review' ? 'CTR_REVIEW_APP' : 'CTR_PLANNER_APP';
  const id = env[`${prefix}_CLIENT_ID`];
  const path = env[`${prefix}_PRIVATE_KEY_PATH`];
  if (
    !id ||
    !/^[A-Za-z0-9_.]{1,128}$/.test(id) ||
    !path ||
    !path.startsWith('/') ||
    path.length > 4096
  )
    throw new DeliveryError('configuration');
  let jwt: string;
  try {
    const key = createPrivateKey(await readKey(path));
    if (key.asymmetricKeyType !== 'rsa' || (key.asymmetricKeyDetails?.modulusLength ?? 0) < 2048)
      throw new Error();
    const now = Math.floor(Date.now() / 1000);
    const input = `${encode({ alg: 'RS256', typ: 'JWT' })}.${encode({ iat: now - 60, exp: now + 540, iss: id })}`;
    jwt = `${input}.${sign('RSA-SHA256', Buffer.from(input), key).toString('base64url')}`;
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
    }
    return deliveries;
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
export async function listInternal(
  app: App,
  env: NodeJS.ProcessEnv,
  transport: Transport,
  signal?: AbortSignal,
): Promise<Delivery[]> {
  if (active) throw new DeliveryError('busy');
  active = true;
  try {
    return await execute(app, env, transport, signal);
  } finally {
    active = false;
  }
}
