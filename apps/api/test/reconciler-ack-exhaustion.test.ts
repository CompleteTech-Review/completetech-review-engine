import { createHmac } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  LocalReconcilerOutbox,
  receiveReconcilerDeliveryLocally,
} from '../src/reconciler-local-outbox.js';
import type { ReconcilerEnqueueOncePort } from '../src/reconciler-intake.js';

const KEY = 'synthetic-reconciler-key';
const BODY = Buffer.from('{"action":"project_item_updated"}');
const APP_IDENTITY = 'planner-app';
const DELIVERY_ID = 'delivery-malformed-ack';
const MAX_ATTEMPTS = 3;
const signature = `sha256=${createHmac('sha256', KEY).update(BODY).digest('hex')}`;

async function withOutbox(run: (path: string) => Promise<void>) {
  const directory = await mkdtemp(join(tmpdir(), 'ctr-reconciler-ack-'));
  try {
    await run(join(directory, 'outbox.sqlite'));
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

function input(outbox: LocalReconcilerOutbox, overrides: Record<string, unknown> = {}) {
  return {
    keys: [KEY],
    body: BODY,
    signature,
    appIdentity: APP_IDENTITY,
    deliveryId: DELIVERY_ID,
    outbox,
    limits: { maxAttempts: MAX_ATTEMPTS },
    ...overrides,
  };
}

describe('malformed reconciler enqueue acknowledgments', () => {
  it.each([null, false, '', 'enqueued '])(
    'does not accept malformed acknowledgment %j as a duplicate',
    async (malformed) => {
      await withOutbox(async (path) => {
        const outbox = new LocalReconcilerOutbox(path);
        let calls = 0;
        const port: ReconcilerEnqueueOncePort = {
          async enqueueOnce(app, id, body) {
            calls += 1;
            if (calls === 1) return malformed as never;
            return outbox.enqueueOnce(app, id, body);
          },
        };
        expect(await receiveReconcilerDeliveryLocally(input(outbox, { port }))).toEqual({
          kind: 'enqueued',
          attempts: 2,
        });
        expect(calls).toBe(2);
        outbox.close();
      });
    },
  );

  it('retries an undefined response and accepts a later enqueue acknowledgment', async () => {
    await withOutbox(async (path) => {
      const outbox = new LocalReconcilerOutbox(path);
      const attempts: Array<{ app: string; id: string; body: Buffer }> = [];
      const port: ReconcilerEnqueueOncePort = {
        async enqueueOnce(app, id, body) {
          attempts.push({ app, id, body: Buffer.from(body) });
          if (attempts.length === 1) return undefined as never;
          return outbox.enqueueOnce(app, id, body);
        },
      };
      expect(await receiveReconcilerDeliveryLocally(input(outbox, { port }))).toEqual({
        kind: 'enqueued',
        attempts: 2,
      });
      expect(attempts).toHaveLength(2);
      expect(
        attempts.every(
          ({ app, id, body }) => app === APP_IDENTITY && id === DELIVERY_ID && body.equals(BODY),
        ),
      ).toBe(true);
      expect(outbox.listPending()).toEqual([
        { appIdentity: APP_IDENTITY, deliveryId: DELIVERY_ID, body: BODY },
      ]);
      expect(outbox.listDeadLetters()).toHaveLength(0);
      outbox.close();
    });
  });

  it('retries an invalid response after commit and then observes the scoped duplicate', async () => {
    await withOutbox(async (path) => {
      const outbox = new LocalReconcilerOutbox(path);
      const attempts: Array<{ app: string; id: string; body: Buffer }> = [];
      const port: ReconcilerEnqueueOncePort = {
        async enqueueOnce(app, id, body) {
          attempts.push({ app, id, body: Buffer.from(body) });
          const result = await outbox.enqueueOnce(app, id, body);
          if (attempts.length === 1) return 'unexpected' as never;
          return result;
        },
      };
      expect(await receiveReconcilerDeliveryLocally(input(outbox, { port }))).toEqual({
        kind: 'duplicate',
        attempts: 2,
      });
      expect(attempts).toHaveLength(2);
      expect(
        attempts.every(
          ({ app, id, body }) => app === APP_IDENTITY && id === DELIVERY_ID && body.equals(BODY),
        ),
      ).toBe(true);
      expect(outbox.listPending()).toHaveLength(1);
      expect(outbox.listPending()[0]?.body).toEqual(BODY);
      expect(outbox.listDeadLetters()).toHaveLength(0);
      outbox.close();
    });
  });

  it('dead-letters repeated malformed responses once with the exact bound across reopen', async () => {
    await withOutbox(async (path) => {
      const first = new LocalReconcilerOutbox(path);
      const attempts: Array<{ app: string; id: string; body: Buffer }> = [];
      const port: ReconcilerEnqueueOncePort = {
        async enqueueOnce(app, id, body) {
          attempts.push({ app, id, body: Buffer.from(body) });
          return { accepted: true } as never;
        },
      };
      const args = input(first, { port });
      expect(await receiveReconcilerDeliveryLocally(args)).toEqual({
        kind: 'dead-letter',
        attempts: MAX_ATTEMPTS,
      });
      expect(await receiveReconcilerDeliveryLocally(args)).toEqual({
        kind: 'dead-letter',
        attempts: MAX_ATTEMPTS,
      });
      expect(attempts).toHaveLength(MAX_ATTEMPTS * 2);
      expect(
        attempts.every(
          ({ app, id, body }) => app === APP_IDENTITY && id === DELIVERY_ID && body.equals(BODY),
        ),
      ).toBe(true);
      expect(first.listPending()).toHaveLength(0);
      expect(first.listDeadLetters()).toEqual([
        {
          appIdentity: APP_IDENTITY,
          deliveryId: DELIVERY_ID,
          body: BODY,
          attempts: MAX_ATTEMPTS,
        },
      ]);
      first.close();

      const reopened = new LocalReconcilerOutbox(path);
      expect(reopened.listDeadLetters()).toHaveLength(1);
      expect(reopened.listDeadLetters()[0]?.body).toEqual(BODY);
      expect(reopened.listDeadLetters()[0]?.attempts).toBe(MAX_ATTEMPTS);
      reopened.close();
    });
  });

  it('refuses an invalid signature before enqueue or terminal writes', async () => {
    await withOutbox(async (path) => {
      const outbox = new LocalReconcilerOutbox(path);
      let calls = 0;
      const port: ReconcilerEnqueueOncePort = {
        async enqueueOnce() {
          calls += 1;
          return 'invalid' as never;
        },
      };
      expect(
        await receiveReconcilerDeliveryLocally(input(outbox, { signature: 'sha256=bad', port })),
      ).toEqual({ kind: 'rejected' });
      expect(calls).toBe(0);
      expect(outbox.listPending()).toHaveLength(0);
      expect(outbox.listDeadLetters()).toHaveLength(0);
      outbox.close();
    });
  });
});
