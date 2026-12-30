import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { drainLocalReconcilerOutbox } from '../src/reconciler-local-drain.js';
import {
  LocalReconcilerOutbox,
  receiveReconcilerDeliveryLocally,
} from '../src/reconciler-local-outbox.js';
import type { ReconcilerEnqueueOncePort } from '../src/reconciler-intake.js';

const BODY = Buffer.from('{"action":"updated","raw":"\u0000bytes"}');
const KEY = 'synthetic-drain-key';

async function withOutbox(run: (path: string) => Promise<void>) {
  const directory = await mkdtemp(join(tmpdir(), 'ctr-reconciler-drain-'));
  try {
    await run(join(directory, 'outbox.sqlite'));
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

async function seed(
  outbox: LocalReconcilerOutbox,
  appIdentity = 'planner-app',
  deliveryId = 'same-id',
) {
  await receiveReconcilerDeliveryLocally({
    keys: [KEY],
    body: BODY,
    signature: `sha256=${createHmac('sha256', KEY).update(BODY).digest('hex')}`,
    appIdentity,
    deliveryId,
    outbox,
    limits: { maxAttempts: 1 },
  });
}

const accepted: ReconcilerEnqueueOncePort = {
  async enqueueOnce() {
    return 'enqueued';
  },
};

describe('local reconciler outbox drain', () => {
  it('persists retry progress across reopen and retries a lost acknowledgment with the same identity', async () => {
    await withOutbox(async (path) => {
      const first = new LocalReconcilerOutbox(path);
      await seed(first);
      const identities: unknown[][] = [];
      expect(
        await drainLocalReconcilerOutbox({
          outbox: first,
          limit: 1,
          maxAttempts: 3,
          destination: {
            async enqueueOnce(app, id, body) {
              identities.push([app, id, Buffer.from(body)]);
              throw new Error('ack lost');
            },
          },
        }),
      ).toEqual({ examined: 1, delivered: 0, retried: 1, deadLettered: 0 });
      first.close();

      const reopened = new LocalReconcilerOutbox(path);
      expect(
        await drainLocalReconcilerOutbox({
          outbox: reopened,
          limit: 1,
          maxAttempts: 3,
          destination: accepted,
        }),
      ).toEqual({ examined: 1, delivered: 1, retried: 0, deadLettered: 0 });
      expect(identities[0]?.slice(0, 2)).toEqual(['planner-app', 'same-id']);
      expect(identities[0]?.[2]).toEqual(BODY);
      expect(reopened.listPending()).toHaveLength(0);
      reopened.close();
    });
  });

  it('allows only one concurrent drainer to claim a row', async () => {
    await withOutbox(async (path) => {
      const first = new LocalReconcilerOutbox(path);
      const second = new LocalReconcilerOutbox(path);
      await seed(first);
      let release!: () => void;
      let started!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const entered = new Promise<void>((resolve) => {
        started = resolve;
      });
      const draining = drainLocalReconcilerOutbox({
        outbox: first,
        limit: 1,
        maxAttempts: 2,
        destination: {
          async enqueueOnce() {
            started();
            await gate;
            return 'enqueued';
          },
        },
      });
      await entered;
      expect(
        await drainLocalReconcilerOutbox({
          outbox: second,
          limit: 1,
          maxAttempts: 2,
          destination: accepted,
        }),
      ).toEqual({ examined: 0, delivered: 0, retried: 0, deadLettered: 0 });
      release();
      expect((await draining).delivered).toBe(1);
      first.close();
      second.close();
    });
  });

  it('retains completion dedupe and isolates equal IDs across apps', async () => {
    await withOutbox(async (path) => {
      const outbox = new LocalReconcilerOutbox(path);
      await seed(outbox);
      await seed(outbox, 'other-app');
      const seen: string[] = [];
      expect(
        await drainLocalReconcilerOutbox({
          outbox,
          limit: 2,
          maxAttempts: 2,
          destination: {
            async enqueueOnce(app, id) {
              seen.push(`${app}:${id}`);
              return 'enqueued';
            },
          },
        }),
      ).toEqual({ examined: 2, delivered: 2, retried: 0, deadLettered: 0 });
      expect(await outbox.enqueueOnce('planner-app', 'same-id', Buffer.from('redelivery'))).toBe(
        'duplicate',
      );
      expect(outbox.listPending()).toHaveLength(0);
      expect(seen.sort()).toEqual(['other-app:same-id', 'planner-app:same-id']);
      outbox.close();
    });
  });

  it('atomically records terminal exhaustion and preserves dead letter bytes', async () => {
    await withOutbox(async (path) => {
      const outbox = new LocalReconcilerOutbox(path);
      await seed(outbox);
      const fail: ReconcilerEnqueueOncePort = {
        async enqueueOnce() {
          throw new Error('offline');
        },
      };
      expect(
        await drainLocalReconcilerOutbox({ outbox, limit: 1, maxAttempts: 2, destination: fail }),
      ).toEqual({ examined: 1, delivered: 0, retried: 1, deadLettered: 0 });
      expect(
        await drainLocalReconcilerOutbox({ outbox, limit: 1, maxAttempts: 2, destination: fail }),
      ).toEqual({ examined: 1, delivered: 0, retried: 0, deadLettered: 1 });
      expect(outbox.listDeadLetters()).toEqual([
        { appIdentity: 'planner-app', deliveryId: 'same-id', body: BODY, attempts: 2 },
      ]);
      expect(outbox.listPending()).toHaveLength(0);
      outbox.close();
    });
  });
});
import { createHmac } from 'node:crypto';
