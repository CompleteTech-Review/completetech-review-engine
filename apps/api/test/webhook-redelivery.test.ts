import { createHmac, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { parseConfig } from '@ctr/config';
import { deriveIdempotencyKey } from '@ctr/core';
import {
  OutboxDispatcher,
  QueueError,
  type OutboxDispatchEvent,
  type OutboxLease,
  type OutboxStore,
  type Reference,
} from '@ctr/queue';
import { buildApp } from '../src/app.js';
import {
  createWebhookAcceptance,
  type WebhookAcceptanceRecord,
  type WebhookAcceptanceStore,
  type WebhookStoredAcceptance,
} from '../src/webhook-acceptance.js';

/**
 * Deterministic CI regression suite for HTTP webhook redelivery idempotency (#760,
 * CTR-E04-F02-T02) across the `apps/api` + `@ctr/queue` ingress boundary.
 *
 * Scope (explicit):
 * - Exercises real `buildApp` Fastify routing, raw-body HMAC-SHA256 verification
 *   (`current` and `previous` secrets), `createWebhookAcceptance` normalization and
 *   short-circuiting, `OutboxDispatcher` lease claim/confirm/defer/stale fencing, and
 *   `@ctr/core`'s `deriveIdempotencyKey` on real delivery IDs.
 * - Uses an in-memory store with an injectable deterministic clock (no wall-clock sleeps
 *   and no external DB/SQS dependencies, so every case executes unconditionally in CI).
 * - PostgreSQL `ON CONFLICT` / `FOR UPDATE SKIP LOCKED` / tenant RLS persistence and
 *   downstream worker review-run deduplication are verified separately by
 *   `packages/db/test/webhook-inbox.test.ts` and
 *   `apps/api/test/durable-ingress.integration.test.ts`.
 */

const REVIEW_SECRET_CURRENT = 'review-redelivery-current-secret-01';
const REVIEW_SECRET_PREVIOUS = 'review-redelivery-previous-secret-02';
const PLANNER_SECRET_CURRENT = 'planner-redelivery-current-secret-03';
const TENANT_ID = '11111111-1111-4111-8111-111111111111';
const APP_IDS = { review: '7001', planner: '7002' } as const;
const INSTALLATION_ID = 4242;
const REPOSITORY_ID = 987654;
const HEAD_SHA_A = 'a'.repeat(40);
const HEAD_SHA_B = 'b'.repeat(40);

interface StoredDelivery {
  readonly referenceId: string;
  readonly record: WebhookAcceptanceRecord;
  readonly action: string | null;
}

interface OutboxRow {
  readonly referenceId: string;
  readonly tenantId: string;
  state: 'pending' | 'queued';
  leaseOwner: string | null;
  leaseEpoch: bigint;
  leaseUntil: number | null;
  nextAttemptAt: number;
  attempts: number;
}

function createDeferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/**
 * Deterministic in-memory `WebhookAcceptanceStore` + `OutboxStore` double driven by an
 * injectable clock so backoff and lease-expiry fencing are tested without wall-clock sleeps.
 */
class DeterministicOutboxStore implements WebhookAcceptanceStore, OutboxStore {
  readonly acceptedRecords: WebhookAcceptanceRecord[] = [];
  readonly deliveries = new Map<string, StoredDelivery>();
  readonly outboxByRef = new Map<string, OutboxRow>();

  constructor(private readonly now: () => number) {}

  async accept(record: WebhookAcceptanceRecord): Promise<WebhookStoredAcceptance> {
    this.acceptedRecords.push(record);
    const key = `${record.app}:${record.appId}:${record.deliveryId}`;
    const action = typeof record.payload['action'] === 'string' ? record.payload['action'] : null;
    const existing = this.deliveries.get(key);
    if (existing) {
      const matches =
        existing.record.installationId === record.installationId &&
        existing.record.appId === record.appId &&
        existing.record.event === record.event &&
        existing.action === action &&
        existing.record.digest === record.digest &&
        Buffer.compare(existing.record.rawBody, record.rawBody) === 0 &&
        isDeepStrictEqual(existing.record.headers, record.headers);
      if (!matches) {
        return { kind: 'conflict' };
      }
      const outbox = this.outboxByRef.get(existing.referenceId)!;
      return {
        kind: 'ready',
        referenceId: existing.referenceId,
        queued: outbox.state === 'queued',
      };
    }

    const referenceId = randomUUID();
    this.deliveries.set(key, { referenceId, record, action });
    this.outboxByRef.set(referenceId, {
      referenceId,
      tenantId: TENANT_ID,
      state: 'pending',
      leaseOwner: null,
      leaseEpoch: 0n,
      leaseUntil: null,
      nextAttemptAt: 0,
      attempts: 0,
    });
    return { kind: 'ready', referenceId, queued: false };
  }

  async claim(options: {
    owner: string;
    limit: number;
    leaseMs: number;
    reference?: Reference;
  }): Promise<OutboxLease[]> {
    const nowMs = this.now();
    const candidates = options.reference
      ? [this.outboxByRef.get(options.reference.id)].filter((row): row is OutboxRow => !!row)
      : [...this.outboxByRef.values()];

    const leases: OutboxLease[] = [];
    for (const row of candidates) {
      if (leases.length >= options.limit) break;
      const leaseExpired = row.leaseUntil === null || row.leaseUntil <= nowMs;
      if (row.state === 'pending' && row.nextAttemptAt <= nowMs && leaseExpired) {
        row.leaseOwner = options.owner;
        row.leaseEpoch += 1n;
        row.leaseUntil = nowMs + options.leaseMs;
        row.attempts += 1;
        leases.push({
          reference: { version: 1, id: row.referenceId },
          tenantId: row.tenantId,
          owner: options.owner,
          epoch: row.leaseEpoch.toString(),
          attempt: row.attempts,
        });
      }
    }
    return leases;
  }

  async confirm(lease: OutboxLease): Promise<boolean> {
    const row = this.outboxByRef.get(lease.reference.id);
    if (
      !row ||
      row.state !== 'pending' ||
      row.leaseOwner !== lease.owner ||
      row.leaseEpoch.toString() !== lease.epoch ||
      row.leaseUntil === null ||
      row.leaseUntil <= this.now()
    ) {
      return false;
    }
    row.state = 'queued';
    row.leaseOwner = null;
    row.leaseUntil = null;
    return true;
  }

  async defer(
    lease: OutboxLease,
    retry: { delayMs: number; outcome: 'failed' | 'unknown' },
  ): Promise<boolean> {
    const row = this.outboxByRef.get(lease.reference.id);
    if (
      !row ||
      row.state !== 'pending' ||
      row.leaseOwner !== lease.owner ||
      row.leaseEpoch.toString() !== lease.epoch ||
      row.leaseUntil === null ||
      row.leaseUntil <= this.now()
    ) {
      return false;
    }
    row.leaseOwner = null;
    row.leaseUntil = null;
    row.nextAttemptAt = this.now() + retry.delayMs;
    return true;
  }
}

const apps: FastifyInstance[] = [];
afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
});

function createHarness(options?: {
  readonly leaseMs?: number;
  readonly initialRetryMs?: number;
  readonly sendHook?: (reference: Reference, attempt: number) => Promise<void>;
}) {
  let clockMs = 1_700_000_000_000;
  const store = new DeterministicOutboxStore(() => clockMs);
  const events: OutboxDispatchEvent[] = [];
  const sentReferences: Reference[] = [];
  let dispatchCalls = 0;

  const queue = {
    async send(reference: Reference): Promise<void> {
      const attempt = sentReferences.length + 1;
      if (options?.sendHook) {
        await options.sendHook(reference, attempt);
      }
      sentReferences.push(reference);
    },
  };

  const dispatcher = new OutboxDispatcher(store, queue, {
    batchSize: 8,
    concurrency: 8,
    leaseMs: options?.leaseMs ?? 30_000,
    deadlineMs: 5_000,
    initialRetryMs: options?.initialRetryMs ?? 1_000,
    maxRetryMs: 60_000,
    onEvent: (event) => {
      events.push(event);
    },
  });

  const acceptance = createWebhookAcceptance({
    appIds: APP_IDS,
    store,
    dispatch: async (referenceId, signal) => {
      dispatchCalls += 1;
      return (
        (
          await dispatcher.dispatchOnce({
            reference: { version: 1, id: referenceId },
            ...(signal ? { signal } : {}),
          })
        ).queued === 1
      );
    },
  });

  const config = parseConfig({
    NODE_ENV: 'test',
    LOG_LEVEL: 'silent',
    GITHUB_WEBHOOK_SECRET: REVIEW_SECRET_CURRENT,
    GITHUB_WEBHOOK_SECRET_PREVIOUS: REVIEW_SECRET_PREVIOUS,
    GITHUB_PLANNER_WEBHOOK_SECRET: PLANNER_SECRET_CURRENT,
  });

  const app = buildApp({
    config,
    durableIngress: {
      acceptance,
      close: async () => {},
    },
  });
  apps.push(app);

  return {
    app,
    store,
    dispatcher,
    events,
    sentReferences,
    getDispatchCalls: () => dispatchCalls,
    advanceClockMs: (deltaMs: number) => {
      clockMs += deltaMs;
    },
  };
}

function makePullRequestBody(overrides?: {
  readonly action?: string;
  readonly pullNumber?: number;
  readonly headSha?: string;
}): Buffer {
  return Buffer.from(
    JSON.stringify({
      action: overrides?.action ?? 'synchronize',
      installation: { id: INSTALLATION_ID },
      repository: { id: REPOSITORY_ID, full_name: 'CompleteTech-Review/sandbox' },
      pull_request: {
        number: overrides?.pullNumber ?? 17,
        head: { sha: overrides?.headSha ?? HEAD_SHA_A },
      },
    }),
  );
}

function sign(secret: string, body: Buffer): string {
  return `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`;
}

function postSignedWebhook(
  app: FastifyInstance,
  options: {
    readonly appName?: 'review' | 'planner';
    readonly secret?: string;
    readonly deliveryId: string;
    readonly event?: string;
    readonly body: Buffer;
  },
) {
  const appName = options.appName ?? 'review';
  const secret =
    options.secret ?? (appName === 'review' ? REVIEW_SECRET_CURRENT : PLANNER_SECRET_CURRENT);
  return app.inject({
    method: 'POST',
    url: `/github/webhooks/${appName}`,
    headers: {
      'content-type': 'application/json',
      'x-github-delivery': options.deliveryId,
      'x-github-event': options.event ?? 'pull_request',
      'x-hub-signature-256': sign(secret, options.body),
    },
    payload: options.body,
  });
}

describe('webhook redelivery idempotency across ingress and outbox dispatch (#760, CTR-E04-F02-T02)', () => {
  it('short-circuits replayed signed deliveries (uppercase GUID and rotated secret) with zero extra dispatches', async () => {
    const { app, sentReferences, getDispatchCalls } = createHarness();
    const deliveryId = 'd1bc270b-298a-4d86-9715-a67209eacde7';
    const body = makePullRequestBody();

    const first = await postSignedWebhook(app, { deliveryId, body });
    expect(first.statusCode).toBe(202);
    expect(first.json()).toEqual({ status: 'queued' });
    expect(getDispatchCalls()).toBe(1);
    expect(sentReferences).toHaveLength(1);

    // Uppercase GUID and previous rotation secret both normalize to the same delivery ID
    // and short-circuit in createWebhookAcceptance without invoking dispatch again.
    const second = await postSignedWebhook(app, {
      deliveryId: deliveryId.toUpperCase(),
      secret: REVIEW_SECRET_PREVIOUS,
      body,
    });
    const third = await postSignedWebhook(app, { deliveryId, body });

    expect(second.statusCode).toBe(202);
    expect(second.json()).toEqual({ status: 'queued' });
    expect(third.statusCode).toBe(202);
    expect(third.json()).toEqual({ status: 'queued' });
    expect(getDispatchCalls()).toBe(1);
    expect(sentReferences).toHaveLength(1);
  });

  it('prevents duplicate queue sends under genuine in-flight concurrent redeliveries (barrier-synchronized)', async () => {
    const sendStarted = createDeferred();
    const releaseSend = createDeferred();
    let sendCalls = 0;

    const { app, sentReferences } = createHarness({
      sendHook: async () => {
        sendCalls += 1;
        sendStarted.resolve();
        await releaseSend.promise;
      },
    });
    const deliveryId = '2b4f21c3-8053-4271-a145-93310fa7a201';
    const body = makePullRequestBody();

    // Start Request 1 and wait until it genuinely holds the outbox lease inside queue.send.
    const firstPromise = postSignedWebhook(app, { deliveryId, body });
    await sendStarted.promise;
    expect(sendCalls).toBe(1);

    // While Request 1 is still mid-flight in queue.send, fire 4 simultaneous identical redeliveries.
    // Because the outbox row is leased (still pending, not queued), all 4 MUST fail closed with 503
    // and MUST NOT invoke queue.send a second time.
    const overlapping = await Promise.all(
      Array.from({ length: 4 }, () => postSignedWebhook(app, { deliveryId, body })),
    );
    expect(overlapping.map((res) => res.statusCode)).toEqual([503, 503, 503, 503]);
    expect(sendCalls).toBe(1);
    expect(sentReferences).toHaveLength(0);

    // Release Request 1 so it confirms the outbox row and acknowledges with 202.
    releaseSend.resolve();
    const first = await firstPromise;
    expect(first.statusCode).toBe(202);
    expect(sendCalls).toBe(1);
    expect(sentReferences).toHaveLength(1);

    // Subsequent replay after confirmation returns 202 with zero extra queue sends.
    const afterConfirm = await postSignedWebhook(app, { deliveryId, body });
    expect(afterConfirm.statusCode).toBe(202);
    expect(sendCalls).toBe(1);
    expect(sentReferences).toHaveLength(1);
  });

  it('respects deterministic backoff after transient queue failure and delivers once on redelivery', async () => {
    let sendAttempts = 0;
    const { app, store, sentReferences, advanceClockMs } = createHarness({
      initialRetryMs: 1_000,
      sendHook: async () => {
        sendAttempts += 1;
        if (sendAttempts === 1) {
          throw new QueueError('send', 'failed', 'transport');
        }
      },
    });
    const deliveryId = '6d8b9f12-4321-4a5b-9c8d-7e6f5a4b3c2d';
    const body = makePullRequestBody();

    // 1st attempt: inbox commits pending row, queue fails -> 503 and deferred by 1000ms.
    const failed = await postSignedWebhook(app, { deliveryId, body });
    expect(failed.statusCode).toBe(503);
    expect(sendAttempts).toBe(1);
    expect(sentReferences).toHaveLength(0);
    expect(store.deliveries.size).toBe(1);

    // Immediate redelivery before backoff expires must not re-claim or re-send.
    const tooEarly = await postSignedWebhook(app, { deliveryId, body });
    expect(tooEarly.statusCode).toBe(503);
    expect(sendAttempts).toBe(1);
    expect(sentReferences).toHaveLength(0);

    // Advance deterministic clock past initialRetryMs; redelivery re-claims the SAME reference
    // and confirms queued on the single successful queue send.
    advanceClockMs(1_000);
    const recovered = await postSignedWebhook(app, { deliveryId, body });
    expect(recovered.statusCode).toBe(202);
    expect(sendAttempts).toBe(2);
    expect(store.deliveries.size).toBe(1);
    expect(sentReferences).toHaveLength(1);

    // Subsequent duplicate redelivery returns 202 without invoking queue.send again.
    const replay = await postSignedWebhook(app, { deliveryId, body });
    expect(replay.statusCode).toBe(202);
    expect(sendAttempts).toBe(2);
    expect(sentReferences).toHaveLength(1);
  });

  it('rejects stale-epoch confirm and stale-epoch defer in OutboxDispatcher after lease expiry', async () => {
    // Sub-case A: Worker 1 pauses in queue.send past leaseMs; Worker 2 reclaims with epoch 2
    // and confirms; Worker 1 resumes and its stale confirm is fenced (HTTP 503, outcome: stale).
    const firstSendStarted = createDeferred();
    const releaseFirstSend = createDeferred();
    let sendCalls = 0;

    const harnessA = createHarness({
      leaseMs: 10_000,
      sendHook: async () => {
        sendCalls += 1;
        if (sendCalls === 1) {
          firstSendStarted.resolve();
          await releaseFirstSend.promise;
        }
      },
    });
    const deliveryIdA = '33333333-3333-4333-8333-333333333333';
    const bodyA = makePullRequestBody();

    const staleRequestPromise = postSignedWebhook(harnessA.app, {
      deliveryId: deliveryIdA,
      body: bodyA,
    });
    await firstSendStarted.promise;

    // Expire Worker 1's lease deterministically and let a redelivery reclaim with epoch 2.
    harnessA.advanceClockMs(10_001);
    const reclaiming = await postSignedWebhook(harnessA.app, {
      deliveryId: deliveryIdA,
      body: bodyA,
    });
    expect(reclaiming.statusCode).toBe(202);

    // Resume Worker 1: its confirm(epoch=1) must fail fencing -> stale event + HTTP 503.
    releaseFirstSend.resolve();
    const staleResponse = await staleRequestPromise;
    expect(staleResponse.statusCode).toBe(503);
    expect(
      harnessA.events.some((event) => event.phase === 'confirm' && event.outcome === 'stale'),
    ).toBe(true);

    // Further redelivery observes committed queued state with zero additional sends.
    const afterRecovery = await postSignedWebhook(harnessA.app, {
      deliveryId: deliveryIdA,
      body: bodyA,
    });
    expect(afterRecovery.statusCode).toBe(202);
    expect(sendCalls).toBe(2);

    // Sub-case B: Worker 1 fails after its lease was reclaimed by Worker 2 -> stale defer must
    // NOT clear Worker 2's active lease.
    const failSendStarted = createDeferred();
    const releaseFailSend = createDeferred();
    const secondSendStarted = createDeferred();
    const releaseSecondSend = createDeferred();
    let callsB = 0;

    const harnessB = createHarness({
      leaseMs: 10_000,
      sendHook: async () => {
        callsB += 1;
        if (callsB === 1) {
          failSendStarted.resolve();
          await releaseFailSend.promise;
          throw new QueueError('send', 'failed', 'transport');
        }
        secondSendStarted.resolve();
        await releaseSecondSend.promise;
      },
    });
    const deliveryIdB = '44444444-4444-4444-8444-444444444444';
    const bodyB = makePullRequestBody();

    const firstB = postSignedWebhook(harnessB.app, { deliveryId: deliveryIdB, body: bodyB });
    await failSendStarted.promise;

    // Lease expires; Worker 2 reclaims epoch 2 and enters queue.send.
    harnessB.advanceClockMs(10_001);
    const secondB = postSignedWebhook(harnessB.app, { deliveryId: deliveryIdB, body: bodyB });
    await secondSendStarted.promise;

    // Worker 1 now fails and tries to defer epoch 1 -> fenced as stale without harming epoch 2.
    releaseFailSend.resolve();
    expect((await firstB).statusCode).toBe(503);
    expect(
      harnessB.events.some((event) => event.phase === 'defer' && event.outcome === 'stale'),
    ).toBe(true);

    // Worker 2's lease is intact and confirms cleanly -> HTTP 202.
    releaseSecondSend.resolve();
    expect((await secondB).statusCode).toBe(202);
    expect(harnessB.sentReferences).toHaveLength(1);
  });

  it('rejects a conflicting payload or event header on a replayed delivery ID with 409 and zero dispatch', async () => {
    const { app, sentReferences, getDispatchCalls } = createHarness();
    const deliveryId = '9c1e5b20-1122-4334-8556-778899aabbcc';
    const originalBody = makePullRequestBody({ action: 'opened' });
    const mutatedBody = makePullRequestBody({ action: 'synchronize' });

    const first = await postSignedWebhook(app, { deliveryId, body: originalBody });
    expect(first.statusCode).toBe(202);

    const conflictingBody = await postSignedWebhook(app, { deliveryId, body: mutatedBody });
    expect(conflictingBody.statusCode).toBe(409);
    expect(conflictingBody.json()).toEqual({
      error: 'delivery_conflict',
      message: 'Webhook delivery conflicts with persisted data',
    });

    const conflictingEvent = await postSignedWebhook(app, {
      deliveryId,
      event: 'issue_comment',
      body: originalBody,
    });
    expect(conflictingEvent.statusCode).toBe(409);

    expect(getDispatchCalls()).toBe(1);
    expect(sentReferences).toHaveLength(1);
  });

  it('propagates distinct app/appId credentials per route and rejects cross-app signatures before acceptance', async () => {
    const { app, store, sentReferences, getDispatchCalls } = createHarness();
    const sharedGuid = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
    const reviewBody = makePullRequestBody();
    const plannerBody = Buffer.from(
      JSON.stringify({
        action: 'created',
        installation: { id: INSTALLATION_ID },
        repository: { id: REPOSITORY_ID, full_name: 'CompleteTech-Review/sandbox' },
        issue: { number: 42 },
      }),
    );

    // Cross-app secret must fail signature verification (401) before store.accept is called.
    const crossAppSigned = await postSignedWebhook(app, {
      appName: 'planner',
      secret: REVIEW_SECRET_CURRENT,
      deliveryId: sharedGuid,
      event: 'issue_comment',
      body: plannerBody,
    });
    expect(crossAppSigned.statusCode).toBe(401);
    expect(store.acceptedRecords).toHaveLength(0);

    // Review and planner routes each attach their configured server app & appId to the record.
    const reviewFirst = await postSignedWebhook(app, {
      appName: 'review',
      deliveryId: sharedGuid,
      body: reviewBody,
    });
    const plannerFirst = await postSignedWebhook(app, {
      appName: 'planner',
      deliveryId: sharedGuid,
      event: 'issue_comment',
      body: plannerBody,
    });
    const plannerReplay = await postSignedWebhook(app, {
      appName: 'planner',
      deliveryId: sharedGuid,
      event: 'issue_comment',
      body: plannerBody,
    });

    expect(reviewFirst.statusCode).toBe(202);
    expect(plannerFirst.statusCode).toBe(202);
    expect(plannerReplay.statusCode).toBe(202);
    expect(store.acceptedRecords[0]).toMatchObject({
      app: 'review',
      appId: APP_IDS.review,
      deliveryId: sharedGuid,
    });
    expect(store.acceptedRecords[1]).toMatchObject({
      app: 'planner',
      appId: APP_IDS.planner,
      deliveryId: sharedGuid,
    });
    // Planner replay short-circuits dispatch cleanly; total queue sends = 1 review + 1 planner.
    expect(getDispatchCalls()).toBe(2);
    expect(sentReferences).toHaveLength(2);
  });

  it('derives stable tenant/run/delivery/headSha idempotency keys via @ctr/core on real delivery IDs', () => {
    const deliveryA = '10000000-0000-4000-8000-000000000001';
    const deliveryB = '10000000-0000-4000-8000-000000000002';

    const firstKey = deriveIdempotencyKey({
      tenantId: TENANT_ID,
      runId: 'run-17',
      deliveryId: deliveryA,
      sourceSha: HEAD_SHA_A,
    });
    const replayKey = deriveIdempotencyKey({
      tenantId: TENANT_ID,
      runId: 'run-17',
      deliveryId: deliveryA,
      sourceSha: HEAD_SHA_A,
    });
    const differentDeliveryKey = deriveIdempotencyKey({
      tenantId: TENANT_ID,
      runId: 'run-17',
      deliveryId: deliveryB,
      sourceSha: HEAD_SHA_A,
    });
    const differentHeadShaKey = deriveIdempotencyKey({
      tenantId: TENANT_ID,
      runId: 'run-17',
      deliveryId: deliveryA,
      sourceSha: HEAD_SHA_B,
    });

    expect(replayKey).toBe(firstKey);
    expect(differentDeliveryKey).not.toBe(firstKey);
    expect(differentHeadShaKey).not.toBe(firstKey);
  });
});
