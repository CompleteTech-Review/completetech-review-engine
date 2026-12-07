import { createHmac, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { setTimeout as sleep } from 'node:timers/promises';
import { afterEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { parseConfig } from '@ctr/config';
import { deriveIdempotencyKey } from '@ctr/core';
import {
  OutboxDispatcher,
  QueueError,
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
 * End-to-end HTTP webhook redelivery idempotency regressions for #760 (CTR-E04-F02-T02).
 *
 * Exercises the real Fastify app (`buildApp`), raw-body HMAC-SHA256 verification,
 * post-signature acceptance (`createWebhookAcceptance`), and fenced outbox dispatch
 * (`OutboxDispatcher`) with an in-memory transactional inbox/outbox store that enforces
 * the same `(tenant, app, deliveryId)` immutable-replay and leased-CAS contracts as
 * `packages/db/src/webhook-inbox.ts`, plus a downstream review/comment/debit processor
 * keyed by `(tenant, installation, repository, pullNumber, headSha)` and
 * `deriveIdempotencyKey`. Runs unconditionally in CI with zero skipped cases.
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
  readonly tenantId: string;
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

/**
 * Faithful in-memory transactional model of `webhook_deliveries` + `webhook_outbox`
 * matching `packages/db/src/webhook-inbox.ts` deduplication and lease fencing.
 */
class InMemoryWebhookInbox implements WebhookAcceptanceStore, OutboxStore {
  readonly deliveries = new Map<string, StoredDelivery>();
  readonly outboxByRef = new Map<string, OutboxRow>();
  readonly deliveryByRef = new Map<string, StoredDelivery>();

  async accept(record: WebhookAcceptanceRecord): Promise<WebhookStoredAcceptance> {
    const key = `${TENANT_ID}:${record.app}:${record.deliveryId}`;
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
    const stored: StoredDelivery = { referenceId, tenantId: TENANT_ID, record, action };
    this.deliveries.set(key, stored);
    this.deliveryByRef.set(referenceId, stored);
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
    const now = Date.now();
    const candidates = options.reference
      ? [this.outboxByRef.get(options.reference.id)].filter((row): row is OutboxRow => !!row)
      : [...this.outboxByRef.values()];

    const leases: OutboxLease[] = [];
    for (const row of candidates) {
      if (leases.length >= options.limit) break;
      const leaseExpired = row.leaseUntil === null || row.leaseUntil <= now;
      if (row.state === 'pending' && row.nextAttemptAt <= now && leaseExpired) {
        row.leaseOwner = options.owner;
        row.leaseEpoch += 1n;
        row.leaseUntil = now + options.leaseMs;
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
      row.leaseUntil <= Date.now()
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
      row.leaseUntil <= Date.now()
    ) {
      return false;
    }
    row.leaseOwner = null;
    row.leaseUntil = null;
    row.nextAttemptAt = Date.now() + retry.delayMs;
    return true;
  }
}

/**
 * Downstream review consumer enforcing idempotent run, comment and debit effects
 * keyed by `(tenant, installation, repository, pullNumber, headSha)` plus
 * `deriveIdempotencyKey` (mirroring 0019 `review_runs` + publication/ledger keys).
 */
class DownstreamEffectLedger {
  readonly queuedReferences: Reference[] = [];
  readonly runs = new Map<string, { readonly runId: string; readonly deliveryId: string }>();
  readonly comments = new Map<string, { readonly runId: string; readonly headSha: string }>();
  readonly debits = new Map<string, { readonly runId: string; readonly units: number }>();

  process(reference: Reference, inbox: InMemoryWebhookInbox): void {
    this.queuedReferences.push(reference);
    const stored = inbox.deliveryByRef.get(reference.id);
    if (!stored || stored.record.app !== 'review') {
      return;
    }
    const payload = stored.record.payload;
    const pr = payload['pull_request'] as { number?: number; head?: { sha?: string } } | undefined;
    const pullNumber = pr?.number;
    const headSha = pr?.head?.sha;
    if (typeof pullNumber !== 'number' || typeof headSha !== 'string') {
      return;
    }

    // Natural work key: tenant + installation + repository + pull request + head SHA.
    const workKey = [
      stored.tenantId,
      stored.record.installationId,
      stored.record.repositoryId ?? 'none',
      String(pullNumber),
      headSha,
    ].join(':');

    if (this.runs.has(workKey)) {
      return;
    }

    const runId = `run-${this.runs.size + 1}`;
    this.runs.set(workKey, { runId, deliveryId: stored.record.deliveryId });

    const commentKey = deriveIdempotencyKey({
      tenantId: stored.tenantId,
      runId,
      deliveryId: workKey,
      sourceSha: headSha,
    });
    if (!this.comments.has(commentKey)) {
      this.comments.set(commentKey, { runId, headSha });
    }

    const debitKey = deriveIdempotencyKey({
      tenantId: stored.tenantId,
      runId: `${runId}:debit`,
      deliveryId: workKey,
      sourceSha: headSha,
    });
    if (!this.debits.has(debitKey)) {
      this.debits.set(debitKey, { runId, units: 1 });
    }
  }
}

const apps: FastifyInstance[] = [];
afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
});

function createRedeliveryHarness(options?: {
  readonly sendHook?: (reference: Reference, attempt: number) => Promise<void>;
}) {
  const inbox = new InMemoryWebhookInbox();
  const effects = new DownstreamEffectLedger();
  let sendAttempts = 0;

  const queue = {
    async send(reference: Reference): Promise<void> {
      sendAttempts += 1;
      if (options?.sendHook) {
        await options.sendHook(reference, sendAttempts);
      }
      effects.process(reference, inbox);
    },
  };

  const dispatcher = new OutboxDispatcher(inbox, queue, {
    batchSize: 8,
    concurrency: 8,
    leaseMs: 30_000,
    deadlineMs: 5_000,
    initialRetryMs: 10,
    maxRetryMs: 50,
  });

  const acceptance = createWebhookAcceptance({
    appIds: APP_IDS,
    store: inbox,
    dispatch: async (referenceId, signal) =>
      (
        await dispatcher.dispatchOnce({
          reference: { version: 1, id: referenceId },
          ...(signal ? { signal } : {}),
        })
      ).queued === 1,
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
  return { app, inbox, effects, dispatcher, getSendAttempts: () => sendAttempts };
}

function makePullRequestBody(overrides?: {
  readonly action?: string;
  readonly pullNumber?: number;
  readonly headSha?: string;
  readonly installationId?: number;
}): Buffer {
  return Buffer.from(
    JSON.stringify({
      action: overrides?.action ?? 'synchronize',
      installation: { id: overrides?.installationId ?? INSTALLATION_ID },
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

describe('webhook redelivery idempotency (#760, CTR-E04-F02-T02)', () => {
  it('processes a replayed signed delivery exactly once across uppercase GUID and rotated secret', async () => {
    const { app, effects, getSendAttempts } = createRedeliveryHarness();
    const deliveryId = 'd1bc270b-298a-4d86-9715-a67209eacde7';
    const body = makePullRequestBody();

    const started = performance.now();
    const first = await postSignedWebhook(app, { deliveryId, body });
    const elapsedMs = performance.now() - started;

    expect(first.statusCode).toBe(202);
    expect(first.json()).toEqual({ status: 'queued' });
    expect(elapsedMs).toBeLessThan(10_000);
    expect(getSendAttempts()).toBe(1);
    expect(effects.queuedReferences).toHaveLength(1);
    expect(effects.runs.size).toBe(1);
    expect(effects.comments.size).toBe(1);
    expect(effects.debits.size).toBe(1);

    // Identical redelivery with uppercase GUID and previous rotation secret must not re-enqueue.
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
    expect(getSendAttempts()).toBe(1);
    expect(effects.queuedReferences).toHaveLength(1);
    expect(effects.runs.size).toBe(1);
    expect(effects.comments.size).toBe(1);
    expect(effects.debits.size).toBe(1);
  });

  it('prevents duplicate queue sends and side effects under concurrent redeliveries', async () => {
    const { app, effects, getSendAttempts } = createRedeliveryHarness({
      sendHook: async () => {
        // Hold the outbox lease briefly so all concurrent replays overlap in flight.
        await sleep(25);
      },
    });
    const deliveryId = '2b4f21c3-8053-4271-a145-93310fa7a201';
    const body = makePullRequestBody();

    const responses = await Promise.all(
      Array.from({ length: 5 }, () => postSignedWebhook(app, { deliveryId, body })),
    );

    // Exactly one in-flight request claims the fenced lease and dispatches to the queue;
    // overlapping replays fail closed (503) or observe queued (202), never double-sending.
    const statusCodes = responses.map((res) => res.statusCode);
    expect(statusCodes.filter((code) => code === 202).length).toBeGreaterThanOrEqual(1);
    expect(statusCodes.every((code) => code === 202 || code === 503)).toBe(true);
    expect(getSendAttempts()).toBe(1);
    expect(effects.queuedReferences).toHaveLength(1);
    expect(effects.runs.size).toBe(1);
    expect(effects.comments.size).toBe(1);
    expect(effects.debits.size).toBe(1);

    // Subsequent redelivery after commit acknowledges cleanly with zero extra sends.
    const followUp = await postSignedWebhook(app, { deliveryId, body });
    expect(followUp.statusCode).toBe(202);
    expect(getSendAttempts()).toBe(1);
    expect(effects.runs.size).toBe(1);
    expect(effects.comments.size).toBe(1);
    expect(effects.debits.size).toBe(1);
  });

  it('recovers from a transient queue failure on redelivery without producing duplicate effects', async () => {
    const { app, inbox, effects, getSendAttempts } = createRedeliveryHarness({
      sendHook: async (_reference, attempt) => {
        if (attempt === 1) {
          throw new QueueError('send', 'failed', 'transport');
        }
      },
    });
    const deliveryId = '6d8b9f12-4321-4a5b-9c8d-7e6f5a4b3c2d';
    const body = makePullRequestBody();

    // 1st attempt: durable inbox accepts, queue fails -> 503 (never falsely acknowledged).
    const failed = await postSignedWebhook(app, { deliveryId, body });
    expect(failed.statusCode).toBe(503);
    expect(getSendAttempts()).toBe(1);
    expect(effects.queuedReferences).toHaveLength(0);
    expect(effects.runs.size).toBe(0);
    expect(effects.comments.size).toBe(0);
    expect(effects.debits.size).toBe(0);
    expect(inbox.deliveries.size).toBe(1);

    // Wait past the 10ms initialRetryMs backoff before GitHub redelivers.
    await sleep(25);

    // 2nd attempt (redelivery): reuses same persisted outbox row, dispatches once, returns 202.
    const recovered = await postSignedWebhook(app, { deliveryId, body });
    expect(recovered.statusCode).toBe(202);
    expect(getSendAttempts()).toBe(2);
    expect(inbox.deliveries.size).toBe(1);
    expect(effects.queuedReferences).toHaveLength(1);
    expect(effects.runs.size).toBe(1);
    expect(effects.comments.size).toBe(1);
    expect(effects.debits.size).toBe(1);

    // 3rd attempt (duplicate redelivery): short-circuits on queued state, zero extra sends.
    const duplicate = await postSignedWebhook(app, { deliveryId, body });
    expect(duplicate.statusCode).toBe(202);
    expect(getSendAttempts()).toBe(2);
    expect(effects.queuedReferences).toHaveLength(1);
    expect(effects.runs.size).toBe(1);
    expect(effects.comments.size).toBe(1);
    expect(effects.debits.size).toBe(1);
  });

  it('rejects a conflicting payload or event header on a replayed delivery ID with 409', async () => {
    const { app, effects, getSendAttempts } = createRedeliveryHarness();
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

    expect(getSendAttempts()).toBe(1);
    expect(effects.runs.size).toBe(1);
    expect(effects.comments.size).toBe(1);
    expect(effects.debits.size).toBe(1);
  });

  it('deduplicates distinct delivery IDs for the same installation, PR and head SHA while running new head SHAs', async () => {
    const { app, effects } = createRedeliveryHarness();
    const bodyShaA = makePullRequestBody({ headSha: HEAD_SHA_A });
    const bodyShaB = makePullRequestBody({ headSha: HEAD_SHA_B });

    const first = await postSignedWebhook(app, {
      deliveryId: '10000000-0000-4000-8000-000000000001',
      body: bodyShaA,
    });
    const secondDifferentDeliverySameHead = await postSignedWebhook(app, {
      deliveryId: '10000000-0000-4000-8000-000000000002',
      body: bodyShaA,
    });

    expect(first.statusCode).toBe(202);
    expect(secondDifferentDeliverySameHead.statusCode).toBe(202);
    // Downstream (installation + repo + pull + headSha) idempotency suppresses a second run/comment/debit.
    expect(effects.runs.size).toBe(1);
    expect(effects.comments.size).toBe(1);
    expect(effects.debits.size).toBe(1);

    // A new commit SHA on the same PR legitimately produces a second run/comment/debit.
    const newCommit = await postSignedWebhook(app, {
      deliveryId: '10000000-0000-4000-8000-000000000003',
      body: bodyShaB,
    });
    expect(newCommit.statusCode).toBe(202);
    expect(effects.runs.size).toBe(2);
    expect(effects.comments.size).toBe(2);
    expect(effects.debits.size).toBe(2);
  });

  it('scopes delivery deduplication per GitHub App namespace (review vs planner)', async () => {
    const { app, getSendAttempts } = createRedeliveryHarness();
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
    // 1 dispatch for review + 1 dispatch for planner; planner replay emits 0 extra sends.
    expect(getSendAttempts()).toBe(2);
  });
});
