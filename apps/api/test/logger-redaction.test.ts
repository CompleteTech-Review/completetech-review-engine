import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { parseConfig } from '@ctr/config';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';

/**
 * Regression test for the configured redaction list.
 *
 * Fastify's default request serializer records no headers, so request logs never
 * reach the redaction list. The list is still the defense in depth for any log
 * call that carries headers. This test reaches it through a child of the real
 * configured app logger, with a serializer that keeps the `req` headers. Removing
 * the `redact` config from `buildApp` makes these assertions fail.
 */

const SENTINELS = {
  authorization: 'AUTH-SENTINEL-3e7d',
  cookie: 'COOKIE-SENTINEL-91aa',
  signature256: 'SIG256-SENTINEL-c0ff',
  signature: 'SIG1-SENTINEL-7b2e',
};
const KEPT_HEADER_VALUE = 'UA-KEPT-VALUE-42';

const apps: FastifyInstance[] = [];

afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
});

describe('configured log redaction', () => {
  it.each(['GET', 'POST'] as const)(
    'does not log or reflect callback query secrets for unmatched %s requests',
    async (method) => {
      const chunks: string[] = [];
      const app = buildApp({
        config: parseConfig({ NODE_ENV: 'test', LOG_LEVEL: 'trace' }),
        logStream: {
          write: (chunk) => {
            chunks.push(chunk);
          },
        },
      });
      apps.push(app);
      const code = 'SYNTHETIC-CALLBACK-CODE-7481';
      const state = 'SYNTHETIC-CALLBACK-STATE-2947';
      const cookie = 'SYNTHETIC-CALLBACK-COOKIE-6359';
      const response = await app.inject({
        method,
        url: `/auth/github/callback?code=${code}&state=${state}`,
        headers: {
          host: 'api.example.test',
          'accept-version': '1.2.3',
          cookie: `session=${cookie}`,
        },
        remoteAddress: '127.0.0.7',
      });
      const logged = chunks.join('');
      for (const secret of [code, state, cookie]) {
        expect(logged).not.toContain(secret);
        expect(response.body).not.toContain(secret);
      }
      const records = chunks
        .flatMap((chunk) => chunk.trim().split('\n'))
        .map((line) => JSON.parse(line));
      const incoming = records.find((record) => record.msg === 'incoming request');
      expect(incoming?.req).toMatchObject({
        method,
        url: '/auth/github/callback',
        host: 'api.example.test',
        version: '1.2.3',
        remoteAddress: '127.0.0.7',
      });
      expect(response.statusCode).toBe(404);
      expect(response.json()).toEqual({
        error: 'not_found',
        message: `No route for ${method} /auth/github/callback`,
      });
    },
  );

  it('preserves the connection port and useful path for an ordinary real HTTP request', async () => {
    const chunks: string[] = [];
    const app = buildApp({
      config: parseConfig({ NODE_ENV: 'test', LOG_LEVEL: 'trace' }),
      logStream: {
        write: (chunk) => {
          chunks.push(chunk);
        },
      },
    });
    apps.push(app);
    await app.listen({ host: '127.0.0.1', port: 0 });
    const port = (app.server.address() as AddressInfo).port;
    const response = await fetch(
      `http://127.0.0.1:${port}/healthz?code=SYNTHETIC-ORDINARY-CODE&state=SYNTHETIC-ORDINARY-STATE`,
      { headers: { connection: 'close', cookie: 'session=SYNTHETIC-ORDINARY-COOKIE' } },
    );
    await response.text();
    expect(response.status).toBe(200);
    const logged = chunks.join('');
    expect(logged).not.toMatch(/SYNTHETIC-ORDINARY-(?:CODE|STATE|COOKIE)/);
    const incoming = chunks
      .flatMap((chunk) => chunk.trim().split('\n'))
      .map((line) => JSON.parse(line))
      .find((record) => record.msg === 'incoming request');
    expect(incoming?.req).toMatchObject({
      method: 'GET',
      url: '/healthz',
      host: `127.0.0.1:${port}`,
      remoteAddress: '127.0.0.1',
    });
    expect(incoming?.req.remotePort).toBeGreaterThan(0);
  });

  it('censors authorization, cookie and both signature headers, and keeps other headers', async () => {
    const chunks: string[] = [];
    const app = buildApp({
      config: parseConfig({ NODE_ENV: 'test', LOG_LEVEL: 'trace' }),
      logStream: {
        write(chunk: string) {
          chunks.push(chunk);
        },
      },
    });
    apps.push(app);

    // A child of the real app logger, so the configured redaction is inherited.
    // Only the request serializer is overridden, to keep the headers in the record.
    const headerLogger = app.log.child({}, { serializers: { req: (value: unknown) => value } });
    headerLogger.info(
      {
        req: {
          headers: {
            authorization: `Bearer ${SENTINELS.authorization}`,
            cookie: `session=${SENTINELS.cookie}`,
            'x-hub-signature-256': `sha256=${SENTINELS.signature256}`,
            'x-hub-signature': `sha1=${SENTINELS.signature}`,
            'user-agent': KEPT_HEADER_VALUE,
          },
        },
      },
      'header probe',
    );

    const logged = chunks.join('');
    const record = JSON.parse(logged.trim()) as { req: { headers: Record<string, string> } };

    // Non-vacuity: the header-preserving serializer really kept the record's headers.
    expect(record.req.headers['user-agent']).toBe(KEPT_HEADER_VALUE);

    // Each sensitive header is censored, and no sentinel value appears anywhere.
    expect(record.req.headers.authorization).toBe('[redacted]');
    expect(record.req.headers.cookie).toBe('[redacted]');
    expect(record.req.headers['x-hub-signature-256']).toBe('[redacted]');
    expect(record.req.headers['x-hub-signature']).toBe('[redacted]');
    for (const value of Object.values(SENTINELS)) {
      expect(logged).not.toContain(value);
    }
  });
});
