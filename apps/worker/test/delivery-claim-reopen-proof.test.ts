import { mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type * as Sqlite from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import type { App, Delivery } from '@ctr/github-app';
import {
  resolveDeliveryAttempt,
  type DeliveryAttemptConfirmation,
} from '../src/delivery-attempt-resolution.js';
import {
  createClaimAndRedrive,
  type DeliveryClaimStore,
  type DeliveryRequestSender,
} from '../src/delivery-claim.js';
import type { ConfirmedDeliveryAttempt } from '../src/delivery-redrive-policy.js';
import {
  sweepDeliveries,
  type DeliveryAlert,
  type DeliveryHistory,
} from '../src/delivery-sweep.js';

const BASE_DELAY_MS = 300_000;
const MAX_DELAY_MS = 600_000;
const SHARED_DELIVERY_ID = 9101;

const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as typeof Sqlite;

const tempDirs: string[] = [];

function createTempDbPath(): string {
  const dir = mkdtempSync(join(tmpdir(), 'ctr-delivery-claim-reopen-'));
  tempDirs.push(dir);
  return join(dir, 'delivery-claims.sqlite');
}

const failedDelivery = (id: number): Delivery => ({
  id,
  statusCode: 500,
  deliveredAt: '2026-01-01T00:00:00Z',
  redelivery: false,
});

interface AttemptRow {
  attempt_id: string;
  completed_at: number;
  outcome: 'failed' | 'succeeded';
}

interface UnresolvedRow {
  request_id: string;
}

class SqliteDeliveryClaimStore implements DeliveryClaimStore {
  private readonly database: Sqlite.DatabaseSync;
  private closed = false;

  constructor(
    readonly path: string,
    private readonly options: {
      failAfterRecordUnresolved?: (app: App, deliveryId: number, requestId: string) => boolean;
    } = {},
  ) {
    this.database = new DatabaseSync(path);
    this.database.exec('PRAGMA busy_timeout = 5000;');
    this.database.exec(`
      CREATE TABLE IF NOT EXISTS delivery_attempts (
        app TEXT NOT NULL CHECK (app IN ('review', 'planner')),
        delivery_id INTEGER NOT NULL CHECK (delivery_id > 0),
        attempt_id TEXT NOT NULL,
        completed_at INTEGER NOT NULL CHECK (completed_at >= 0),
        outcome TEXT NOT NULL CHECK (outcome IN ('failed', 'succeeded')),
        PRIMARY KEY (app, delivery_id, attempt_id)
      ) STRICT;

      CREATE TABLE IF NOT EXISTS delivery_unresolved_requests (
        app TEXT NOT NULL CHECK (app IN ('review', 'planner')),
        delivery_id INTEGER NOT NULL CHECK (delivery_id > 0),
        request_id TEXT NOT NULL,
        PRIMARY KEY (app, delivery_id, request_id)
      ) STRICT;
    `);
  }

  close(): void {
    if (!this.closed) {
      this.closed = true;
      this.database.close();
    }
  }

  isClosed(): boolean {
    return this.closed;
  }

  private assertOpen(): void {
    if (this.closed) throw new Error('DeliveryClaimStore handle is closed');
  }

  private readHistorySync(app: App, deliveryId: number): DeliveryHistory | null {
    const attemptRows = this.database
      .prepare(
        `SELECT attempt_id, completed_at, outcome
         FROM delivery_attempts
         WHERE app = ? AND delivery_id = ?
         ORDER BY completed_at ASC, attempt_id ASC`,
      )
      .all(app, deliveryId) as unknown as AttemptRow[];

    const unresolvedRows = this.database
      .prepare(
        `SELECT request_id
         FROM delivery_unresolved_requests
         WHERE app = ? AND delivery_id = ?
         ORDER BY request_id ASC`,
      )
      .all(app, deliveryId) as unknown as UnresolvedRow[];

    if (attemptRows.length === 0 && unresolvedRows.length === 0) {
      return null;
    }

    return {
      attempts: attemptRows.map((row) => ({
        attemptId: row.attempt_id,
        completedAt: row.completed_at,
        outcome: row.outcome,
      })),
      unresolvedRequestIds: unresolvedRows.map((row) => row.request_id),
    };
  }

  private writeHistorySync(app: App, deliveryId: number, history: DeliveryHistory): void {
    this.database
      .prepare('DELETE FROM delivery_attempts WHERE app = ? AND delivery_id = ?')
      .run(app, deliveryId);
    this.database
      .prepare('DELETE FROM delivery_unresolved_requests WHERE app = ? AND delivery_id = ?')
      .run(app, deliveryId);

    const insertAttempt = this.database.prepare(
      `INSERT INTO delivery_attempts (app, delivery_id, attempt_id, completed_at, outcome)
       VALUES (?, ?, ?, ?, ?)`,
    );
    for (const attempt of history.attempts) {
      insertAttempt.run(app, deliveryId, attempt.attemptId, attempt.completedAt, attempt.outcome);
    }

    const insertUnresolved = this.database.prepare(
      `INSERT INTO delivery_unresolved_requests (app, delivery_id, request_id)
       VALUES (?, ?, ?)`,
    );
    for (const requestId of history.unresolvedRequestIds) {
      insertUnresolved.run(app, deliveryId, requestId);
    }
  }

  seedHistory(
    app: App,
    deliveryId: number,
    attempts: readonly ConfirmedDeliveryAttempt[],
    unresolvedRequestIds: readonly string[] = [],
  ): void {
    this.assertOpen();
    this.database.exec('BEGIN IMMEDIATE');
    try {
      this.writeHistorySync(app, deliveryId, { attempts, unresolvedRequestIds });
      this.database.exec('COMMIT');
    } catch (error) {
      this.database.exec('ROLLBACK');
      throw error;
    }
  }

  readHistory(app: App, deliveryId: number): DeliveryHistory | null {
    this.assertOpen();
    return this.readHistorySync(app, deliveryId);
  }

  async withDeliveryLock<T>(
    app: App,
    deliveryId: number,
    operation: (transaction: {
      readHistory(): Promise<DeliveryHistory | null>;
      recordUnresolvedRequest(requestId: string): Promise<void>;
    }) => Promise<T>,
  ): Promise<T> {
    this.assertOpen();
    this.database.exec('BEGIN IMMEDIATE');
    let committed = false;
    try {
      const result = await operation({
        readHistory: async () => this.readHistorySync(app, deliveryId),
        recordUnresolvedRequest: async (requestId) => {
          this.database
            .prepare(
              `INSERT INTO delivery_unresolved_requests (app, delivery_id, request_id)
               VALUES (?, ?, ?)`,
            )
            .run(app, deliveryId, requestId);
          if (this.options.failAfterRecordUnresolved?.(app, deliveryId, requestId)) {
            throw new Error('Simulated persistence failure before commit');
          }
        },
      });
      this.database.exec('COMMIT');
      committed = true;
      return result;
    } catch (error) {
      if (!committed && !this.closed) {
        this.database.exec('ROLLBACK');
      }
      throw error;
    }
  }

  resolveAttempt(
    app: App,
    deliveryId: number,
    confirmation: DeliveryAttemptConfirmation,
    now: number,
  ): DeliveryHistory {
    this.assertOpen();
    this.database.exec('BEGIN IMMEDIATE');
    try {
      const current = this.readHistorySync(app, deliveryId);
      if (!current) {
        throw new Error(`Missing delivery history for ${app}:${deliveryId}`);
      }
      const next = resolveDeliveryAttempt({
        app,
        deliveryId,
        history: current,
        confirmation,
        now,
      });
      this.writeHistorySync(app, deliveryId, next);
      this.database.exec('COMMIT');
      return next;
    } catch (error) {
      this.database.exec('ROLLBACK');
      throw error;
    }
  }
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('delivery claim reopen proof', () => {
  it('persists claims across store close/reopen, blocks on unresolved evidence, enforces exact backoff, alerts on third failure, and suppresses after success', async () => {
    const dbPath = createTempDbPath();
    const sent: Array<{ app: App; deliveryId: number; requestId: string }> = [];
    const alerts: DeliveryAlert[] = [];
    let now = 1_000_000;
    let sequence = 0;

    // Seed identical numeric delivery IDs across review and planner using an initial handle.
    const seedStore = new SqliteDeliveryClaimStore(dbPath);
    seedStore.seedHistory('review', SHARED_DELIVERY_ID, [
      { attemptId: 'review-attempt-1', completedAt: 100_000, outcome: 'failed' },
      { attemptId: 'review-attempt-2', completedAt: 400_000, outcome: 'failed' },
    ]);
    seedStore.seedHistory('planner', SHARED_DELIVERY_ID, [
      { attemptId: 'planner-attempt-1', completedAt: 200_000, outcome: 'failed' },
    ]);
    seedStore.close();

    // First worker handle: closes immediately after claim commit and before acknowledgement.
    const worker1Store = new SqliteDeliveryClaimStore(dbPath);
    const worker1Sender: DeliveryRequestSender = {
      async send(app, deliveryId, requestId) {
        sent.push({ app, deliveryId, requestId });
        if (app === 'review') {
          worker1Store.close();
          throw new Error('Simulated worker process loss before acknowledgement');
        }
        return 'acknowledged';
      },
    };
    const worker1Claim = createClaimAndRedrive({
      store: worker1Store,
      sender: worker1Sender,
      clock: () => now,
      baseDelayMs: BASE_DELAY_MS,
      maxDelayMs: MAX_DELAY_MS,
      createRequestId: () => `req-${++sequence}`,
    });

    // Claim for review #9101 commits to SQLite, then worker1 loses its handle before ack.
    expect(await worker1Claim('review', SHARED_DELIVERY_ID)).toBe('unavailable');
    expect(worker1Store.isClosed()).toBe(true);
    expect(sent).toEqual([{ app: 'review', deliveryId: SHARED_DELIVERY_ID, requestId: 'req-1' }]);

    // Second worker handle reconstructed from disk well past capped backoff.
    // Elapsed backoff alone must NOT dispatch review #9101 again.
    now = 1_000_000 + MAX_DELAY_MS * 10;
    const worker2Store = new SqliteDeliveryClaimStore(dbPath);
    const worker2Sender: DeliveryRequestSender = {
      async send(app, deliveryId, requestId) {
        sent.push({ app, deliveryId, requestId });
        return 'acknowledged';
      },
    };
    const worker2Claim = createClaimAndRedrive({
      store: worker2Store,
      sender: worker2Sender,
      clock: () => now,
      baseDelayMs: BASE_DELAY_MS,
      maxDelayMs: MAX_DELAY_MS,
      createRequestId: () => `req-${++sequence}`,
    });

    const listings = new Map<App, Delivery[]>([
      ['review', [failedDelivery(SHARED_DELIVERY_ID)]],
      ['planner', [failedDelivery(SHARED_DELIVERY_ID)]],
    ]);
    const runSweep = () =>
      sweepDeliveries({
        list: async (app) => listings.get(app) ?? [],
        sink: { record: async () => undefined },
        readHistory: async (app, deliveryId) => worker2Store.readHistory(app, deliveryId),
        claimAndRedrive: worker2Claim,
        notifyAlert: async (alert) => {
          alerts.push(alert);
        },
        now,
        baseDelayMs: BASE_DELAY_MS,
        maxDelayMs: MAX_DELAY_MS,
      });

    // review #9101 is blocked as unresolved; planner #9101 (same numeric ID) is unaffected and dispatched.
    expect(await runSweep()).toEqual({
      observedFailures: 2,
      acceptedRequests: 1,
      alertConditions: 0,
      unavailableWork: 1,
    });
    expect(sent).toEqual([
      { app: 'review', deliveryId: SHARED_DELIVERY_ID, requestId: 'req-1' },
      { app: 'planner', deliveryId: SHARED_DELIVERY_ID, requestId: 'req-2' },
    ]);
    expect(await worker2Claim('review', SHARED_DELIVERY_ID)).toBe('unavailable');
    expect(sent).toHaveLength(2);

    // Commit matching failure evidence for review #9101 via resolveDeliveryAttempt.
    // 3rd failure completed at 7,100,000 ms with capped delay 600,000 ms -> retryAt = 7,700,000 ms.
    const thirdFailureAt = 7_100_000;
    const expectedRetryAt = thirdFailureAt + MAX_DELAY_MS;
    const afterThirdFailure = worker2Store.resolveAttempt(
      'review',
      SHARED_DELIVERY_ID,
      {
        app: 'review',
        deliveryId: SHARED_DELIVERY_ID,
        requestId: 'req-1',
        attempt: {
          attemptId: 'review-attempt-3',
          completedAt: thirdFailureAt,
          outcome: 'failed',
        },
      },
      7_200_000,
    );
    expect(afterThirdFailure.unresolvedRequestIds).toEqual([]);
    expect(afterThirdFailure.attempts).toHaveLength(3);

    // Also resolve planner's request as succeeded so subsequent sweeps only reflect review's retry.
    worker2Store.resolveAttempt(
      'planner',
      SHARED_DELIVERY_ID,
      {
        app: 'planner',
        deliveryId: SHARED_DELIVERY_ID,
        requestId: 'req-2',
        attempt: {
          attemptId: 'planner-attempt-2',
          completedAt: 7_050_000,
          outcome: 'succeeded',
        },
      },
      7_200_000,
    );

    // 1 ms before exact retry boundary: third-failure alert fires, no retry dispatched.
    now = expectedRetryAt - 1;
    expect(await runSweep()).toEqual({
      observedFailures: 2,
      acceptedRequests: 0,
      alertConditions: 1,
      unavailableWork: 0,
    });
    expect(alerts).toEqual([{ app: 'review', deliveryId: SHARED_DELIVERY_ID, failureCount: 3 }]);
    expect(sent).toHaveLength(2);

    // At exact retry boundary: third-failure alert fires again and retry dispatches.
    now = expectedRetryAt;
    expect(await runSweep()).toEqual({
      observedFailures: 2,
      acceptedRequests: 1,
      alertConditions: 1,
      unavailableWork: 0,
    });
    expect(alerts).toEqual([
      { app: 'review', deliveryId: SHARED_DELIVERY_ID, failureCount: 3 },
      { app: 'review', deliveryId: SHARED_DELIVERY_ID, failureCount: 3 },
    ]);
    expect(sent).toEqual([
      { app: 'review', deliveryId: SHARED_DELIVERY_ID, requestId: 'req-1' },
      { app: 'planner', deliveryId: SHARED_DELIVERY_ID, requestId: 'req-2' },
      { app: 'review', deliveryId: SHARED_DELIVERY_ID, requestId: 'req-3' },
    ]);

    // Confirm req-3 as succeeded; further dispatches are suppressed while the
    // historical third-failure alert condition remains true (failureCount: 3).
    const afterSuccess = worker2Store.resolveAttempt(
      'review',
      SHARED_DELIVERY_ID,
      {
        app: 'review',
        deliveryId: SHARED_DELIVERY_ID,
        requestId: 'req-3',
        attempt: {
          attemptId: 'review-attempt-4',
          completedAt: expectedRetryAt + 5_000,
          outcome: 'succeeded',
        },
      },
      expectedRetryAt + 10_000,
    );
    expect(afterSuccess.unresolvedRequestIds).toEqual([]);
    expect(afterSuccess.attempts).toHaveLength(4);

    now = expectedRetryAt + MAX_DELAY_MS * 5;
    expect(await runSweep()).toEqual({
      observedFailures: 2,
      acceptedRequests: 0,
      alertConditions: 1,
      unavailableWork: 0,
    });
    expect(alerts).toEqual([
      { app: 'review', deliveryId: SHARED_DELIVERY_ID, failureCount: 3 },
      { app: 'review', deliveryId: SHARED_DELIVERY_ID, failureCount: 3 },
      { app: 'review', deliveryId: SHARED_DELIVERY_ID, failureCount: 3 },
    ]);
    expect(sent).toHaveLength(3);

    worker2Store.close();
  });

  it('rolls back failed claims without persisting unresolved rows and permits clean retry after reopen', async () => {
    const dbPath = createTempDbPath();
    const sent: Array<{ app: App; deliveryId: number; requestId: string }> = [];
    const now = 1_000_000;

    // Handle 1 fails after inserting the unresolved row, forcing SQLite ROLLBACK.
    const failingStore = new SqliteDeliveryClaimStore(dbPath, {
      failAfterRecordUnresolved: () => true,
    });
    failingStore.seedHistory('review', SHARED_DELIVERY_ID, [
      { attemptId: 'review-attempt-1', completedAt: 100_000, outcome: 'failed' },
    ]);

    const failingClaim = createClaimAndRedrive({
      store: failingStore,
      sender: {
        async send(app, deliveryId, requestId) {
          sent.push({ app, deliveryId, requestId });
          return 'acknowledged';
        },
      },
      clock: () => now,
      baseDelayMs: BASE_DELAY_MS,
      maxDelayMs: MAX_DELAY_MS,
      createRequestId: () => 'rolled-back-req',
    });

    expect(await failingClaim('review', SHARED_DELIVERY_ID)).toBe('unavailable');
    expect(sent).toEqual([]);
    failingStore.close();

    // Handle 2 sees no unresolved row on disk and dispatches cleanly.
    const recoveredStore = new SqliteDeliveryClaimStore(dbPath);
    const historyAfterRollback = recoveredStore.readHistory('review', SHARED_DELIVERY_ID);
    expect(historyAfterRollback).toEqual({
      attempts: [{ attemptId: 'review-attempt-1', completedAt: 100_000, outcome: 'failed' }],
      unresolvedRequestIds: [],
    });

    const recoveredClaim = createClaimAndRedrive({
      store: recoveredStore,
      sender: {
        async send(app, deliveryId, requestId) {
          sent.push({ app, deliveryId, requestId });
          return 'acknowledged';
        },
      },
      clock: () => now,
      baseDelayMs: BASE_DELAY_MS,
      maxDelayMs: MAX_DELAY_MS,
      createRequestId: () => 'recovered-req',
    });

    expect(await recoveredClaim('review', SHARED_DELIVERY_ID)).toBe('accepted');
    expect(sent).toEqual([
      { app: 'review', deliveryId: SHARED_DELIVERY_ID, requestId: 'recovered-req' },
    ]);
    expect(recoveredStore.readHistory('review', SHARED_DELIVERY_ID)?.unresolvedRequestIds).toEqual([
      'recovered-req',
    ]);
    recoveredStore.close();
  });

  it('scopes identical numeric delivery IDs by App across separate SQLite handles and rejects mismatched confirmation scope', async () => {
    const dbPath = createTempDbPath();
    const sent: Array<{ app: App; deliveryId: number; requestId: string }> = [];
    const now = 1_000_000;

    const reviewHandle = new SqliteDeliveryClaimStore(dbPath);
    const plannerHandle = new SqliteDeliveryClaimStore(dbPath);

    reviewHandle.seedHistory('review', SHARED_DELIVERY_ID, [
      { attemptId: 'review-1', completedAt: 100_000, outcome: 'failed' },
    ]);
    plannerHandle.seedHistory('planner', SHARED_DELIVERY_ID, [
      { attemptId: 'planner-1', completedAt: 100_000, outcome: 'failed' },
    ]);

    const reviewClaim = createClaimAndRedrive({
      store: reviewHandle,
      sender: {
        async send(app, deliveryId, requestId) {
          sent.push({ app, deliveryId, requestId });
          return 'acknowledged';
        },
      },
      clock: () => now,
      baseDelayMs: BASE_DELAY_MS,
      maxDelayMs: MAX_DELAY_MS,
      createRequestId: () => 'review-req-1',
    });

    const plannerClaim = createClaimAndRedrive({
      store: plannerHandle,
      sender: {
        async send(app, deliveryId, requestId) {
          sent.push({ app, deliveryId, requestId });
          return 'acknowledged';
        },
      },
      clock: () => now,
      baseDelayMs: BASE_DELAY_MS,
      maxDelayMs: MAX_DELAY_MS,
      createRequestId: () => 'planner-req-1',
    });

    expect(await reviewClaim('review', SHARED_DELIVERY_ID)).toBe('accepted');
    expect(await plannerClaim('planner', SHARED_DELIVERY_ID)).toBe('accepted');
    expect(sent).toEqual([
      { app: 'review', deliveryId: SHARED_DELIVERY_ID, requestId: 'review-req-1' },
      { app: 'planner', deliveryId: SHARED_DELIVERY_ID, requestId: 'planner-req-1' },
    ]);

    // Attempting to confirm planner's request under review's lock fails closed with no side effects.
    expect(() =>
      reviewHandle.resolveAttempt(
        'review',
        SHARED_DELIVERY_ID,
        {
          app: 'planner',
          deliveryId: SHARED_DELIVERY_ID,
          requestId: 'planner-req-1',
          attempt: { attemptId: 'planner-2', completedAt: 500_000, outcome: 'failed' },
        },
        now,
      ),
    ).toThrow(/scope/i);

    // Each app retains only its own unresolved request row.
    expect(reviewHandle.readHistory('review', SHARED_DELIVERY_ID)?.unresolvedRequestIds).toEqual([
      'review-req-1',
    ]);
    expect(plannerHandle.readHistory('planner', SHARED_DELIVERY_ID)?.unresolvedRequestIds).toEqual([
      'planner-req-1',
    ]);

    reviewHandle.close();
    plannerHandle.close();
  });
});
