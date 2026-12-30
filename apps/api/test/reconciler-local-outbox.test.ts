import { createHmac } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  LocalReconcilerOutbox,
  ReconcilerPersistenceError,
  receiveReconcilerDeliveryLocally,
} from '../src/reconciler-local-outbox.js';
import type { ReconcilerEnqueueOncePort } from '../src/reconciler-intake.js';

const KEY = 'synthetic-reconciler-key';
const BODY = Buffer.from('{"action":"project_item_updated"}');
const signature = (body = BODY) => `sha256=${createHmac('sha256', KEY).update(body).digest('hex')}`;

async function withOutbox(run: (path: string) => Promise<void>) {
  const directory = await mkdtemp(join(tmpdir(), 'ctr-reconciler-outbox-'));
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
    signature: signature(),
    appIdentity: 'planner-app',
    deliveryId: 'delivery-1',
    outbox,
    limits: { maxAttempts: 3 },
    ...overrides,
  };
}

describe('local reconciler SQLite outbox', () => {
  it('persists one intent per app and delivery across reopen and lost acknowledgement', async () => {
    await withOutbox(async (path) => {
      const first = new LocalReconcilerOutbox(path);
      const result = await receiveReconcilerDeliveryLocally(
        input(first, {
          port: {
            async enqueueOnce(
              app: string,
              id: string,
              body: Buffer,
            ): ReturnType<ReconcilerEnqueueOncePort['enqueueOnce']> {
              const stored = await first.enqueueOnce(app, id, body);
              if (stored === 'enqueued') throw new Error('acknowledgement lost after commit');
              return stored;
            },
          },
        }),
      );
      expect(result).toEqual({ kind: 'duplicate', attempts: 2 });
      first.close();

      const reopened = new LocalReconcilerOutbox(path);
      expect(await receiveReconcilerDeliveryLocally(input(reopened))).toEqual({
        kind: 'duplicate',
        attempts: 1,
      });
      expect(reopened.listPending()).toHaveLength(1);
      expect(reopened.listPending()[0]?.body).toEqual(BODY);
      expect(
        await receiveReconcilerDeliveryLocally(
          input(reopened, {
            appIdentity: 'other-planner-app',
          }),
        ),
      ).toEqual({ kind: 'enqueued', attempts: 1 });
      expect(reopened.listPending()).toHaveLength(2);
      reopened.close();
    });
  });

  it('rejects invalid signatures without creating rows', async () => {
    await withOutbox(async (path) => {
      const outbox = new LocalReconcilerOutbox(path);
      expect(
        await receiveReconcilerDeliveryLocally(input(outbox, { signature: 'sha256=bad' })),
      ).toEqual({ kind: 'rejected' });
      expect(outbox.listPending()).toHaveLength(0);
      expect(outbox.listDeadLetters()).toHaveLength(0);
      outbox.close();
    });
  });

  it('records retry exhaustion once, including repeated terminal delivery', async () => {
    await withOutbox(async (path) => {
      const outbox = new LocalReconcilerOutbox(path);
      const failingPort = {
        async enqueueOnce() {
          throw new Error('queue unavailable');
        },
      };
      const args = input(outbox, { port: failingPort });
      expect(await receiveReconcilerDeliveryLocally(args)).toEqual({
        kind: 'dead-letter',
        attempts: 3,
      });
      expect(await receiveReconcilerDeliveryLocally(args)).toEqual({
        kind: 'dead-letter',
        attempts: 3,
      });
      expect(outbox.listPending()).toHaveLength(0);
      expect(outbox.listDeadLetters()).toHaveLength(1);
      outbox.close();
    });
  });

  it('surfaces persistence failures explicitly', async () => {
    await withOutbox(async (path) => {
      const outbox = new LocalReconcilerOutbox(path);
      outbox.close();
      await expect(receiveReconcilerDeliveryLocally(input(outbox))).rejects.toBeInstanceOf(
        ReconcilerPersistenceError,
      );
    });
  });
});
