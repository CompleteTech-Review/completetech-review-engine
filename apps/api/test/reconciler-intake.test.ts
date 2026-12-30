import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  receiveReconcilerDelivery,
  type ReconcilerEnqueueOncePort,
} from '../src/reconciler-intake.js';

const BODY = Buffer.from('{"action":"project_item_updated"}');
const RECONCILER_KEY = 'reconciler-key-that-is-separate-0001';
const REVIEW_KEY = 'review-key-that-is-separate-0002';
const APP_IDENTITY = 'planning-reconciler-app';
const DELIVERY_ID = 'delivery-123';
const LIMITS = { maxAttempts: 3 } as const;

function signature(key = RECONCILER_KEY, body = BODY): string {
  return `sha256=${createHmac('sha256', key).update(body).digest('hex')}`;
}

function fakePort(run: ReconcilerEnqueueOncePort['enqueueOnce']) {
  const calls: Array<{ appIdentity: string; deliveryId: string; body: Buffer }> = [];
  const port: ReconcilerEnqueueOncePort = {
    async enqueueOnce(appIdentity, deliveryId, body) {
      calls.push({ appIdentity, deliveryId, body: Buffer.from(body) });
      return run(appIdentity, deliveryId, body);
    },
  };
  return { port, calls };
}

describe('reconciler intake', () => {
  it.each([undefined, 'sha256=bad'])(
    'rejects absent or invalid signatures (%s) before enqueue',
    async (header) => {
      let calls = 0;
      const { port } = fakePort(async () => {
        calls += 1;
        return 'enqueued';
      });
      const result = await receiveReconcilerDelivery({
        keys: [RECONCILER_KEY],
        body: BODY,
        signature: header,
        appIdentity: APP_IDENTITY,
        deliveryId: DELIVERY_ID,
        port,
        limits: LIMITS,
      });
      expect(result.kind).toBe('rejected');
      expect(calls).toBe(0);
    },
  );

  it('does not accept review or writer keys as reconciler identity', async () => {
    let calls = 0;
    const { port } = fakePort(async () => {
      calls += 1;
      return 'enqueued';
    });
    const result = await receiveReconcilerDelivery({
      keys: [RECONCILER_KEY],
      body: BODY,
      signature: signature(REVIEW_KEY),
      appIdentity: APP_IDENTITY,
      deliveryId: DELIVERY_ID,
      port,
      limits: LIMITS,
    });
    expect(result.kind).toBe('rejected');
    expect(calls).toBe(0);
  });

  it('returns duplicate for an already enqueued delivery scoped by app and ID', async () => {
    const scoped = new Set<string>();
    const { port, calls } = fakePort(async (appIdentity, deliveryId) => {
      const key = `${appIdentity}:${deliveryId}`;
      if (scoped.has(key)) return 'duplicate';
      scoped.add(key);
      return 'enqueued';
    });
    const args = {
      keys: [RECONCILER_KEY],
      body: BODY,
      signature: signature(),
      appIdentity: APP_IDENTITY,
      deliveryId: DELIVERY_ID,
      port,
      limits: LIMITS,
    } as const;
    expect(await receiveReconcilerDelivery(args)).toEqual({ kind: 'enqueued', attempts: 1 });
    expect(await receiveReconcilerDelivery(args)).toEqual({ kind: 'duplicate', attempts: 1 });
    expect(calls).toHaveLength(2);
    expect(calls[0]?.appIdentity).toBe(APP_IDENTITY);
    expect(calls[0]?.deliveryId).toBe(DELIVERY_ID);
  });

  it('handles concurrent redelivery through the atomic enqueue-once port', async () => {
    const stored = new Set<string>();
    let calls = 0;
    const { port } = fakePort(async (appIdentity, deliveryId) => {
      calls += 1;
      await Promise.resolve();
      const key = `${appIdentity}:${deliveryId}`;
      if (stored.has(key)) return 'duplicate';
      stored.add(key);
      return 'enqueued';
    });
    const args = {
      keys: [RECONCILER_KEY],
      body: BODY,
      signature: signature(),
      appIdentity: APP_IDENTITY,
      deliveryId: DELIVERY_ID,
      port,
      limits: LIMITS,
    } as const;
    const outcomes = await Promise.all([
      receiveReconcilerDelivery(args),
      receiveReconcilerDelivery(args),
      receiveReconcilerDelivery(args),
    ]);
    expect(outcomes.map((outcome) => outcome.kind).sort()).toEqual([
      'duplicate',
      'duplicate',
      'enqueued',
    ]);
    expect(calls).toBe(3);
  });

  it('retries a queue failure and succeeds within the supplied attempt limit', async () => {
    let calls = 0;
    const { port } = fakePort(async () => {
      calls += 1;
      if (calls === 1) throw new Error('local fake failure');
      return 'enqueued';
    });
    const result = await receiveReconcilerDelivery({
      keys: [RECONCILER_KEY],
      body: BODY,
      signature: signature(),
      appIdentity: APP_IDENTITY,
      deliveryId: DELIVERY_ID,
      port,
      limits: LIMITS,
    });
    expect(result).toEqual({ kind: 'enqueued', attempts: 2 });
    expect(calls).toBe(2);
  });

  it('decides dead-letter after bounded enqueue failures', async () => {
    let calls = 0;
    const { port } = fakePort(async () => {
      calls += 1;
      throw new Error('local fake failure');
    });
    const result = await receiveReconcilerDelivery({
      keys: [RECONCILER_KEY],
      body: BODY,
      signature: signature(),
      appIdentity: APP_IDENTITY,
      deliveryId: DELIVERY_ID,
      port,
      limits: LIMITS,
    });
    expect(result).toEqual({ kind: 'dead-letter', attempts: 3 });
    expect(calls).toBe(3);
  });

  it('keeps a committed retry bound to the verified delivery after caller mutation', async () => {
    const body = Buffer.from(BODY);
    const limits = { maxAttempts: 3 };
    const scoped = new Set<string>();
    let releaseFirst!: () => void;
    const pending = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const { port, calls } = fakePort(async (appIdentity, deliveryId, attemptBody) => {
      expect(attemptBody).toEqual(BODY);
      const key = `${appIdentity}:${deliveryId}`;
      if (scoped.has(key)) return 'duplicate';
      scoped.add(key);
      if (calls.length === 1) {
        await pending;
        attemptBody.fill(0);
        throw new Error('committed before connection failure');
      }
      return 'enqueued';
    });
    const input = {
      keys: [RECONCILER_KEY],
      body,
      signature: signature(),
      appIdentity: APP_IDENTITY,
      deliveryId: DELIVERY_ID,
      port,
      limits,
    };
    const result = receiveReconcilerDelivery(input);
    await Promise.resolve();
    body.fill(0);
    input.deliveryId = 'changed-delivery';
    input.appIdentity = 'changed-app';
    limits.maxAttempts = 16;
    input.port = fakePort(async () => 'enqueued').port;
    releaseFirst();

    expect(await result).toEqual({ kind: 'duplicate', attempts: 2 });
    expect(calls).toHaveLength(2);
    expect(calls.every((call) => call.appIdentity === APP_IDENTITY)).toBe(true);
    expect(calls.every((call) => call.deliveryId === DELIVERY_ID)).toBe(true);
    expect(calls.every((call) => call.body.equals(BODY))).toBe(true);
    expect(scoped).toEqual(new Set([`${APP_IDENTITY}:${DELIVERY_ID}`]));
  });

  it('keeps the original retry bound after caller mutation during a deferred failure', async () => {
    const body = Buffer.from(BODY);
    const limits = { maxAttempts: 3 };
    let releaseFirst!: () => void;
    const pending = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const { port, calls } = fakePort(async () => {
      if (calls.length === 1) await pending;
      throw new Error('local fake failure');
    });
    const input = {
      keys: [RECONCILER_KEY],
      body,
      signature: signature(),
      appIdentity: APP_IDENTITY,
      deliveryId: DELIVERY_ID,
      port,
      limits,
    };
    const result = receiveReconcilerDelivery(input);
    await Promise.resolve();
    body.fill(0);
    input.deliveryId = 'changed-delivery';
    input.appIdentity = 'changed-app';
    limits.maxAttempts = 16;
    input.port = fakePort(async () => 'enqueued').port;
    releaseFirst();

    expect(await result).toEqual({ kind: 'dead-letter', attempts: 3 });
    expect(calls).toHaveLength(3);
    expect(calls.every((call) => call.appIdentity === APP_IDENTITY)).toBe(true);
    expect(calls.every((call) => call.deliveryId === DELIVERY_ID)).toBe(true);
    expect(calls.every((call) => call.body.equals(BODY))).toBe(true);
  });
});
