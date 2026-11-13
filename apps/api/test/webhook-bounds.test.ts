import { createHmac } from 'node:crypto';
import { once } from 'node:events';
import { connect, type Socket } from 'node:net';
import type { AddressInfo } from 'node:net';
import { Writable } from 'node:stream';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { registerWebhookIngress, type WebhookIngressOptions } from '../src/webhook-ingress.js';

const servers: FastifyInstance[] = [];
const sockets: Socket[] = [];
afterEach(async () => {
  for (const socket of sockets.splice(0)) socket.destroy();
  await Promise.all(servers.splice(0).map((server) => server.close()));
});

async function start(
  deadlineMs = 1000,
  setup?: (server: FastifyInstance) => void,
  options?: Partial<WebhookIngressOptions>,
  server = Fastify({ trustProxy: true }),
): Promise<{ server: FastifyInstance; port: number }> {
  setup?.(server);
  registerWebhookIngress(server, {
    secrets: {
      review: { current: 'review-key', previous: 'old-key' },
      planner: { current: 'planner-key', previous: undefined },
    },
    requestBounds: { deadlineMs, capacity: 2, perPeer: 1 },
    ...options,
  });
  servers.push(server);
  await server.listen({ host: '127.0.0.1', port: 0 });
  return { server, port: (server.server.address() as AddressInfo).port };
}

async function open(
  port: number,
  path: string,
  localAddress = '127.0.0.1',
  headers = '',
): Promise<Socket> {
  const socket = connect({ port, host: '127.0.0.1', localAddress });
  sockets.push(socket);
  socket.on('error', () => {});
  await once(socket, 'connect');
  socket.write(
    `POST /github/webhooks/${path} HTTP/1.1\r\nHost: localhost\r\nContent-Type: application/json\r\nTransfer-Encoding: chunked\r\n${headers}\r\n1\r\na\r\n`,
  );
  return socket;
}

async function read(socket: Socket): Promise<string> {
  let result = '';
  socket.on('data', (chunk: Buffer) => {
    result += chunk.toString();
  });
  await once(socket, 'close');
  return result;
}

async function raw(port: number, bytes: string, localAddress = '127.0.0.1'): Promise<Socket> {
  const socket = connect({ port, host: '127.0.0.1', localAddress });
  sockets.push(socket);
  socket.on('error', () => {});
  await once(socket, 'connect');
  socket.write(bytes);
  return socket;
}

const completeRequest =
  'POST /github/webhooks/review HTTP/1.1\r\nHost: localhost\r\nContent-Type: application/json\r\nContent-Length: 1\r\nConnection: close\r\n\r\na';

describe('webhook request bounds on real sockets', () => {
  it('closes an oversized declared body before it arrives and releases its slot', async () => {
    const { port } = await start(5000, undefined, {
      requestBounds: { deadlineMs: 5000, capacity: 1, perPeer: 1 },
    });
    const oversized = await raw(
      port,
      'POST /github/webhooks/review HTTP/1.1\r\nHost: localhost\r\nContent-Type: application/json\r\nContent-Length: 25000001\r\n\r\na',
    );
    let timeout: ReturnType<typeof setTimeout> | undefined;
    const result = await Promise.race([
      read(oversized),
      new Promise<string>((resolve) => {
        timeout = setTimeout(() => resolve('socket remained open'), 500);
      }),
    ]).finally(() => clearTimeout(timeout));
    expect(result).toContain('413 Payload Too Large');
    const next = await raw(port, completeRequest);
    expect(await read(next)).toContain('401 Unauthorized');
  });

  it('runs the rate limiter before reserving a slot, even while a 429 is being sent', async () => {
    let release!: () => void;
    let entered!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const waiting = new Promise<void>((resolve) => (entered = resolve));
    const { port } = await start(
      5000,
      (server) => {
        server.addHook('onSend', async (_request, reply, payload) => {
          if (reply.statusCode === 429) {
            entered();
            await gate;
          }
          return payload;
        });
      },
      {
        requestBounds: { deadlineMs: 5000, capacity: 1, perPeer: 1 },
        rateLimit: { max: 1, timeWindowMs: 60_000, cacheEntries: 100 },
      },
    );
    const first = await raw(port, completeRequest);
    expect(await read(first)).toContain('401 Unauthorized');
    const limited = await raw(port, completeRequest);
    const limitedResponse = read(limited);
    await waiting;
    try {
      const other = await raw(port, completeRequest, '127.0.0.2');
      expect(await read(other)).toContain('401 Unauthorized');
    } finally {
      release();
    }
    expect(await limitedResponse).toContain('429 Too Many Requests');
  });

  it('stops the hook chain on overload with asynchronous onSend', async () => {
    let parsed = 0;
    let logs = '';
    const stream = new Writable({
      write(chunk: Buffer, _encoding, callback) {
        logs += chunk.toString();
        callback();
      },
    });
    const { port } = await start(
      5000,
      (server) => {
        server.addHook('onSend', async (_request, _reply, payload) => {
          await new Promise((resolve) => setTimeout(resolve, 20));
          return payload;
        });
        server.addHook('preParsing', async (_request, _reply, payload) => {
          parsed++;
          return payload;
        });
      },
      undefined,
      Fastify({ logger: { level: 'warn', stream } }),
    );
    const held = await open(port, 'review');
    const rejected = await raw(
      port,
      'POST /github/webhooks/review HTTP/1.1\r\nHost: localhost\r\nContent-Type: text/plain\r\nContent-Length: 1\r\nConnection: close\r\n\r\na',
    );
    const response = await read(rejected);
    expect(response).toContain('503 Service Unavailable');
    expect(response).toContain('webhook_overloaded');
    expect(response).not.toContain('unsupported_media_type');
    expect(parsed).toBe(1);
    held.destroy();
    await once(held, 'close');
    const invalid = await raw(
      port,
      'POST /github/webhooks/review HTTP/1.1\r\nHost: localhost\r\nContent-Type: text/plain\r\nContent-Length: 1\r\nConnection: close\r\n\r\na',
    );
    expect(await read(invalid)).toContain('415 Unsupported Media Type');
    expect(parsed).toBe(1);
    expect(logs).not.toContain('FST_ERR_REP_ALREADY_SENT');
  });
  it('limits each connection peer and total capacity without trusting forwarded addresses, then recovers after abort', async () => {
    const { port } = await start();
    const first = await open(port, 'review');
    const rejected = await open(port, 'planner', '127.0.0.1', 'X-Forwarded-For: 203.0.113.9\r\n');
    expect(await read(rejected)).toContain('503 Service Unavailable');
    const second = await open(port, 'planner', '127.0.0.2');
    const full = await open(port, 'review', '127.0.0.3');
    expect(await read(full)).toContain('503 Service Unavailable');
    first.destroy();
    await once(first, 'close');
    // A valid signature using the previous key still reaches the fail-closed handler.
    const signature = createHmac('sha256', 'old-key').update('a').digest('hex');
    const recovered = await open(
      port,
      'review',
      '127.0.0.1',
      `X-Hub-Signature-256: sha256=${signature}\r\nConnection: close\r\n`,
    );
    recovered.write('0\r\n\r\n');
    expect(await read(recovered)).toContain('webhook_unavailable');
    second.destroy();
  });

  it('closes a stalled body by its deadline and frees its peer slot', async () => {
    const { port } = await start(200);
    const stalled = await open(port, 'planner');
    await read(stalled);
    const signature = createHmac('sha256', 'planner-key').update('a').digest('hex');
    const next = await open(
      port,
      'planner',
      '127.0.0.1',
      `X-Hub-Signature-256: sha256=${signature}\r\nConnection: close\r\n`,
    );
    next.write('0\r\n\r\n');
    expect(await read(next)).toContain('webhook_unavailable');
  });

  it('frees a slot after a malformed chunk and accepts a subsequent request', async () => {
    const { port } = await start();
    const broken = await open(port, 'review');
    broken.write('not-a-chunk\r\n');
    expect(await read(broken)).toContain('400 Bad Request');
    const signature = createHmac('sha256', 'review-key').update('a').digest('hex');
    const next = await open(
      port,
      'review',
      '127.0.0.1',
      `X-Hub-Signature-256: sha256=${signature}\r\nConnection: close\r\n`,
    );
    next.write('0\r\n\r\n');
    expect(await read(next)).toContain('webhook_unavailable');
  });

  it('closes an admitted open socket during shutdown', async () => {
    const { server, port } = await start(10_000);
    const socket = await open(port, 'review');
    // Wait until the server has received the request before starting shutdown.
    await new Promise((resolve) => setTimeout(resolve, 50));
    const closed = once(socket, 'close');
    await server.close();
    await closed;
  });

  it('records fixed bounded reasons without request data', async () => {
    let logs = '';
    const stream = new Writable({
      write(chunk: Buffer, _encoding, callback) {
        logs += chunk.toString();
        callback();
      },
    });
    const server = Fastify({ logger: { level: 'warn', stream }, trustProxy: true });
    const boundedRecords = (): Record<string, unknown>[] =>
      logs
        .trim()
        .split('\n')
        .filter(Boolean)
        .map((line: string) => JSON.parse(line) as Record<string, unknown>)
        .filter((record) => record.msg === 'webhook request bounded');
    const { port } = await start(400, undefined, undefined, server);
    const first = await open(
      port,
      'review?private-marker',
      '127.0.0.1',
      'X-Hub-Signature-256: signature-marker\r\n',
    );
    first.write('b\r\nbody-marker\r\n');
    const peer = await open(port, 'review', '127.0.0.1');
    expect(await read(peer)).toContain('webhook_overloaded');
    expect(boundedRecords().map((record) => record.reason)).toEqual(['peer']);
    const second = await open(port, 'planner', '127.0.0.2');
    const secondClosed = read(second);
    const full = await open(port, 'review', '127.0.0.3');
    expect(await read(full)).toContain('webhook_overloaded');
    expect(boundedRecords().map((record) => record.reason)).toEqual(['peer', 'capacity']);
    await Promise.all([read(first), secondClosed]);
    expect(boundedRecords().map((record) => record.reason)).toEqual([
      'peer',
      'capacity',
      'deadline',
      'deadline',
    ]);
    const shutdown = await open(port, 'review');
    await new Promise((resolve) => setTimeout(resolve, 50));
    const closed = read(shutdown);
    await server.close();
    await closed;
    const bounded = boundedRecords();
    expect(bounded.map((record) => record.reason)).toEqual([
      'peer',
      'capacity',
      'deadline',
      'deadline',
      'shutdown',
    ]);
    const diagnostic = JSON.stringify(bounded);
    for (const marker of [
      'private-marker',
      'signature-marker',
      'body-marker',
      '127.0.0.',
      'review-key',
    ]) {
      expect(diagnostic).not.toContain(marker);
    }
  });
});

describe('bounds options', () => {
  it.each([
    { deadlineMs: 100, capacity: 0, perPeer: 1 },
    { deadlineMs: 2 ** 31, capacity: 1, perPeer: 1 },
  ])('rejects invalid bounds %o', (requestBounds) => {
    const server = Fastify();
    servers.push(server);
    expect(() =>
      registerWebhookIngress(server, {
        secrets: {
          review: { current: undefined, previous: undefined },
          planner: { current: undefined, previous: undefined },
        },
        requestBounds,
      }),
    ).toThrow('Invalid webhook request bounds');
  });
});
