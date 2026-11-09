import { request as httpRequest, type ClientRequest, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { once } from 'node:events';
import { afterEach, describe, expect, it } from 'vitest';
import { parseConfig } from '@ctr/config';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { MAX_WEBHOOK_PAYLOAD_BYTES } from '../src/webhook-ingress.js';

const config = parseConfig({ NODE_ENV: 'test', LOG_LEVEL: 'silent' });
/** The contract ceiling, written as a literal so a change to the constant cannot move the boundary with it. */
const CEILING_BYTES = 25_000_000;
const JSON_TYPE = 'application/json';
const UNAVAILABLE = {
  error: 'webhook_unavailable',
  message: 'Webhook acceptance is not available yet',
};

const apps: FastifyInstance[] = [];

function createApp(): FastifyInstance {
  const app = buildApp({ config });
  apps.push(app);
  return app;
}

afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
});

function json(body: string | Buffer = '{"action":"opened"}'): {
  headers: Record<string, string>;
  payload: string | Buffer;
} {
  return { headers: { 'content-type': JSON_TYPE }, payload: body };
}

/** Exactly `count` bytes of ASCII, wrapped as a JSON-shaped payload that is never parsed. */
function bytesOfLength(count: number): Buffer {
  return Buffer.alloc(count, 0x61);
}

describe('webhook ingress routes', () => {
  it.each(['review', 'planner'])(
    'answers a valid POST to the %s app with 503 and no success',
    async (app) => {
      const server = createApp();
      const response = await server.inject({
        method: 'POST',
        url: `/github/webhooks/${app}`,
        ...json(),
      });
      expect(response.statusCode).toBe(503);
      expect(response.json()).toEqual(UNAVAILABLE);
    },
  );

  it('answers 503 for a valid POST with an empty body', async () => {
    const server = createApp();
    const response = await server.inject({
      method: 'POST',
      url: '/github/webhooks/review',
      headers: { 'content-type': JSON_TYPE },
    });
    expect(response.statusCode).toBe(503);
  });

  it.each(['unknown', 'Review', 'review2', 'review%2F..'])(
    'rejects the unknown app %s with 404 and never reaches the handler',
    async (app) => {
      const server = createApp();
      const response = await server.inject({
        method: 'POST',
        url: `/github/webhooks/${app}`,
        ...json(),
      });
      expect(response.statusCode).toBe(404);
      expect(response.json()).toEqual({ error: 'not_found', message: 'Unknown webhook app' });
    },
  );

  it('rejects an unknown app before reading an oversized body', async () => {
    const server = createApp();
    const response = await server.inject({
      method: 'POST',
      url: '/github/webhooks/unknown',
      ...json(bytesOfLength(CEILING_BYTES + 1)),
    });
    expect(response.statusCode).toBe(404);
  });

  it.each(['GET', 'PUT', 'PATCH', 'DELETE'] as const)(
    'answers %s on a known app with 405 and Allow: POST',
    async (method) => {
      const server = createApp();
      const response = await server.inject({
        method,
        url: '/github/webhooks/review',
      });
      expect(response.statusCode).toBe(405);
      expect(response.headers.allow).toBe('POST');
      expect(response.json()).toMatchObject({ error: 'method_not_allowed' });
    },
  );

  it('answers 404 for a non-POST method on an unknown app', async () => {
    const server = createApp();
    const response = await server.inject({ method: 'GET', url: '/github/webhooks/unknown' });
    expect(response.statusCode).toBe(404);
  });

  it('does not read a body sent with a wrong method', async () => {
    const server = createApp();
    const response = await server.inject({
      method: 'PUT',
      url: '/github/webhooks/review',
      ...json(bytesOfLength(CEILING_BYTES + 1)),
    });
    expect(response.statusCode).toBe(405);
  });

  it('keeps unrelated routes unchanged', async () => {
    const server = createApp();
    const health = await server.inject({ method: 'GET', url: '/healthz' });
    expect(health.statusCode).toBe(200);
    const missing = await server.inject({ method: 'GET', url: '/missing' });
    expect(missing.statusCode).toBe(404);
    expect(missing.json()).toMatchObject({ error: 'not_found' });
  });
});

describe('webhook ingress content type and encoding', () => {
  it.each([
    'application/json',
    'application/json; charset=utf-8',
    'Application/JSON',
    'application/x-www-form-urlencoded',
  ])('accepts the content type %s as a raw body', async (contentType) => {
    const server = createApp();
    const response = await server.inject({
      method: 'POST',
      url: '/github/webhooks/planner',
      headers: { 'content-type': contentType },
      payload: 'payload=%7B%7D',
    });
    expect(response.statusCode).toBe(503);
  });

  it.each(['text/plain', 'application/xml', 'application/json, text/plain', 'multipart/form-data'])(
    'rejects the content type %s with 415',
    async (contentType) => {
      const server = createApp();
      const response = await server.inject({
        method: 'POST',
        url: '/github/webhooks/review',
        headers: { 'content-type': contentType },
        payload: '{}',
      });
      expect(response.statusCode).toBe(415);
      expect(response.json()).toMatchObject({ error: 'unsupported_media_type' });
      expect(response.body).not.toContain(contentType);
    },
  );

  it('rejects a POST without a content type with 415', async () => {
    const server = createApp();
    const response = await server.inject({
      method: 'POST',
      url: '/github/webhooks/review',
      payload: '{}',
    });
    expect(response.statusCode).toBe(415);
  });

  it.each(['gzip', 'br', 'deflate', 'gzip, identity', 'zstd'])(
    'rejects content encoding %s with 415 before reading the body',
    async (encoding) => {
      const server = createApp();
      const response = await server.inject({
        method: 'POST',
        url: '/github/webhooks/review',
        headers: { 'content-type': JSON_TYPE, 'content-encoding': encoding },
        payload: '{}',
      });
      expect(response.statusCode).toBe(415);
      expect(response.json()).toMatchObject({ error: 'unsupported_content_encoding' });
    },
  );

  it('accepts an explicit identity content encoding', async () => {
    const server = createApp();
    const response = await server.inject({
      method: 'POST',
      url: '/github/webhooks/review',
      headers: { 'content-type': JSON_TYPE, 'content-encoding': 'identity' },
      payload: '{}',
    });
    expect(response.statusCode).toBe(503);
  });
});

describe('webhook ingress byte boundary (inject)', () => {
  it('pins the engineering ceiling to 25,000,000 bytes', () => {
    expect(MAX_WEBHOOK_PAYLOAD_BYTES).toBe(CEILING_BYTES);
  });

  it('accepts a body of exactly the payload ceiling', async () => {
    const server = createApp();
    const response = await server.inject({
      method: 'POST',
      url: '/github/webhooks/review',
      ...json(bytesOfLength(CEILING_BYTES)),
    });
    expect(response.statusCode).toBe(503);
  });

  it('rejects a body one byte over the ceiling with 413', async () => {
    const server = createApp();
    const response = await server.inject({
      method: 'POST',
      url: '/github/webhooks/review',
      ...json(bytesOfLength(CEILING_BYTES + 1)),
    });
    expect(response.statusCode).toBe(413);
    expect(response.json()).toEqual({
      error: 'payload_too_large',
      message: `Webhook payload exceeds ${CEILING_BYTES} bytes`,
    });
  });

  it('counts bytes, not characters, for multi-byte bodies', async () => {
    const server = createApp();
    // Each euro sign is 3 UTF-8 bytes, so this body is 25,000,002 bytes from
    // only 8,333,334 characters. It must be rejected on byte count.
    const body = Buffer.from('€'.repeat(8_333_334), 'utf8');
    expect(body.byteLength).toBeGreaterThan(CEILING_BYTES);
    const response = await server.inject({
      method: 'POST',
      url: '/github/webhooks/review',
      ...json(body),
    });
    expect(response.statusCode).toBe(413);
  });

  it('accepts a multi-byte body of exactly the ceiling in bytes', async () => {
    const server = createApp();
    // Each 'é' is 2 UTF-8 bytes, so 12,500,000 of them are exactly the ceiling.
    const body = Buffer.from('é'.repeat(12_500_000), 'utf8');
    expect(body.byteLength).toBe(CEILING_BYTES);
    const response = await server.inject({
      method: 'POST',
      url: '/github/webhooks/review',
      ...json(body),
    });
    expect(response.statusCode).toBe(503);
  });

  it('does not parse or decode bodies that are not valid JSON or UTF-8', async () => {
    const server = createApp();
    const malformed = [
      Buffer.from('{not json'),
      Buffer.from([0xff, 0xfe, 0xfd, 0x00]),
      Buffer.from([0xef, 0xbb, 0xbf, 0x7b, 0x7d]), // UTF-8 BOM followed by {}
      Buffer.from('{"__proto__":{"polluted":true}}'),
    ];
    for (const body of malformed) {
      const response = await server.inject({
        method: 'POST',
        url: '/github/webhooks/review',
        ...json(body),
      });
      expect(response.statusCode).toBe(503);
    }
  });

  it('never echoes the request body or the signature header in error responses', async () => {
    const server = createApp();
    const marker = 'SECRET-MARKER-9f3c';
    const tooLarge = Buffer.concat([Buffer.from(marker), bytesOfLength(CEILING_BYTES)]);
    const response = await server.inject({
      method: 'POST',
      url: '/github/webhooks/review',
      headers: {
        'content-type': JSON_TYPE,
        'x-hub-signature-256': `sha256=${marker}`,
      },
      payload: tooLarge,
    });
    expect(response.statusCode).toBe(413);
    expect(response.body).not.toContain(marker);
  });
});

/**
 * Streaming cases send `Transfer-Encoding: chunked`, so there is no declared
 * length. They use a real loopback server because `inject` always sets one.
 */
describe('webhook ingress streamed bodies (loopback)', () => {
  async function listen(server: FastifyInstance): Promise<number> {
    await server.listen({ host: '127.0.0.1', port: 0 });
    return (server.server.address() as AddressInfo).port;
  }

  function postChunked(
    port: number,
    path: string,
    body: Buffer,
    chunkSize = 64 * 1024,
  ): Promise<{ statusCode: number; body: string; headers: IncomingMessage['headers'] }> {
    return new Promise((resolve, reject) => {
      const req: ClientRequest = httpRequest(
        {
          host: '127.0.0.1',
          port,
          method: 'POST',
          path,
          headers: { 'content-type': JSON_TYPE, 'transfer-encoding': 'chunked' },
        },
        (res) => {
          const parts: Buffer[] = [];
          res.on('data', (chunk: Buffer) => parts.push(chunk));
          res.on('end', () =>
            resolve({
              statusCode: res.statusCode ?? 0,
              body: Buffer.concat(parts).toString('utf8'),
              headers: res.headers,
            }),
          );
          res.on('error', reject);
        },
      );
      req.on('error', reject);

      // The server may answer 413 and close while the client is still writing.
      // The response, not the write error, decides the outcome.
      void (async () => {
        try {
          for (let offset = 0; offset < body.byteLength; offset += chunkSize) {
            const chunk = body.subarray(offset, offset + chunkSize);
            if (!req.write(chunk)) {
              await once(req, 'drain');
            }
          }
          req.end();
        } catch {
          req.destroy();
        }
      })();
    });
  }

  it('accepts a chunked body of exactly the ceiling with no Content-Length', async () => {
    const server = createApp();
    const port = await listen(server);
    const result = await postChunked(port, '/github/webhooks/review', bytesOfLength(CEILING_BYTES));
    expect(result.statusCode).toBe(503);
    expect(result.body).toBe(JSON.stringify(UNAVAILABLE));
  }, 60_000);

  it('rejects a chunked body one byte over the ceiling with 413 and no Content-Length', async () => {
    const server = createApp();
    const port = await listen(server);
    const result = await postChunked(
      port,
      '/github/webhooks/review',
      bytesOfLength(CEILING_BYTES + 1),
    );
    expect(result.statusCode).toBe(413);
    expect(JSON.parse(result.body)).toMatchObject({ error: 'payload_too_large' });
    expect(result.headers.connection).toBe('close');
  }, 60_000);

  it('rejects a chunked multi-byte body over the ceiling by byte count', async () => {
    const server = createApp();
    const port = await listen(server);
    const result = await postChunked(
      port,
      '/github/webhooks/planner',
      Buffer.from('€'.repeat(8_333_334), 'utf8'),
    );
    expect(result.statusCode).toBe(413);
  }, 60_000);

  it('answers a streamed body for an unknown app with 404', async () => {
    const server = createApp();
    const port = await listen(server);
    const result = await postChunked(port, '/github/webhooks/unknown', bytesOfLength(1024));
    expect(result.statusCode).toBe(404);
  });
});
