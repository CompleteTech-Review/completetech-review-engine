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
const WRONG_KEY = 'synthetic-other-key';
const APP_A = 'planner-app-a';
const APP_B = 'planner-app-b';
const DELIVERY_ID = 'delivery-concurrent-1';
const BODY_A = Buffer.from('{"action":"project_item_updated","app":"a"}');
const BODY_B = Buffer.from('{"action":"project_item_updated","app":"b"}');
const MAX_ATTEMPTS = 3;

const sign = (body: Buffer, key = KEY) =>
  `sha256=${createHmac('sha256', key).update(body).digest('hex')}`;

interface Deferred<T = void> {
  readonly promise: Promise<T>;
  resolve(value: T): void;
}

function deferred<T = void>(): Deferred<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

interface OutboxSession {
  readonly path: string;
  open(): LocalReconcilerOutbox;
  close(handle: LocalReconcilerOutbox): void;
}

async function withOutboxes(run: (session: OutboxSession) => Promise<void>) {
  const directory = await mkdtemp(join(tmpdir(), 'ctr-reconciler-concurrent-'));
  const path = join(directory, 'outbox.sqlite');
  const openHandles = new Set<LocalReconcilerOutbox>();
  const session: OutboxSession = {
    path,
    open() {
      const handle = new LocalReconcilerOutbox(path);
      openHandles.add(handle);
      return handle;
    },
    close(handle) {
      if (openHandles.delete(handle)) {
        handle.close();
      }
    },
  };
  try {
    await run(session);
  } finally {
    for (const handle of openHandles) {
      try {
        handle.close();
      } catch {
        // Best-effort cleanup when a handle fails or was already closed.
      }
    }
    openHandles.clear();
    await rm(directory, { recursive: true, force: true });
  }
}

function deliveryInput(outbox: LocalReconcilerOutbox, overrides: Record<string, unknown> = {}) {
  return {
    keys: [KEY],
    body: BODY_A,
    signature: sign(BODY_A),
    appIdentity: APP_A,
    deliveryId: DELIVERY_ID,
    outbox,
    limits: { maxAttempts: MAX_ATTEMPTS },
    ...overrides,
  };
}

function createPausedLostAckPort(
  outbox: LocalReconcilerOutbox,
  inserted: Deferred,
  release: Deferred,
) {
  const calls: Array<{ app: string; id: string; body: Buffer }> = [];
  const port: ReconcilerEnqueueOncePort = {
    async enqueueOnce(app, id, body) {
      calls.push({ app, id, body: Buffer.from(body) });
      const result = await outbox.enqueueOnce(app, id, body);
      if (calls.length === 1) {
        inserted.resolve();
        await release.promise;
        throw new Error('acknowledgement lost after insert');
      }
      return result;
    },
  };
  return { port, calls };
}

function createSpyPort(outbox: LocalReconcilerOutbox) {
  const calls: Array<{ app: string; id: string; body: Buffer }> = [];
  const port: ReconcilerEnqueueOncePort = {
    async enqueueOnce(app, id, body) {
      calls.push({ app, id, body: Buffer.from(body) });
      return outbox.enqueueOnce(app, id, body);
    },
  };
  return { port, calls };
}

describe('concurrent local reconciler SQLite outbox delivery', () => {
  it('deduplicates across two handles when the first pauses after insert and loses its ack', async () => {
    await withOutboxes(async (session) => {
      const first = session.open();
      const second = session.open();
      const inserted = deferred();
      const release = deferred();

      const firstPort = createPausedLostAckPort(first, inserted, release);
      const secondPort = createSpyPort(second);
      const invalidPort = createSpyPort(second);

      const firstDelivery = receiveReconcilerDeliveryLocally(
        deliveryInput(first, { port: firstPort.port }),
      );
      await inserted.promise;

      // Invalid signature while the valid delivery is paused must not touch the port or tables.
      expect(
        await receiveReconcilerDeliveryLocally(
          deliveryInput(second, { signature: 'sha256=bad', port: invalidPort.port }),
        ),
      ).toEqual({ kind: 'rejected' });
      expect(invalidPort.calls).toHaveLength(0);

      // Second handle delivers the same event before the first handle acknowledges.
      expect(
        await receiveReconcilerDeliveryLocally(deliveryInput(second, { port: secondPort.port })),
      ).toEqual({ kind: 'duplicate', attempts: 1 });
      expect(second.listPending()).toEqual([
        { appIdentity: APP_A, deliveryId: DELIVERY_ID, body: BODY_A },
      ]);
      expect(second.listDeadLetters()).toHaveLength(0);

      // First handle wakes up, loses its acknowledgement, and retries into duplicate confirmation.
      release.resolve();
      expect(await firstDelivery).toEqual({ kind: 'duplicate', attempts: 2 });

      expect(firstPort.calls).toHaveLength(2);
      expect(secondPort.calls).toHaveLength(1);
      expect(first.listPending()).toEqual([
        { appIdentity: APP_A, deliveryId: DELIVERY_ID, body: BODY_A },
      ]);
      expect(first.listDeadLetters()).toHaveLength(0);

      session.close(first);
      session.close(second);

      const reopened = session.open();
      expect(reopened.listPending()).toEqual([
        { appIdentity: APP_A, deliveryId: DELIVERY_ID, body: BODY_A },
      ]);
      expect(reopened.listDeadLetters()).toHaveLength(0);
      session.close(reopened);
    });
  });

  it('deduplicates when the winning handle is reversed', async () => {
    await withOutboxes(async (session) => {
      const first = session.open();
      const second = session.open();
      const inserted = deferred();
      const release = deferred();

      const secondPort = createPausedLostAckPort(second, inserted, release);
      const firstPort = createSpyPort(first);
      const invalidPort = createSpyPort(first);

      const secondDelivery = receiveReconcilerDeliveryLocally(
        deliveryInput(second, { port: secondPort.port }),
      );
      await inserted.promise;

      expect(
        await receiveReconcilerDeliveryLocally(
          deliveryInput(first, {
            signature: sign(BODY_A, WRONG_KEY),
            port: invalidPort.port,
          }),
        ),
      ).toEqual({ kind: 'rejected' });
      expect(invalidPort.calls).toHaveLength(0);

      expect(
        await receiveReconcilerDeliveryLocally(deliveryInput(first, { port: firstPort.port })),
      ).toEqual({ kind: 'duplicate', attempts: 1 });

      release.resolve();
      expect(await secondDelivery).toEqual({ kind: 'duplicate', attempts: 2 });

      expect(secondPort.calls).toHaveLength(2);
      expect(firstPort.calls).toHaveLength(1);
      expect(second.listPending()).toEqual([
        { appIdentity: APP_A, deliveryId: DELIVERY_ID, body: BODY_A },
      ]);
      expect(second.listDeadLetters()).toHaveLength(0);

      session.close(first);
      session.close(second);

      const reopened = session.open();
      expect(reopened.listPending()).toEqual([
        { appIdentity: APP_A, deliveryId: DELIVERY_ID, body: BODY_A },
      ]);
      expect(reopened.listDeadLetters()).toHaveLength(0);
      session.close(reopened);
    });
  });

  it('isolates another app reusing the same delivery ID while the first delivery is pending', async () => {
    await withOutboxes(async (session) => {
      const first = session.open();
      const second = session.open();
      const inserted = deferred();
      const release = deferred();

      const appAPausedPort = createPausedLostAckPort(first, inserted, release);
      const appBPort = createSpyPort(second);
      const appADupPort = createSpyPort(second);
      const appBDupPort = createSpyPort(first);
      const invalidPort = createSpyPort(second);

      const appADelivery = receiveReconcilerDeliveryLocally(
        deliveryInput(first, {
          appIdentity: APP_A,
          body: BODY_A,
          signature: sign(BODY_A),
          port: appAPausedPort.port,
        }),
      );
      await inserted.promise;

      // Invalid signatures for both apps must be rejected with zero port calls.
      expect(
        await receiveReconcilerDeliveryLocally(
          deliveryInput(second, {
            appIdentity: APP_A,
            body: BODY_A,
            signature: 'sha256=bad',
            port: invalidPort.port,
          }),
        ),
      ).toEqual({ kind: 'rejected' });
      expect(
        await receiveReconcilerDeliveryLocally(
          deliveryInput(second, {
            appIdentity: APP_B,
            body: BODY_B,
            signature: sign(BODY_A),
            port: invalidPort.port,
          }),
        ),
      ).toEqual({ kind: 'rejected' });
      expect(invalidPort.calls).toHaveLength(0);

      // Same delivery ID for a different app enqueues independently.
      expect(
        await receiveReconcilerDeliveryLocally(
          deliveryInput(second, {
            appIdentity: APP_B,
            body: BODY_B,
            signature: sign(BODY_B),
            port: appBPort.port,
          }),
        ),
      ).toEqual({ kind: 'enqueued', attempts: 1 });

      // Duplicate deliveries for both apps confirm existing rows without overwriting bytes.
      expect(
        await receiveReconcilerDeliveryLocally(
          deliveryInput(second, {
            appIdentity: APP_A,
            body: BODY_A,
            signature: sign(BODY_A),
            port: appADupPort.port,
          }),
        ),
      ).toEqual({ kind: 'duplicate', attempts: 1 });
      expect(
        await receiveReconcilerDeliveryLocally(
          deliveryInput(first, {
            appIdentity: APP_B,
            body: BODY_B,
            signature: sign(BODY_B),
            port: appBDupPort.port,
          }),
        ),
      ).toEqual({ kind: 'duplicate', attempts: 1 });

      release.resolve();
      expect(await appADelivery).toEqual({ kind: 'duplicate', attempts: 2 });

      expect(appAPausedPort.calls).toHaveLength(2);
      expect(appBPort.calls).toHaveLength(1);
      expect(appADupPort.calls).toHaveLength(1);
      expect(appBDupPort.calls).toHaveLength(1);

      const expectedPending = [
        { appIdentity: APP_A, deliveryId: DELIVERY_ID, body: BODY_A },
        { appIdentity: APP_B, deliveryId: DELIVERY_ID, body: BODY_B },
      ];
      expect(first.listPending()).toEqual(expectedPending);
      expect(second.listPending()).toEqual(expectedPending);
      expect(first.listDeadLetters()).toHaveLength(0);
      expect(second.listDeadLetters()).toHaveLength(0);

      session.close(first);
      session.close(second);

      const reopened = session.open();
      expect(reopened.listPending()).toEqual(expectedPending);
      expect(reopened.listDeadLetters()).toHaveLength(0);
      session.close(reopened);
    });
  });
});
