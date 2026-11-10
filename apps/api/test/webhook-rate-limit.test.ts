import { connect } from 'node:net';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import { parseConfig } from '@ctr/config';
import { buildApp } from '../src/app.js';
import {
  registerWebhookIngress,
  WEBHOOK_RATE_LIMIT,
  type WebhookRateLimit,
} from '../src/webhook-ingress.js';

/**
 * Admission rate limiting for both webhook apps. Limits are per app and per client, held
 * in process memory. The bare-instance helper pins a small window so resets are quick to
 * observe. The default-limit cases run through `buildApp` with the shipped constants.
 */

const REVIEW = '/github/webhooks/review';
const PLANNER = '/github/webhooks/planner';
const JSON_TYPE = 'application/json';
const BODY = Buffer.from('{"action":"opened"}');
const RATE_LIMITED = { error: 'rate_limited', message: 'Too many webhook requests' };

/** No secrets: an admitted request answers 503 and never reaches signature checks. */
const NO_SECRETS = {
  review: { current: undefined, previous: undefined },
  planner: { current: undefined, previous: undefined },
};

const apps: FastifyInstance[] = [];

afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
});

function bare(
  limit: WebhookRateLimit = { max: 2, timeWindowMs: 60_000, cacheEntries: 100 },
  trustProxy = false,
): FastifyInstance {
  const app = Fastify({ logger: false, trustProxy });
  registerWebhookIngress(app, { secrets: NO_SECRETS, rateLimit: limit });
  apps.push(app);
  return app;
}

function withDefaults(env: Record<string, string> = {}): FastifyInstance {
  const app = buildApp({
    config: parseConfig({ NODE_ENV: 'test', LOG_LEVEL: 'silent', ...env }),
  });
  apps.push(app);
  return app;
}

function post(
  app: FastifyInstance,
  url: string,
  options: { remoteAddress?: string; headers?: Record<string, string>; contentType?: string } = {},
) {
  return app.inject({
    method: 'POST',
    url,
    remoteAddress: options.remoteAddress ?? '127.0.0.1',
    headers: { 'content-type': options.contentType ?? JSON_TYPE, ...options.headers },
    payload: BODY,
  });
}

describe('shipped defaults', () => {
  it('are 60 POSTs a minute per app and client, with a bounded state of 10,000 clients', () => {
    expect(WEBHOOK_RATE_LIMIT).toEqual({ max: 60, timeWindowMs: 60_000, cacheEntries: 10_000 });
  });

  it('allow 60 POSTs and refuse the 61st with a fixed 429 that names nothing', async () => {
    const app = withDefaults();
    for (let i = 0; i < 60; i++) {
      expect((await post(app, REVIEW)).statusCode).toBe(503);
    }
    const limited = await post(app, REVIEW);
    expect(limited.statusCode).toBe(429);
    expect(limited.json()).toEqual(RATE_LIMITED);
    expect(limited.headers['connection']).toBe('close');
    expect(limited.headers['retry-after']).toBeDefined();
    expect(limited.body).not.toMatch(/127\.0\.0\.1|review|planner|x-hub/i);
  });
});

describe('limit and reset', () => {
  it('refuses requests over the limit and admits again after the window', async () => {
    const app = bare({ max: 2, timeWindowMs: 250, cacheEntries: 100 });
    expect((await post(app, REVIEW)).statusCode).toBe(503);
    expect((await post(app, REVIEW)).statusCode).toBe(503);
    expect((await post(app, REVIEW)).statusCode).toBe(429);
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect((await post(app, REVIEW)).statusCode).toBe(503);
  });

  it('refuses over-limit requests before admission checks, so a bad content type is limited too', async () => {
    const app = bare({ max: 1, timeWindowMs: 60_000, cacheEntries: 100 });
    expect((await post(app, REVIEW)).statusCode).toBe(503);
    const badType = await post(app, REVIEW, { contentType: 'text/plain' });
    expect(badType.statusCode).toBe(429);
  });
});

describe('client and app isolation', () => {
  it('keeps the budgets of the two apps separate for the same client', async () => {
    const app = bare();
    expect((await post(app, REVIEW)).statusCode).toBe(503);
    expect((await post(app, REVIEW)).statusCode).toBe(503);
    expect((await post(app, REVIEW)).statusCode).toBe(429);
    expect((await post(app, PLANNER)).statusCode).toBe(503);
  });

  it('keeps distinct IPv4 clients separate', async () => {
    const app = bare();
    expect((await post(app, REVIEW, { remoteAddress: '203.0.113.7' })).statusCode).toBe(503);
    expect((await post(app, REVIEW, { remoteAddress: '203.0.113.7' })).statusCode).toBe(503);
    expect((await post(app, REVIEW, { remoteAddress: '203.0.113.7' })).statusCode).toBe(429);
    expect((await post(app, REVIEW, { remoteAddress: '203.0.113.8' })).statusCode).toBe(503);
  });

  it('counts every address in one IPv6 /64 as one client', async () => {
    const app = bare();
    expect((await post(app, REVIEW, { remoteAddress: '2001:db8:abcd:12::1' })).statusCode).toBe(
      503,
    );
    expect((await post(app, REVIEW, { remoteAddress: '2001:db8:abcd:12::2' })).statusCode).toBe(
      503,
    );
    expect(
      (await post(app, REVIEW, { remoteAddress: '2001:db8:abcd:12:ffff::9' })).statusCode,
    ).toBe(429);
    expect((await post(app, REVIEW, { remoteAddress: '2001:db8:abcd:13::1' })).statusCode).toBe(
      503,
    );
  });

  it('folds textual forms of one address into one client', async () => {
    const app = bare();
    expect((await post(app, REVIEW, { remoteAddress: '203.0.113.7' })).statusCode).toBe(503);
    expect((await post(app, REVIEW, { remoteAddress: '::ffff:203.0.113.7' })).statusCode).toBe(503);
    expect((await post(app, REVIEW, { remoteAddress: '::FFFF:203.0.113.7' })).statusCode).toBe(429);
  });

  it('ignores a client-supplied X-Forwarded-For when proxies are not trusted', async () => {
    const app = bare({ max: 1, timeWindowMs: 60_000, cacheEntries: 100 }, false);
    expect(
      (await post(app, REVIEW, { headers: { 'x-forwarded-for': '198.51.100.1' } })).statusCode,
    ).toBe(503);
    expect(
      (await post(app, REVIEW, { headers: { 'x-forwarded-for': '198.51.100.2' } })).statusCode,
    ).toBe(429);
  });

  it('uses the forwarded client address when proxies are trusted', async () => {
    const app = bare({ max: 1, timeWindowMs: 60_000, cacheEntries: 100 }, true);
    expect(
      (await post(app, REVIEW, { headers: { 'x-forwarded-for': '198.51.100.1' } })).statusCode,
    ).toBe(503);
    expect(
      (await post(app, REVIEW, { headers: { 'x-forwarded-for': '198.51.100.2' } })).statusCode,
    ).toBe(503);
    expect(
      (await post(app, REVIEW, { headers: { 'x-forwarded-for': '198.51.100.1' } })).statusCode,
    ).toBe(429);
  });
});

describe('bounded per-client state', () => {
  it('evicts the least recently used client once the state is full', async () => {
    const app = bare({ max: 1, timeWindowMs: 60_000, cacheEntries: 2 });
    expect((await post(app, REVIEW, { remoteAddress: '203.0.113.1' })).statusCode).toBe(503);
    expect((await post(app, REVIEW, { remoteAddress: '203.0.113.2' })).statusCode).toBe(503);
    expect((await post(app, REVIEW, { remoteAddress: '203.0.113.3' })).statusCode).toBe(503);
    // 203.0.113.1 was evicted, so it is counted from zero again. The bound is a tradeoff.
    expect((await post(app, REVIEW, { remoteAddress: '203.0.113.1' })).statusCode).toBe(503);
  });
});

async function listen(app: FastifyInstance): Promise<number> {
  await app.listen({ host: '127.0.0.1', port: 0 });
  return (app.server.address() as AddressInfo).port;
}

/**
 * Sends the request line and headers of a POST with a declared body, and no body bytes.
 * Resolves with the status line if the server answers, or undefined after `timeoutMs`
 * when it is still waiting for the body. A limiter that runs after body parsing waits.
 */
function headersOnly(port: number, path: string, timeoutMs: number): Promise<number | undefined> {
  return new Promise((resolve, reject) => {
    const socket = connect(port, '127.0.0.1');
    let settled = false;
    const finish = (value: number | undefined): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      resolve(value);
    };
    const timer = setTimeout(() => finish(undefined), timeoutMs);
    socket.on('data', (chunk: Buffer) => {
      const status = Number(chunk.toString('latin1').split(' ')[1]);
      finish(Number.isNaN(status) ? undefined : status);
    });
    socket.on('error', (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(error);
    });
    socket.write(
      `POST ${path} HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Type: ${JSON_TYPE}\r\n` +
        'Content-Length: 1000\r\n\r\n',
    );
  });
}

describe('limit applies before the body is read or hashed (loopback)', () => {
  it('answers a limited client from headers alone, while an allowed client waits for the body', async () => {
    const app = bare({ max: 2, timeWindowMs: 60_000, cacheEntries: 100 });
    const port = await listen(app);
    const url = `http://127.0.0.1:${port}${REVIEW}`;
    for (let i = 0; i < 2; i++) {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': JSON_TYPE },
        body: BODY,
      });
      expect(res.status).toBe(503);
    }

    // Limited: the 429 arrives with no body bytes sent, so nothing was read or hashed.
    expect(await headersOnly(port, REVIEW, 2000)).toBe(429);
  });

  it('control: an unlimited client sending only headers gets no response, so the probe is meaningful', async () => {
    const app = bare({ max: 2, timeWindowMs: 60_000, cacheEntries: 100 });
    const port = await listen(app);
    expect(await headersOnly(port, REVIEW, 300)).toBeUndefined();
  });
});
