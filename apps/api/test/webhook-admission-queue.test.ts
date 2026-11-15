import { createHmac } from 'node:crypto';
import { request as httpRequest, type ClientRequest } from 'node:http';
import type { AddressInfo } from 'node:net';
import { performance } from 'node:perf_hooks';
import { setTimeout as delay } from 'node:timers/promises';
import Fastify, { type FastifyInstance, type FastifyRequest } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import type {
  VerifiedWebhookRequest,
  WebhookAcceptanceOutcome,
} from '../src/webhook-acceptance.js';
import { registerWebhookIngress, type WebhookIngressOptions } from '../src/webhook-ingress.js';

const apps: FastifyInstance[] = [];
const clients: ClientRequest[] = [];
afterEach(async () => {
  for (const client of clients.splice(0)) client.destroy();
  await Promise.all(apps.splice(0).map((app) => app.close()));
});
function gate() {
  let open!: () => void;
  const promise = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { promise, open };
}
async function until(predicate: () => boolean): Promise<void> {
  const end = performance.now() + 2000;
  while (!predicate()) {
    if (performance.now() >= end) throw new Error('Transport observation deadline exceeded');
    await delay(2);
  }
}
function hold(signal: AbortSignal | undefined, pending: Promise<void>): Promise<void> {
  if (signal?.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => {
      signal?.removeEventListener('abort', done);
      resolve();
    };
    signal?.addEventListener('abort', done, { once: true });
    void pending.then(done);
  });
}
const queued = { statusCode: 202, outcome: 'queued' } as const;
async function start(
  options: Partial<WebhookIngressOptions> = {},
  behavior?: (request: VerifiedWebhookRequest) => Promise<WebhookAcceptanceOutcome>,
) {
  const app = Fastify();
  apps.push(app);
  const blocker = gate();
  const arrived: string[] = [];
  const parsed: string[] = [];
  const handled: string[] = [];
  const requests = new Map<string, FastifyRequest>();
  let rawActive = 0;
  let rawPeak = 0;
  let handlerActive = 0;
  let handlerPeak = 0;
  app.addHook('onRequest', async (request) => {
    const id = String(request.headers['x-test-id']);
    arrived.push(id);
    requests.set(id, request);
  });
  app.addHook('preParsing', async (request, reply, payload) => {
    parsed.push(String(request.headers['x-test-id']));
    rawActive++;
    rawPeak = Math.max(rawPeak, rawActive);
    let released = false;
    const release = () => {
      if (!released) {
        released = true;
        rawActive--;
      }
    };
    reply.raw.once('finish', release);
    reply.raw.once('close', release);
    return payload;
  });
  registerWebhookIngress(app, {
    secrets: {
      review: { current: 'review-key', previous: undefined },
      planner: { current: 'planner-key', previous: undefined },
    },
    rateLimit: { max: 10000, timeWindowMs: 60000, cacheEntries: 100 },
    requestBounds: { deadlineMs: 4000, capacity: 1, perPeer: 1 },
    admissionQueue: { capacity: 64, perPeer: 64, timeoutMs: 3000 },
    ...options,
    acceptance: async (request) => {
      handled.push(String(request.headers['x-test-id']));
      handlerActive++;
      handlerPeak = Math.max(handlerPeak, handlerActive);
      try {
        if (behavior) return await behavior(request);
        await hold(request.signal, blocker.promise);
        return queued;
      } finally {
        handlerActive--;
      }
    },
  });
  await app.listen({ host: '127.0.0.1', port: 0 });
  const port = (app.server.address() as AddressInfo).port;
  return {
    app,
    port,
    blocker,
    arrived,
    parsed,
    handled,
    requests,
    stats: () => ({ rawActive, rawPeak, handlerActive, handlerPeak }),
  };
}
function send(port: number, id: string, localAddress = '127.0.0.1') {
  const body = Buffer.from(JSON.stringify({ id }));
  let client!: ClientRequest;
  const result = new Promise<{ status: number; body: string }>((resolve) => {
    client = httpRequest(
      {
        host: '127.0.0.1',
        port,
        localAddress,
        method: 'POST',
        path: '/github/webhooks/review',
        agent: false,
        headers: {
          'content-type': 'application/json',
          'content-length': body.length,
          'x-hub-signature-256': `sha256=${createHmac('sha256', 'review-key').update(body).digest('hex')}`,
          'x-test-id': id,
          // Forwarded claims deliberately cannot increase admission budgets.
          'x-forwarded-for': id,
        },
      },
      (response) => {
        let text = '';
        response.on('data', (chunk: Buffer) => {
          text += chunk.toString();
        });
        response.on('end', () => resolve({ status: response.statusCode ?? 0, body: text }));
        response.on('error', () => resolve({ status: 0, body: '' }));
      },
    );
    client.on('error', () => resolve({ status: 0, body: '' }));
    clients.push(client);
    client.end(body);
  });
  return { result, cancel: () => client.destroy() };
}
function block(ms: number) {
  const end = performance.now() + ms;
  while (performance.now() < end) {
    /* Deliberately delay timer callbacks. */
  }
}

describe('optional header-only admission queue on real loopback HTTP (transport proof)', () => {
  it('admits all 40 burst offers while keeping raw parsing and handlers at eight, in eligible FIFO order', async () => {
    const server = await start({ requestBounds: { deadlineMs: 4000, capacity: 8, perPeer: 8 } });
    const offers = Array.from({ length: 40 }, (_, index) => send(server.port, String(index)));
    await until(() => server.arrived.length === 40 && server.handled.length === 8);
    expect(server.parsed).toHaveLength(8);
    for (const id of server.arrived.slice(8)) {
      expect(server.requests.get(id)?.body).toBeUndefined();
      expect(server.requests.get(id)?.raw.readableFlowing).not.toBe(true);
    }
    server.blocker.open();
    const results = await Promise.all(offers.map((offer) => offer.result));
    expect(results.map((result) => result.status)).toEqual(Array(40).fill(202));
    expect(server.parsed).toEqual(server.arrived);
    expect(server.stats()).toMatchObject({
      rawPeak: 8,
      handlerPeak: 8,
      rawActive: 0,
      handlerActive: 0,
    });
  });

  it('rejects a full per-peer wait allowance and full global queue before body parsing', async () => {
    const server = await start({ admissionQueue: { capacity: 2, perPeer: 1, timeoutMs: 2000 } });
    const active = send(server.port, 'active');
    await until(() => server.handled.length === 1);
    const samePeer = send(server.port, 'same-peer');
    await until(() => server.arrived.length === 2);
    const peerRejected = await send(server.port, 'forged-peer').result;
    expect(peerRejected.status).toBe(503);
    const otherPeer = send(server.port, 'other-peer', '127.0.0.2');
    await until(() => server.arrived.length === 4);
    const globalRejected = await send(server.port, 'queue-full', '127.0.0.3').result;
    expect(globalRejected.status).toBe(503);
    expect(JSON.parse(globalRejected.body).error).toBe('webhook_overloaded');
    expect(server.parsed).toEqual(['active']);
    server.blocker.open();
    expect(
      (await Promise.all([active.result, samePeer.result, otherPeer.result])).map(
        (result) => result.status,
      ),
    ).toEqual([202, 202, 202]);
  });

  it('promotes the earliest eligible waiter without allowing a peer-blocked waiter to stall another peer', async () => {
    const gates = new Map<string, ReturnType<typeof gate>>();
    const server = await start(
      { requestBounds: { deadlineMs: 4000, capacity: 2, perPeer: 1 } },
      async (request) => {
        const id = String(request.headers['x-test-id']);
        const pending = gate();
        gates.set(id, pending);
        await hold(request.signal, pending.promise);
        return queued;
      },
    );
    const first = send(server.port, 'first');
    await until(() => gates.has('first'));
    const blocked = send(server.port, 'blocked');
    await until(() => server.arrived.length === 2);
    const eligible = send(server.port, 'eligible', '127.0.0.2');
    await until(() => gates.has('eligible'));
    expect(server.handled).toEqual(['first', 'eligible']);
    gates.get('eligible')!.open();
    expect((await eligible.result).status).toBe(202);
    expect(server.handled).not.toContain('blocked');
    gates.get('first')!.open();
    await until(() => gates.has('blocked'));
    gates.get('blocked')!.open();
    expect(
      (await Promise.all([first.result, blocked.result])).map((result) => result.status),
    ).toEqual([202, 202]);
  });

  it('expires a queued header request with a fixed response and frees its allowance', async () => {
    const server = await start({ admissionQueue: { capacity: 1, perPeer: 1, timeoutMs: 60 } });
    const active = send(server.port, 'active');
    await until(() => server.handled.length === 1);
    const expired = await send(server.port, 'expired').result;
    expect(expired.status).toBe(503);
    expect(JSON.parse(expired.body).error).toBe('webhook_overloaded');
    expect(server.parsed).toEqual(['active']);
    const next = send(server.port, 'next');
    await until(() => server.arrived.length === 3);
    server.blocker.open();
    expect(
      (await Promise.all([active.result, next.result])).map((result) => result.status),
    ).toEqual([202, 202]);
  });

  it('removes a disconnected waiter before admitting its replacement', async () => {
    const server = await start({ admissionQueue: { capacity: 1, perPeer: 1, timeoutMs: 2000 } });
    const active = send(server.port, 'active');
    await until(() => server.handled.length === 1);
    const disconnected = send(server.port, 'disconnected');
    await until(() => server.arrived.length === 2);
    disconnected.cancel();
    await disconnected.result;
    await until(() => server.requests.get('disconnected')!.raw.socket.destroyed);
    const replacement = send(server.port, 'replacement');
    await until(() => server.arrived.length === 3);
    server.blocker.open();
    expect(
      (await Promise.all([active.result, replacement.result])).map((result) => result.status),
    ).toEqual([202, 202]);
    expect(server.handled).not.toContain('disconnected');
  });

  it('cancels waiters and active work on shutdown without promoting another body', async () => {
    const server = await start();
    const active = send(server.port, 'active');
    await until(() => server.handled.length === 1);
    const waiting = send(server.port, 'waiting');
    await until(() => server.arrived.length === 2);
    await server.app.close();
    expect(
      (await Promise.all([active.result, waiting.result])).map((result) => result.status),
    ).toEqual([0, 0]);
    expect(server.handled).toEqual(['active']);
    // Socket close notifications are delivered asynchronously after Fastify's
    // close promise. Observe the actual server-side parser close lifecycle.
    await until(() => server.stats().rawActive === 0);
    expect(server.stats().handlerActive).toBe(0);
  });

  it('shares the absolute deadline across queue waiting and handler work', async () => {
    const first = gate();
    const second = gate();
    const server = await start(
      { requestBounds: { deadlineMs: 500, capacity: 1, perPeer: 1 } },
      async (request) => {
        await hold(
          request.signal,
          request.headers['x-test-id'] === 'active' ? first.promise : second.promise,
        );
        return queued;
      },
    );
    const active = send(server.port, 'active');
    await until(() => server.handled.length === 1);
    const started = performance.now();
    const waiting = send(server.port, 'waiting');
    await until(() => server.arrived.length === 2);
    await delay(300);
    first.open();
    expect((await active.result).status).toBe(202);
    await until(() => server.handled.includes('waiting'));
    // The queued request has only its original deadline left, rather than a
    // fresh 500ms handler budget. Leave its handler held through cancellation.
    expect((await waiting.result).status).toBe(0);
    expect(performance.now() - started).toBeLessThan(750);
    expect(server.stats().handlerActive).toBe(0);
  });

  it('checks an expired absolute deadline before202 even when the event loop delayed its timer', async () => {
    const server = await start(
      { requestBounds: { deadlineMs: 40, capacity: 1, perPeer: 1 } },
      async () => {
        block(80);
        return queued;
      },
    );
    expect((await send(server.port, 'blocked-event-loop').result).status).toBe(0);
  });

  it('rejects an expired waiter before promotion even when its queue timer has not run', async () => {
    const pending = gate();
    const server = await start(
      { admissionQueue: { capacity: 1, perPeer: 1, timeoutMs: 50 } },
      async ({ signal }) => {
        await hold(signal, pending.promise);
        block(100);
        return queued;
      },
    );
    const active = send(server.port, 'active');
    await until(() => server.handled.length === 1);
    const waiting = send(server.port, 'waiting');
    await until(() => server.arrived.length === 2);
    pending.open();
    expect((await active.result).status).toBe(202);
    expect((await waiting.result).status).toBe(503);
    expect(server.handled).toEqual(['active']);
  });

  it('retains the body allowance when a timed-out adapter ignores cancellation', async () => {
    const pending = gate();
    const server = await start(
      {
        requestBounds: { deadlineMs: 120, capacity: 1, perPeer: 1 },
        admissionQueue: { capacity: 1, perPeer: 1, timeoutMs: 50 },
      },
      async () => {
        await pending.promise;
        return queued;
      },
    );
    const active = send(server.port, 'uncooperative');
    await until(() => server.handled.length === 1);
    expect((await active.result).status).toBe(0);
    // Transport cancellation must not release a raw-body/promise still held by
    // the adapter. Subsequent requests can only wait or fail, never parse.
    expect((await send(server.port, 'waiter').result).status).toBe(503);
    expect((await send(server.port, 'another').result).status).toBe(503);
    expect(server.handled).toEqual(['uncooperative']);
    expect(server.parsed).toEqual(['uncooperative']);
    expect(server.stats().handlerPeak).toBe(1);
    pending.open();
    await until(() => server.stats().handlerActive === 0);
    expect((await send(server.port, 'after-settlement').result).status).toBe(202);
  });

  it('keeps the original immediate overload response when the queue is disabled', async () => {
    const options: Partial<WebhookIngressOptions> = {};
    const app = Fastify();
    apps.push(app);
    const pending = gate();
    let entered = false;
    registerWebhookIngress(app, {
      secrets: {
        review: { current: 'review-key', previous: undefined },
        planner: { current: undefined, previous: undefined },
      },
      requestBounds: { deadlineMs: 2000, capacity: 1, perPeer: 1 },
      acceptance: async ({ signal }) => {
        entered = true;
        await hold(signal, pending.promise);
        return queued;
      },
      ...options,
    });
    await app.listen({ host: '127.0.0.1', port: 0 });
    const port = (app.server.address() as AddressInfo).port;
    const active = send(port, 'active');
    await until(() => entered);
    expect((await send(port, 'overload').result).status).toBe(503);
    pending.open();
    expect((await active.result).status).toBe(202);
  });

  it('applies the existing rate limiter before reserving queue capacity', async () => {
    const server = await start({ rateLimit: { max: 1, timeWindowMs: 60000, cacheEntries: 100 } });
    const active = send(server.port, 'active');
    await until(() => server.handled.length === 1);
    expect((await send(server.port, 'rate-limited').result).status).toBe(429);
    expect(server.parsed).toEqual(['active']);
    server.blocker.open();
    expect((await active.result).status).toBe(202);
  });
});
