import { createHash, createHmac, randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { isDeepStrictEqual } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { parseConfig } from '@ctr/config';
import {
  OutboxDispatcher,
  type OutboxDispatchEvent,
  type OutboxLease,
  type OutboxStore,
  type Reference,
} from '@ctr/queue';
import { buildApp } from '../src/app.js';
import {
  LOCAL_REFERENCE_DISPATCH_OPTIONS,
  LOCAL_REFERENCE_INGRESS_LIMITS,
} from '../src/durable-ingress.js';
import {
  createWebhookAcceptance,
  type WebhookAcceptanceRecord,
  type WebhookAcceptanceStore,
  type WebhookStoredAcceptance,
} from '../src/webhook-acceptance.js';
import type { WebhookApp } from '../src/webhook-protocol.js';

/**
 * Signed webhook redelivery coverage across a lost confirmation response for both
 * app identities (`review` and `planner`).
 *
 * Scope (explicit):
 * - Exercises the real `buildApp` Fastify ingress routes (`/github/webhooks/:app`),
 *   raw-body HMAC-SHA256 verification, `createWebhookAcceptance`, and `OutboxDispatcher`
 *   with `LOCAL_REFERENCE_INGRESS_LIMITS` and `LOCAL_REFERENCE_DISPATCH_OPTIONS`.
 * - Uses a retained in-memory local store and a controlled queue accepting opaque
 *   `{ version: 1, id }` references with a deterministic clock (no wall-clock sleeps).
 * - Does NOT exercise a hosted queue, real GitHub App credentials, PostgreSQL durability,
 *   or downstream exactly-once review/comment/billing execution.
 */

const REVIEW_SECRET = 'review-confirm-recovery-secret-01';
const PLANNER_SECRET = 'planner-confirm-recovery-secret-02';
const TENANT_ID = '22222222-2222-4222-8222-222222222222';
const APP_IDS: Readonly<Record<WebhookApp, string>> = { review: '8101', planner: '8102' };
const INSTALLATION_ID = 5151;
const REPOSITORY_ID = 654321;
const HEAD_SHA = 'c'.repeat(40);
const TEN_SECOND_CONTRACT_MS = 10_000;
const LEASE_MS = 30_000;

interface RetainedDelivery {
  readonly referenceId: string;
  readonly app: WebhookApp;
  readonly appId: string;
  readonly deliveryId: string;
  readonly event: string;
  readonly action: string | null;
  readonly installationId: string;
  readonly digest: string;
  readonly rawBody: Buffer;
  readonly headers: Readonly<Record<string, string>>;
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

class RetainedLocalOutboxStore implements WebhookAcceptanceStore, OutboxStore {
  readonly deliveries = new Map<string, RetainedDelivery>();
  readonly outboxByRef = new Map<string, OutboxRow>();
  afterConfirmCommit?: ((lease: OutboxLease, row: OutboxRow) => Promise<void>) | undefined;
  beforeConfirmCommit?: ((lease: OutboxLease, row: OutboxRow) => Promise<void>) | undefined;

  constructor(private readonly now: () => number) {}

  async accept(record: WebhookAcceptanceRecord): Promise<WebhookStoredAcceptance> {
    const key = `${record.app}:${record.appId}:${record.deliveryId}`;
    const action = typeof record.payload['action'] === 'string' ? record.payload['action'] : null;
    const existing = this.deliveries.get(key);
    if (existing) {
      const matches =
        existing.installationId === record.installationId &&
        existing.appId === record.appId &&
        existing.event === record.event &&
        existing.action === action &&
        existing.digest === record.digest &&
        Buffer.compare(existing.rawBody, record.rawBody) === 0 &&
        isDeepStrictEqual(existing.headers, record.headers);
      if (!matches) return { kind: 'conflict' };
      const outbox = this.outboxByRef.get(existing.referenceId)!;
      return {
        kind: 'ready',
        referenceId: existing.referenceId,
        queued: outbox.state === 'queued',
      };
    }

    const referenceId = randomUUID();
    this.deliveries.set(key, {
      referenceId,
      app: record.app,
      appId: record.appId,
      deliveryId: record.deliveryId,
      event: record.event,
      action,
      installationId: record.installationId,
      digest: record.digest,
      rawBody: Buffer.from(record.rawBody),
      headers: { ...record.headers },
    });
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
    if (this.beforeConfirmCommit) {
      await this.beforeConfirmCommit(lease, row);
    }
    row.state = 'queued';
    row.leaseOwner = null;
    row.leaseUntil = null;
    if (this.afterConfirmCommit) {
      await this.afterConfirmCommit(lease, row);
    }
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

  getSingleDelivery(app: WebhookApp, deliveryId: string): RetainedDelivery {
    const found = this.deliveries.get(`${app}:${APP_IDS[app]}:${deliveryId.toLowerCase()}`);
    if (!found) throw new Error(`Missing retained delivery for ${app}:${deliveryId}`);
    return found;
  }
}

interface RuntimeHandle {
  readonly app: FastifyInstance;
  readonly dispatcher: OutboxDispatcher;
  readonly events: OutboxDispatchEvent[];
  readonly getDispatchCalls: () => number;
}

const openApps: FastifyInstance[] = [];
afterEach(async () => {
  await Promise.all(openApps.splice(0).map((app) => app.close()));
});

function buildRuntime(
  store: RetainedLocalOutboxStore,
  queue: { send(reference: Reference, signal?: AbortSignal): Promise<void> },
): RuntimeHandle {
  const events: OutboxDispatchEvent[] = [];
  let dispatchCalls = 0;

  const dispatcher = new OutboxDispatcher(store, queue, {
    ...LOCAL_REFERENCE_DISPATCH_OPTIONS,
    leaseMs: LEASE_MS,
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
    GITHUB_WEBHOOK_SECRET: REVIEW_SECRET,
    GITHUB_PLANNER_WEBHOOK_SECRET: PLANNER_SECRET,
  });

  const app = buildApp({
    config,
    durableIngress: {
      acceptance: (request) =>
        acceptance({
          ...request,
          signal: request.signal
            ? AbortSignal.any([request.signal, AbortSignal.timeout(8000)])
            : AbortSignal.timeout(8000),
        }),
      close: async () => {},
    },
  });
  openApps.push(app);

  return {
    app,
    dispatcher,
    events,
    getDispatchCalls: () => dispatchCalls,
  };
}

function makePayload(app: WebhookApp, action = 'synchronize'): { event: string; body: Buffer } {
  if (app === 'review') {
    return {
      event: 'pull_request',
      body: Buffer.from(
        JSON.stringify({
          action,
          installation: { id: INSTALLATION_ID },
          repository: { id: REPOSITORY_ID, full_name: 'CompleteTech-Review/sandbox' },
          pull_request: {
            number: 24,
            head: { sha: HEAD_SHA },
          },
        }),
      ),
    };
  }
  return {
    event: 'issue_comment',
    body: Buffer.from(
      JSON.stringify({
        action: action === 'synchronize' ? 'created' : action,
        installation: { id: INSTALLATION_ID },
        repository: { id: REPOSITORY_ID, full_name: 'CompleteTech-Review/sandbox' },
        issue: { number: 24 },
      }),
    ),
  };
}

function sign(secret: string, body: Buffer): string {
  return `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`;
}

async function postSigned(
  app: FastifyInstance,
  options: {
    readonly appName: WebhookApp;
    readonly deliveryId: string;
    readonly event: string;
    readonly body: Buffer;
    readonly secret?: string;
  },
) {
  const secret = options.secret ?? (options.appName === 'review' ? REVIEW_SECRET : PLANNER_SECRET);
  const started = performance.now();
  const response = await app.inject({
    method: 'POST',
    url: `/github/webhooks/${options.appName}`,
    headers: {
      'content-type': 'application/json',
      'x-github-delivery': options.deliveryId,
      'x-github-event': options.event,
      'x-hub-signature-256': sign(secret, options.body),
    },
    payload: options.body,
  });
  return { response, durationMs: performance.now() - started };
}

describe('ingress confirmation recovery across lost confirm reply and restart', () => {
  it('keeps the ten-second local-reference ingress contract intact', () => {
    expect(LOCAL_REFERENCE_INGRESS_LIMITS.requestBounds.deadlineMs).toBeLessThanOrEqual(
      TEN_SECOND_CONTRACT_MS,
    );
    expect(LOCAL_REFERENCE_DISPATCH_OPTIONS.deadlineMs).toBeLessThan(
      LOCAL_REFERENCE_INGRESS_LIMITS.requestBounds.deadlineMs,
    );
  });

  it.each(['review', 'planner'] as const)(
    'replays safely for %s after queue send and committed confirm whose reply is lost',
    async (appName) => {
      const clockMs = 1_700_000_000_000;
      const store = new RetainedLocalOutboxStore(() => clockMs);
      const sentReferences: Reference[] = [];
      const queue = {
        async send(reference: Reference): Promise<void> {
          sentReferences.push({ ...reference });
        },
      };

      const confirmCommitted = createDeferred();
      const releaseLostConfirm = createDeferred();
      store.afterConfirmCommit = async () => {
        confirmCommitted.resolve();
        await releaseLostConfirm.promise;
        throw new Error('simulated lost confirmation reply');
      };

      const runtime1 = buildRuntime(store, queue);
      const deliveryId = randomUUID();
      const { event, body } = makePayload(appName);
      const expectedDigest = createHash('sha256').update(body).digest('hex');

      // 1. Start first delivery and wait until queue send succeeded AND store committed queued.
      const firstPromise = postSigned(runtime1.app, { appName, deliveryId, event, body });
      await confirmCommitted.promise;

      const retained = store.getSingleDelivery(appName, deliveryId);
      const row = store.outboxByRef.get(retained.referenceId)!;
      expect(row.state).toBe('queued');
      expect(sentReferences).toEqual([{ version: 1, id: retained.referenceId }]);
      expect(runtime1.getDispatchCalls()).toBe(1);

      // 2. Redeliver while the first HTTP request's confirmation reply is still uncertain.
      const duringUncertain = await postSigned(runtime1.app, {
        appName,
        deliveryId: deliveryId.toUpperCase(),
        event,
        body,
      });
      expect(duringUncertain.response.statusCode).toBe(202);
      expect(duringUncertain.response.json()).toEqual({ status: 'queued' });
      expect(duringUncertain.durationMs).toBeLessThan(TEN_SECOND_CONTRACT_MS);
      expect(runtime1.getDispatchCalls()).toBe(1);
      expect(sentReferences).toEqual([{ version: 1, id: retained.referenceId }]);

      // 3. Lose the confirmation reply for the first request: it must fail closed with 503.
      releaseLostConfirm.resolve();
      const first = await firstPromise;
      expect(first.response.statusCode).toBe(503);
      expect(first.durationMs).toBeLessThan(TEN_SECOND_CONTRACT_MS);
      expect(
        runtime1.events.some(
          (entry) =>
            entry.phase === 'confirm' &&
            entry.outcome === 'unavailable' &&
            entry.reason === 'store',
        ),
      ).toBe(true);
      expect(row.state).toBe('queued');

      // 4. Restart: close HTTP app and reconstruct dispatcher + app over the same store and queue.
      store.afterConfirmCommit = undefined;
      await runtime1.app.close();
      openApps.splice(openApps.indexOf(runtime1.app), 1);
      const runtime2 = buildRuntime(store, queue);

      // 5. Redeliver after restart: committed queued state answers 202 with zero extra dispatches.
      const afterRestart = await postSigned(runtime2.app, { appName, deliveryId, event, body });
      expect(afterRestart.response.statusCode).toBe(202);
      expect(afterRestart.response.json()).toEqual({ status: 'queued' });
      expect(afterRestart.durationMs).toBeLessThan(TEN_SECOND_CONTRACT_MS);
      expect(runtime2.getDispatchCalls()).toBe(0);
      expect(sentReferences).toEqual([{ version: 1, id: retained.referenceId }]);

      // Background sweep on the reconstructed dispatcher finds no unclaimed pending work.
      const sweep = await runtime2.dispatcher.dispatchOnce();
      expect(sweep.claimed).toBe(0);
      expect(sweep.queued).toBe(0);

      // 6. Verify original opaque reference, app identity, digest and exact raw bytes survive.
      const survived = store.getSingleDelivery(appName, deliveryId);
      expect(survived.referenceId).toBe(retained.referenceId);
      expect(survived.app).toBe(appName);
      expect(survived.appId).toBe(APP_IDS[appName]);
      expect(survived.digest).toBe(expectedDigest);
      expect(Buffer.compare(survived.rawBody, body)).toBe(0);

      // Conflict / cross-app auth check leaves the committed delivery untouched.
      const wrongSecret = appName === 'review' ? PLANNER_SECRET : REVIEW_SECRET;
      const refusedCrossApp = await postSigned(runtime2.app, {
        appName,
        deliveryId,
        event,
        body,
        secret: wrongSecret,
      });
      expect(refusedCrossApp.response.statusCode).toBe(401);
      const mutated = makePayload(appName, 'edited');
      const refusedConflict = await postSigned(runtime2.app, {
        appName,
        deliveryId,
        event: mutated.event,
        body: mutated.body,
      });
      expect(refusedConflict.response.statusCode).toBe(409);
      expect(runtime2.getDispatchCalls()).toBe(0);
      expect(sentReferences).toEqual([{ version: 1, id: retained.referenceId }]);
    },
  );

  it.each(['review', 'planner'] as const)(
    'control: keeps %s recoverable when confirmation never committed before reply loss',
    async (appName) => {
      let clockMs = 1_700_000_000_000;
      const store = new RetainedLocalOutboxStore(() => clockMs);
      const sentReferences: Reference[] = [];
      const queue = {
        async send(reference: Reference): Promise<void> {
          sentReferences.push({ ...reference });
        },
      };

      const confirmReached = createDeferred();
      const releaseUncommittedConfirm = createDeferred();
      store.beforeConfirmCommit = async () => {
        confirmReached.resolve();
        await releaseUncommittedConfirm.promise;
        throw new Error('simulated confirmation failure before commit');
      };

      const runtime1 = buildRuntime(store, queue);
      const deliveryId = randomUUID();
      const { event, body } = makePayload(appName);
      const expectedDigest = createHash('sha256').update(body).digest('hex');

      // 1. First request sends to queue, then fails BEFORE committing confirm.
      const firstPromise = postSigned(runtime1.app, { appName, deliveryId, event, body });
      await confirmReached.promise;

      const retained = store.getSingleDelivery(appName, deliveryId);
      const row = store.outboxByRef.get(retained.referenceId)!;
      expect(row.state).toBe('pending');
      expect(sentReferences).toEqual([{ version: 1, id: retained.referenceId }]);

      // Redelivery while first result is uncertain and uncommitted fails closed without resending.
      const duringUncertain = await postSigned(runtime1.app, { appName, deliveryId, event, body });
      expect(duringUncertain.response.statusCode).toBe(503);
      expect(duringUncertain.durationMs).toBeLessThan(TEN_SECOND_CONTRACT_MS);
      expect(sentReferences).toEqual([{ version: 1, id: retained.referenceId }]);

      releaseUncommittedConfirm.resolve();
      const first = await firstPromise;
      expect(first.response.statusCode).toBe(503);
      expect(first.durationMs).toBeLessThan(TEN_SECOND_CONTRACT_MS);
      expect(
        runtime1.events.some(
          (entry) =>
            entry.phase === 'confirm' &&
            entry.outcome === 'unavailable' &&
            entry.reason === 'store',
        ),
      ).toBe(true);
      expect(row.state).toBe('pending');
      expect(row.attempts).toBe(1);

      // 2. Restart dispatcher and HTTP app with confirmation now healthy.
      store.beforeConfirmCommit = undefined;
      await runtime1.app.close();
      openApps.splice(openApps.indexOf(runtime1.app), 1);
      const runtime2 = buildRuntime(store, queue);

      // Before lease expiry, redelivery still cannot reclaim the active lease.
      const beforeExpiry = await postSigned(runtime2.app, { appName, deliveryId, event, body });
      expect(beforeExpiry.response.statusCode).toBe(503);
      expect(sentReferences).toEqual([{ version: 1, id: retained.referenceId }]);

      // 3. Advance clock past lease expiry: recovery reclaims the SAME reference and commits.
      clockMs += LEASE_MS + 1;
      const recovered = await postSigned(runtime2.app, { appName, deliveryId, event, body });
      expect(recovered.response.statusCode).toBe(202);
      expect(recovered.response.json()).toEqual({ status: 'queued' });
      expect(recovered.durationMs).toBeLessThan(TEN_SECOND_CONTRACT_MS);
      expect(row.state).toBe('queued');
      expect(row.attempts).toBe(2);
      expect(runtime2.getDispatchCalls()).toBe(2);
      // At-least-once: recovery re-sends the exact same opaque reference.
      expect(sentReferences).toEqual([
        { version: 1, id: retained.referenceId },
        { version: 1, id: retained.referenceId },
      ]);

      // 4. Subsequent replay short-circuits cleanly and original bytes remain intact.
      const replay = await postSigned(runtime2.app, { appName, deliveryId, event, body });
      expect(replay.response.statusCode).toBe(202);
      expect(runtime2.getDispatchCalls()).toBe(2);
      expect(sentReferences).toHaveLength(2);

      const survived = store.getSingleDelivery(appName, deliveryId);
      expect(survived.digest).toBe(expectedDigest);
      expect(Buffer.compare(survived.rawBody, body)).toBe(0);
    },
  );
});
