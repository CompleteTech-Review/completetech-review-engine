import { request as httpRequest, type ClientRequest, type IncomingHttpHeaders } from 'node:http';
import { connect } from 'node:net';
import type { AddressInfo } from 'node:net';
import { once } from 'node:events';
import { afterEach, describe, expect, it } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import { parseConfig } from '@ctr/config';
import { buildApp } from '../src/app.js';
import { MAX_WEBHOOK_PAYLOAD_BYTES, registerWebhookIngress } from '../src/webhook-ingress.js';

const LOG_LEVEL_SILENT = parseConfig({ NODE_ENV: 'test', LOG_LEVEL: 'silent' });
const LOG_LEVEL_TRACE = parseConfig({ NODE_ENV: 'test', LOG_LEVEL: 'trace' });
/** The contract ceiling, written as a literal so a change to the constant cannot move the boundary with it. */
const CEILING_BYTES = 25_000_000;
const JSON_TYPE = 'application/json';
const UNAVAILABLE = {
  error: 'webhook_unavailable',
  message: 'Webhook acceptance is not available yet',
};
const BODY_MARKER = 'BODY-MARKER-7a1e';
const SIG_MARKER = 'SIG-MARKER-b44c';
const LEGACY_SIG_MARKER = 'LEGACY-SIG-MARKER-d902';
const QUERY_MARKER = 'QUERY-MARKER-55f0';

const servers: FastifyInstance[] = [];

function createApp(): FastifyInstance {
  const app = buildApp({ config: LOG_LEVEL_SILENT });
  servers.push(app);
  return app;
}

afterEach(async () => {
  await Promise.all(servers.splice(0).map((app) => app.close()));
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

async function listen(server: FastifyInstance): Promise<number> {
  await server.listen({ host: '127.0.0.1', port: 0 });
  return (server.server.address() as AddressInfo).port;
}

interface RawResponse {
  statusCode: number;
  headers: IncomingHttpHeaders;
  body: string;
}

/** A real HTTP request on loopback, for methods and framing that `inject` does not model. */
function sendRaw(port: number, method: string, path: string): Promise<RawResponse> {
  return new Promise((resolve, reject) => {
    const req: ClientRequest = httpRequest({ host: '127.0.0.1', port, method, path }, (res) => {
      const parts: Buffer[] = [];
      res.on('data', (chunk: Buffer) => parts.push(chunk));
      res.on('end', () =>
        resolve({
          statusCode: res.statusCode ?? 0,
          headers: res.headers,
          body: Buffer.concat(parts).toString('utf8'),
        }),
      );
      res.on('error', reject);
    });
    req.on('error', reject);
    req.end();
  });
}

/** Writes `bytes` on a raw socket, half-closes it, and returns everything the server sent. */
function sendRawBytes(port: number, bytes: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = connect(port, '127.0.0.1');
    const chunks: Buffer[] = [];
    socket.on('data', (chunk: Buffer) => chunks.push(chunk));
    socket.on('error', reject);
    socket.on('close', () => resolve(Buffer.concat(chunks).toString('utf8')));
    socket.write(bytes);
    socket.end();
  });
}

/**
 * Streaming cases send `Transfer-Encoding: chunked`, so there is no declared
 * length. They use a real loopback server because `inject` always sets one.
 */
function postChunked(
  port: number,
  path: string,
  body: Buffer,
  chunkSize = 64 * 1024,
): Promise<RawResponse> {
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
            headers: res.headers,
            body: Buffer.concat(parts).toString('utf8'),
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

/** A test-only app that records each body the parser delivered to the handler. */
function createCaptureApp(): { app: FastifyInstance; bodies: unknown[] } {
  const app = Fastify({ logger: false });
  servers.push(app);
  const bodies: unknown[] = [];
  app.addHook('preHandler', async (request) => {
    bodies.push(request.body);
  });
  registerWebhookIngress(app);
  return { app, bodies };
}

/** A test-only app with a log sink at trace level, capturing every line Fastify writes. */
function createLoggedApp(): { app: FastifyInstance; lines: () => string } {
  const chunks: string[] = [];
  const app = buildApp({
    config: LOG_LEVEL_TRACE,
    logStream: {
      write(chunk: string) {
        chunks.push(chunk);
      },
    },
  });
  servers.push(app);
  return { app, lines: () => chunks.join('') };
}

it('has no configured request timeout', () => {
  expect(createApp().server.requestTimeout).toBe(0);
});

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

  it('accepts a query string on a known POST route', async () => {
    const server = createApp();
    const response = await server.inject({
      method: 'POST',
      url: '/github/webhooks/review?ref=main',
      ...json(),
    });
    expect(response.statusCode).toBe(503);
  });

  it.each(['unknown', 'Review', 'review2', 'review%2F..', '%72eview'])(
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
      expect(response.headers.connection).toBe('close');
    },
  );

  it.each([
    '/github/webhooks/review/',
    '/github/webhooks/review/extra',
    '/github/webhooks/',
    '/github/webhooks/review;x',
  ])('answers the near-miss path %s with a fixed 404 and does not read the body', async (url) => {
    const server = createApp();
    const response = await server.inject({
      method: 'POST',
      url,
      ...json(bytesOfLength(CEILING_BYTES + 1)),
    });
    expect(response.statusCode).toBe(404);
    expect(response.json()).toEqual({ error: 'not_found', message: 'Unknown webhook app' });
    expect(response.headers.connection).toBe('close');
  });

  it('rejects an unknown app before reading an oversized body', async () => {
    const server = createApp();
    const response = await server.inject({
      method: 'POST',
      url: '/github/webhooks/unknown',
      ...json(bytesOfLength(CEILING_BYTES + 1)),
    });
    expect(response.statusCode).toBe(404);
  });

  it.each(['GET', 'HEAD', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'QUERY'] as const)(
    'answers %s on a known app with 405 and Allow: POST',
    async (method) => {
      const server = createApp();
      const response = await server.inject({
        method,
        url: '/github/webhooks/review',
      });
      expect(response.statusCode).toBe(405);
      expect(response.headers.allow).toBe('POST');
      expect(response.headers.connection).toBe('close');
      if (method !== 'HEAD') {
        expect(response.json()).toMatchObject({ error: 'method_not_allowed' });
      }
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

describe('webhook ingress methods that Fastify has no route for (loopback)', () => {
  it.each(['TRACE', 'SEARCH', 'PROPFIND'])(
    'answers %s on a known app with 405, Allow: POST and no URL echo',
    async (method) => {
      const server = createApp();
      const port = await listen(server);
      const response = await sendRaw(
        port,
        method,
        `/github/webhooks/review?untrusted=${QUERY_MARKER}`,
      );
      expect(response.statusCode).toBe(405);
      expect(response.headers.allow).toBe('POST');
      expect(response.body).toBe(
        JSON.stringify({ error: 'method_not_allowed', message: 'Webhook routes accept POST only' }),
      );
      expect(response.body).not.toContain(QUERY_MARKER);
    },
  );

  it.each(['TRACE', 'SEARCH', 'PROPFIND'])(
    'answers %s on an unknown or near-miss path with a fixed 404 and no URL echo',
    async (method) => {
      const server = createApp();
      const port = await listen(server);
      for (const path of [
        `/github/webhooks/unknown?untrusted=${QUERY_MARKER}`,
        `/github/webhooks/review/${QUERY_MARKER}`,
      ]) {
        const response = await sendRaw(port, method, path);
        expect(response.statusCode).toBe(404);
        expect(response.body).toBe(
          JSON.stringify({ error: 'not_found', message: 'Unknown webhook app' }),
        );
        expect(response.body).not.toContain(QUERY_MARKER);
      }
    },
  );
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
      expect(response.headers.connection).toBe('close');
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

describe('webhook ingress exact bytes (test-only capture of request.body)', () => {
  /** Sends `body` and returns the single Buffer the parser delivered to the handler. */
  async function deliveredBytes(
    body: Buffer,
    contentType = JSON_TYPE,
  ): Promise<{ status: number; delivered: unknown }> {
    const { app, bodies } = createCaptureApp();
    const response = await app.inject({
      method: 'POST',
      url: '/github/webhooks/review',
      headers: { 'content-type': contentType },
      payload: body,
    });
    return { status: response.statusCode, delivered: bodies[0] };
  }

  it('delivers invalid UTF-8 bytes byte-for-byte', async () => {
    const sent = Buffer.from([0xff, 0xfe, 0xfd, 0x00, 0x80, 0xc3]);
    const { status, delivered } = await deliveredBytes(sent);
    expect(status).toBe(503);
    expect(Buffer.isBuffer(delivered)).toBe(true);
    expect((delivered as Buffer).equals(sent)).toBe(true);
  });

  it('keeps a UTF-8 byte order mark and CRLF line endings', async () => {
    const sent = Buffer.from([0xef, 0xbb, 0xbf, 0x7b, 0x0d, 0x0a, 0x7d]);
    const { delivered } = await deliveredBytes(sent);
    expect((delivered as Buffer).equals(sent)).toBe(true);
  });

  it('delivers a form-urlencoded body byte-for-byte', async () => {
    const sent = Buffer.from('payload=%7B%22a%22%3A%201%7D&x=%FF', 'utf8');
    const { delivered } = await deliveredBytes(
      sent,
      'Application/X-WWW-Form-Urlencoded; charset=utf-8',
    );
    expect((delivered as Buffer).equals(sent)).toBe(true);
  });

  it('delivers exactly the ceiling without re-encoding a non-ASCII pattern', async () => {
    const sent = Buffer.alloc(CEILING_BYTES);
    for (let index = 0; index < sent.length; index += 1) {
      sent[index] = index % 256;
    }
    const { status, delivered } = await deliveredBytes(sent);
    expect(status).toBe(503);
    expect((delivered as Buffer).equals(sent)).toBe(true);
  }, 60_000);
});

/**
 * Streaming cases use a real loopback server. `inject` always sets a length, so
 * it cannot exercise the chunked path.
 */
describe('webhook ingress streamed bodies (loopback)', () => {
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

describe('normalized webhook targets', () => {
  it.each([
    '/github/%77ebhooks/unknown',
    '/%67ithub/webhooks/unknown',
    'http://localhost/github/webhooks/unknown',
  ])('rejects unknown apps before parsing %s', async (url) => {
    const response = await createApp().inject({
      method: 'POST',
      url,
      headers: { 'content-type': JSON_TYPE, 'content-length': '25000001' },
    });
    expect(response.statusCode).toBe(404);
  });

  it.each(['/github/%77ebhooks/review', 'http://localhost/github/webhooks/review'])(
    'rejects other methods on %s',
    async (url) => {
      const response = await createApp().inject({ method: 'PUT', url, payload: '{' });
      expect(response.statusCode).toBe(405);
      expect(response.headers.allow).toBe('POST');
    },
  );
});

describe('request target admission over HTTP', () => {
  it.each([
    '/github/%77ebhooks/unknown',
    '/%67ithub/webhooks/unknown',
    'http://localhost/github/webhooks/unknown',
    'http://localhost/github/%77ebhooks/unknown',
    '/github/webhooks/%72eview',
    '/github/webhooks/../review',
    '/github/webhooks/%2e%2e/review',
    '/github/webhooks/review/extra',
    '/github/webhooks/review%2Fextra',
    '/github/webhooks/%2572eview',
  ])('rejects %s before receiving a declared oversized body', async (target) => {
    const port = await listen(createApp());
    const response = await sendRawBytes(
      port,
      `POST ${target} HTTP/1.1\r\nHost: localhost\r\nContent-Type: application/json\r\nContent-Length: 25000001\r\n\r\n`,
    );
    expect(response).toMatch(/^HTTP\/1\.1 404 /);
    expect(response).not.toContain(target);
  });
  it.each([
    '/github/webhooks/%zz',
    '/github/%77ebhooks/%E0%A4%A',
    'http://localhost/github/webhooks/%zz',
  ])('fails closed on malformed target %s', async (target) => {
    const app = createApp();
    const response = await app.inject({ method: 'POST', url: target, ...json() });
    expect(response.statusCode).toBe(400);
    expect(response.body).not.toContain(target);
    const port = await listen(app);
    const raw = await sendRaw(port, 'POST', target);
    expect(raw.statusCode).toBe(400);
    expect(raw.body).not.toContain(target);
  });
  it.each(['PUT', 'TRACE', 'SEARCH'])(
    'rejects %s on encoded and absolute known targets',
    async (method) => {
      const port = await listen(createApp());
      for (const target of [
        '/github/%77ebhooks/review',
        'http://localhost/github/webhooks/review',
      ]) {
        const response = await sendRaw(port, method, `${target}?${QUERY_MARKER}=1`);
        expect(response.statusCode).toBe(405);
        expect(response.headers.allow).toBe('POST');
        expect(response.body).not.toContain(QUERY_MARKER);
      }
    },
  );
});

describe('webhook ingress malformed framing', () => {
  it('maps a body shorter than its declared Content-Length to a fixed 400', async () => {
    // Fastify's parser raises the length mismatch only for a complete request
    // whose declared length differs from the bytes it received.
    const server = createApp();
    const response = await server.inject({
      method: 'POST',
      url: '/github/webhooks/review',
      headers: { 'content-type': JSON_TYPE, 'content-length': '200' },
      payload: BODY_MARKER,
    });
    expect(response.statusCode).toBe(400);
    expect(response.json()).toEqual({ error: 'bad_request', message: 'Malformed webhook request' });
    expect(response.headers.connection).toBe('close');
    expect(response.body).not.toContain(BODY_MARKER);
  });

  it('answers a client that closes before finishing its body with a 400 that echoes nothing', async () => {
    // A premature half-close is handled by Node's client-error path, not by the
    // ingress error mapping. The response must still carry no request data.
    const server = createApp();
    const port = await listen(server);
    const raw = await sendRawBytes(
      port,
      `POST /github/webhooks/review?${QUERY_MARKER}=1 HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Type: application/json\r\nContent-Length: 200\r\n\r\n${BODY_MARKER}`,
    );
    expect(raw.startsWith('HTTP/1.1 400 ')).toBe(true);
    expect(raw).not.toContain(BODY_MARKER);
    expect(raw).not.toContain(QUERY_MARKER);
  });
});

describe('webhook ingress internal failures', () => {
  it('answers an unexpected application error with a fixed 500 and no detail', async () => {
    const app = Fastify({ logger: false });
    servers.push(app);
    app.addHook('preHandler', async () => {
      throw new Error(`internal detail ${BODY_MARKER}`);
    });
    registerWebhookIngress(app);
    const response = await app.inject({
      method: 'POST',
      url: '/github/webhooks/review',
      ...json(),
    });
    expect(response.statusCode).toBe(500);
    expect(response.json()).toEqual({ error: 'internal_error', message: 'Internal server error' });
    expect(response.body).not.toContain(BODY_MARKER);
  });
});

describe('webhook ingress logs', () => {
  /**
   * Every ingress outcome, sent with a body marker and both signature markers.
   * The URL query marker is excluded from log assertions because Fastify's
   * request log records the URL. It is asserted on responses only.
   */
  async function driveAllOutcomes(app: FastifyInstance): Promise<void> {
    const headers = {
      'content-type': JSON_TYPE,
      'x-hub-signature-256': `sha256=${SIG_MARKER}`,
      'x-hub-signature': LEGACY_SIG_MARKER,
    };
    const body = `{"marker":"${BODY_MARKER}"}`;

    await app.inject({ method: 'POST', url: '/github/webhooks/review', headers, payload: body });
    await app.inject({ method: 'POST', url: '/github/webhooks/unknown', headers, payload: body });
    await app.inject({ method: 'GET', url: '/github/webhooks/review', headers });
    await app.inject({
      method: 'POST',
      url: '/github/webhooks/review',
      headers: { ...headers, 'content-type': 'text/plain' },
      payload: body,
    });
    await app.inject({
      method: 'POST',
      url: '/github/webhooks/review',
      headers: { ...headers, 'content-encoding': 'gzip' },
      payload: body,
    });
    await app.inject({
      method: 'POST',
      url: '/github/webhooks/review',
      headers,
      payload: Buffer.concat([Buffer.from(BODY_MARKER), bytesOfLength(CEILING_BYTES)]),
    });
    await app.inject({
      method: 'POST',
      url: '/github/webhooks/review/extra',
      headers,
      payload: body,
    });
  }

  it('writes log lines for every outcome and none contains a body or signature marker', async () => {
    const { app, lines } = createLoggedApp();
    await driveAllOutcomes(app);
    const port = await listen(app);
    await postChunked(port, '/github/webhooks/review', Buffer.from(BODY_MARKER + 'x'.repeat(100)));
    await sendRaw(port, 'TRACE', '/github/webhooks/review');
    await sendRawBytes(
      port,
      `POST /github/webhooks/review HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Type: application/json\r\nContent-Length: 200\r\nX-Hub-Signature-256: sha256=${SIG_MARKER}\r\n\r\n${BODY_MARKER}`,
    );

    const logged = lines();
    expect(logged).toContain('incoming request');
    expect(logged).toContain('request completed');
    expect(logged).toContain('webhook request rejected');
    expect(logged).not.toContain(BODY_MARKER);
    expect(logged).not.toContain(SIG_MARKER);
    expect(logged).not.toContain(LEGACY_SIG_MARKER);
  });

  it('captures mapped 400 and synthetic 500 without request markers', async () => {
    const { app, lines } = createLoggedApp();
    app.addHook('preHandler', async () => {
      throw new Error('synthetic failure');
    });
    const headers = {
      'content-type': JSON_TYPE,
      'x-hub-signature-256': SIG_MARKER,
      'x-hub-signature': LEGACY_SIG_MARKER,
    };
    const bad = await app.inject({
      method: 'POST',
      url: '/github/webhooks/review',
      headers: { ...headers, 'content-length': '200' },
      payload: BODY_MARKER,
    });
    expect(bad.statusCode).toBe(400);
    const failure = await app.inject({
      method: 'POST',
      url: '/github/webhooks/review',
      headers,
      payload: BODY_MARKER,
    });
    expect(failure.statusCode).toBe(500);
    expect(lines()).toContain('webhook request rejected');
    expect(lines()).toContain('webhook ingress failed');
    expect(lines()).not.toContain(BODY_MARKER);
    expect(lines()).not.toContain(SIG_MARKER);
    expect(lines()).not.toContain(LEGACY_SIG_MARKER);
  });

  it.each([
    [
      'invalid chunk',
      `Transfer-Encoding: chunked\r\n\r\n10\r\n${BODY_MARKER}\r\nZZ\r\n`,
      400,
      'bad_request',
    ],
    [
      'conflicting framing',
      `Content-Length: 16\r\nTransfer-Encoding: chunked\r\n\r\n${BODY_MARKER}`,
      400,
      'bad_request',
    ],
    [
      'oversized headers',
      `X-Padding: ${'x'.repeat(20000)}\r\n\r\n${BODY_MARKER}`,
      431,
      'header_overflow',
    ],
  ])('does not log raw packets for %s', async (_name, framing, status, classification) => {
    const { app, lines } = createLoggedApp();
    const port = await listen(app);
    const response = await sendRawBytes(
      port,
      `POST /github/webhooks/review HTTP/1.1\r\nHost: localhost\r\nContent-Type: application/json\r\nX-Hub-Signature-256: ${SIG_MARKER}\r\nX-Hub-Signature: ${LEGACY_SIG_MARKER}\r\n${framing}`,
    );
    expect(response.startsWith(`HTTP/1.1 ${status} `)).toBe(true);
    const entries = lines()
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(JSON.stringify(entries)).not.toContain('rawPacket');
    const transport = entries.filter((entry) => entry.msg === 'client transport error');
    expect(transport).toHaveLength(1);
    expect(transport[0]?.classification).toBe(classification);
    expect(Object.keys(transport[0] ?? {}).sort()).toEqual(
      ['classification', 'level', 'msg', 'pid', 'hostname', 'time'].sort(),
    );
    const serialized = JSON.stringify(entries);
    for (const marker of [BODY_MARKER, SIG_MARKER, LEGACY_SIG_MARKER]) {
      expect(serialized).not.toContain(marker);
      expect(serialized).not.toContain(Buffer.from(marker).toString('base64'));
      expect(serialized.replace(/\s/g, '')).not.toContain(
        Array.from(Buffer.from(marker)).join(','),
      );
    }
    expect(serialized).not.toContain('rawPacket');
  });

  it('logs rejection events with only the error code and status code', async () => {
    const { app, lines } = createLoggedApp();
    await app.inject({
      method: 'POST',
      url: '/github/webhooks/review',
      headers: { ...json().headers },
      payload: bytesOfLength(CEILING_BYTES + 1),
    });
    const rejected = lines()
      .split('\n')
      .filter((line) => line.includes('"webhook request rejected"'))
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(rejected).toHaveLength(1);
    const allowedKeys = new Set([
      'level',
      'time',
      'pid',
      'hostname',
      'reqId',
      'code',
      'statusCode',
      'msg',
    ]);
    for (const entry of rejected) {
      for (const key of Object.keys(entry)) {
        expect(allowedKeys.has(key)).toBe(true);
      }
      expect(entry).toMatchObject({ statusCode: 413 });
    }
  });
});
