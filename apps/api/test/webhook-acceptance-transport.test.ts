import { createHmac } from 'node:crypto';
import { once } from 'node:events';
import { connect } from 'node:net';
import type { AddressInfo } from 'node:net';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createWebhookAcceptance,
  type VerifiedWebhookRequest,
  type WebhookAcceptanceOutcome,
} from '../src/webhook-acceptance.js';
import { registerWebhookIngress } from '../src/webhook-ingress.js';

const apps: FastifyInstance[] = [];
afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
});
const rawBody = Buffer.from('{"installation":{"id":1}}');
const sign = (key: string) => `sha256=${createHmac('sha256', key).update(rawBody).digest('hex')}`;
function appWith(
  acceptance: (request: VerifiedWebhookRequest) => Promise<WebhookAcceptanceOutcome>,
  deadlineMs = 2000,
  app = Fastify(),
) {
  apps.push(app);
  registerWebhookIngress(app, {
    secrets: {
      review: { current: 'review-current', previous: 'review-previous' },
      planner: { current: 'planner-current', previous: undefined },
    },
    acceptance,
    requestBounds: { deadlineMs, capacity: 2, perPeer: 2 },
  });
  return app;
}

describe('verified acceptance transport seam', () => {
  it('contains an unexpected adapter exception without logging provider/body values', async () => {
    const marker = 'secret-provider-body-credential-marker';
    const lines: string[] = [];
    const app = appWith(
      async () => {
        throw new Error(marker);
      },
      2000,
      Fastify({
        logger: {
          level: 'trace',
          stream: {
            write: (line: string) => {
              lines.push(line);
            },
          },
        },
      }),
    );
    const response = await app.inject({
      method: 'POST',
      url: '/github/webhooks/review',
      headers: {
        'content-type': 'application/json',
        'x-hub-signature-256': sign('review-current'),
      },
      payload: rawBody,
    });
    expect(response.statusCode).toBe(503);
    expect(response.json()).toEqual({
      error: 'webhook_unavailable',
      message: 'Webhook acceptance is not available yet',
    });
    expect(lines.join('')).not.toContain(marker);
    expect(lines.join('')).toContain('acceptance_unavailable');
  });

  it.each([
    ['review-current', 'current'],
    ['review-previous', 'previous'],
  ] as const)('passes only the verifier-derived %s generation', async (key, generation) => {
    const accept = vi.fn(
      async (_request: VerifiedWebhookRequest) => ({ statusCode: 202, outcome: 'queued' }) as const,
    );
    const app = appWith(accept);
    const response = await app.inject({
      method: 'POST',
      url: '/github/webhooks/review',
      headers: {
        'content-type': 'application/json',
        'x-hub-signature-256': sign(key),
        'x-webhook-key-generation': 'attacker',
      },
      payload: rawBody,
    });
    expect(response.statusCode).toBe(202);
    expect(accept.mock.calls[0]?.[0]).toMatchObject({
      app: 'review',
      rawBody,
      keyGeneration: generation,
    });
    expect(accept.mock.calls[0]?.[0].signal?.aborted).toBe(false);
  });

  it('never calls acceptance on cross-app or malformed signatures', async () => {
    const accept = vi.fn(
      async (_request: VerifiedWebhookRequest) => ({ statusCode: 202, outcome: 'queued' }) as const,
    );
    const app = appWith(accept);
    for (const signature of [sign('planner-current'), 'malformed']) {
      expect(
        (
          await app.inject({
            method: 'POST',
            url: '/github/webhooks/review',
            headers: { 'content-type': 'application/json', 'x-hub-signature-256': signature },
            payload: rawBody,
          })
        ).statusCode,
      ).toBe(401);
    }
    expect(accept).not.toHaveBeenCalled();
  });

  it('does not queue a valid signed installation.created for an already-known installation', async () => {
    const accept = vi.fn(
      async () =>
        ({
          kind: 'ready',
          referenceId: '662ec59f-150a-4dd9-8c7f-f449d7121de9',
          queued: false,
        }) as const,
    );
    const dispatch = vi.fn(async () => true);
    const app = appWith(
      createWebhookAcceptance({
        appIds: { review: '7001', planner: '7002' },
        store: { accept },
        dispatch,
      }),
    );
    const body = Buffer.from(JSON.stringify({ action: 'created', installation: { id: 1 } }));
    const response = await app.inject({
      method: 'POST',
      url: '/github/webhooks/review',
      headers: {
        'content-type': 'application/json',
        'x-github-event': 'installation',
        'x-github-delivery': 'd1bc270b-298a-4d86-9715-a67209eacde7',
        'x-hub-signature-256': `sha256=${createHmac('sha256', 'review-current').update(body).digest('hex')}`,
      },
      payload: body,
    });
    expect(response.statusCode).toBe(503);
    expect(response.json()).toEqual({
      error: 'webhook_unavailable',
      message: 'Webhook acceptance is not available yet',
    });
    expect(accept).not.toHaveBeenCalled();
    expect(dispatch).not.toHaveBeenCalled();
  });

  it.each(['disconnect', 'deadline', 'shutdown'] as const)(
    'aborts actual pending work on %s',
    async (reason) => {
      let entered!: () => void;
      const waiting = new Promise<void>((resolve) => {
        entered = resolve;
      });
      let aborted!: () => void;
      const cancellation = new Promise<void>((resolve) => {
        aborted = resolve;
      });
      const app = appWith(
        async ({ signal }) => {
          entered();
          await new Promise<void>((resolve) => {
            signal!.addEventListener(
              'abort',
              () => {
                aborted();
                resolve();
              },
              { once: true },
            );
          });
          return { statusCode: 202, outcome: 'queued' };
        },
        reason === 'deadline' ? 150 : 5000,
      );
      await app.listen({ host: '127.0.0.1', port: 0 });
      const port = (app.server.address() as AddressInfo).port;
      const socket = connect({ host: '127.0.0.1', port });
      socket.on('error', () => {});
      try {
        await once(socket, 'connect');
        socket.write(
          `POST /github/webhooks/review HTTP/1.1\r\nHost: localhost\r\nContent-Type: application/json\r\nContent-Length: ${rawBody.length}\r\nX-Hub-Signature-256: ${sign('review-current')}\r\n\r\n`,
        );
        socket.write(rawBody);
        await waiting;
        let closing: Promise<void> | undefined;
        if (reason === 'disconnect') socket.destroy();
        if (reason === 'shutdown') closing = app.close();
        await cancellation;
        await closing;
      } finally {
        socket.destroy();
      }
    },
  );
});
