import { createHmac } from 'node:crypto';
import { once } from 'node:events';
import { connect, type Socket } from 'node:net';
import type { AddressInfo } from 'node:net';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { registerWebhookIngress } from '../src/webhook-ingress.js';

const servers: FastifyInstance[] = [];
const sockets: Socket[] = [];
afterEach(async () => {
  for (const socket of sockets.splice(0)) socket.destroy();
  await Promise.all(servers.splice(0).map((server) => server.close()));
});

async function start(deadlineMs = 1000): Promise<{ server: FastifyInstance; port: number }> {
  const server = Fastify({ trustProxy: true });
  registerWebhookIngress(server, {
    secrets: {
      review: { current: 'review-key', previous: 'old-key' },
      planner: { current: 'planner-key', previous: undefined },
    },
    requestBounds: { deadlineMs, capacity: 2, perPeer: 1 },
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

describe('webhook request bounds on real sockets', () => {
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
});
