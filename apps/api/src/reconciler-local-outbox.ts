import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import type * as Sqlite from 'node:sqlite';
import {
  receiveReconcilerDelivery,
  type ReconcilerDeliveryInput,
  type ReconcilerEnqueueOncePort,
  type ReconcilerIntakeOutcome,
} from './reconciler-intake.js';

interface PendingIntent {
  readonly appIdentity: string;
  readonly deliveryId: string;
  readonly body: Buffer;
}

interface DeadLetter extends PendingIntent {
  readonly attempts: number;
}

export interface ClaimedReconcilerIntent extends PendingIntent {
  readonly attempts: number;
  readonly claimToken: string;
}

export class ReconcilerPersistenceError extends Error {
  constructor(operation: 'enqueue' | 'dead-letter', options?: ErrorOptions) {
    super(`Local reconciler ${operation} persistence failed`, options);
    this.name = 'ReconcilerPersistenceError';
  }
}

/** Local, synchronous SQLite stand-in. It is not a production queue. */
export class LocalReconcilerOutbox implements ReconcilerEnqueueOncePort {
  private readonly database: Sqlite.DatabaseSync;
  private readonly insertIntent: ReturnType<Sqlite.DatabaseSync['prepare']>;
  private readonly insertDeadLetter: ReturnType<Sqlite.DatabaseSync['prepare']>;
  private readonly selectDeadLetters: ReturnType<Sqlite.DatabaseSync['prepare']>;
  private readonly claimIntent: ReturnType<Sqlite.DatabaseSync['prepare']>;
  private readonly completeIntent: ReturnType<Sqlite.DatabaseSync['prepare']>;
  private readonly retryIntent: ReturnType<Sqlite.DatabaseSync['prepare']>;

  constructor(databasePath: string) {
    const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as typeof Sqlite;
    try {
      this.database = new DatabaseSync(databasePath);
    } catch (error) {
      throw new ReconcilerPersistenceError('enqueue', { cause: error });
    }
    try {
      this.database.exec(`
        CREATE TABLE IF NOT EXISTS reconciler_enqueue_intents (
          app_identity TEXT NOT NULL,
          delivery_id TEXT NOT NULL,
          raw_body BLOB NOT NULL,
          PRIMARY KEY (app_identity, delivery_id)
        ) STRICT;
        CREATE TABLE IF NOT EXISTS reconciler_dead_letters (
          app_identity TEXT NOT NULL,
          delivery_id TEXT NOT NULL,
          raw_body BLOB NOT NULL,
          attempts INTEGER NOT NULL CHECK (attempts BETWEEN 1 AND 16),
          PRIMARY KEY (app_identity, delivery_id)
        ) STRICT;
      `);
      // Additive migration keeps databases created by the earlier local outbox usable.
      const columns = this.database
        .prepare('PRAGMA table_info(reconciler_enqueue_intents)')
        .all() as Array<{ name: string }>;
      const names = new Set(columns.map((column) => column.name));
      if (!names.has('attempts'))
        this.database.exec(
          'ALTER TABLE reconciler_enqueue_intents ADD COLUMN attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 16)',
        );
      if (!names.has('state'))
        this.database.exec(
          "ALTER TABLE reconciler_enqueue_intents ADD COLUMN state TEXT NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'inflight', 'complete', 'dead-letter'))",
        );
      if (!names.has('claim_token'))
        this.database.exec('ALTER TABLE reconciler_enqueue_intents ADD COLUMN claim_token TEXT');
      if (!names.has('claim_until'))
        this.database.exec('ALTER TABLE reconciler_enqueue_intents ADD COLUMN claim_until INTEGER');
      this.insertIntent = this.database.prepare(
        'INSERT OR IGNORE INTO reconciler_enqueue_intents (app_identity, delivery_id, raw_body) VALUES (?, ?, ?)',
      );
      this.insertDeadLetter = this.database.prepare(
        'INSERT OR IGNORE INTO reconciler_dead_letters (app_identity, delivery_id, raw_body, attempts) VALUES (?, ?, ?, ?)',
      );
      this.selectDeadLetters = this.database.prepare(
        'SELECT app_identity AS appIdentity, delivery_id AS deliveryId, raw_body AS body, attempts FROM reconciler_dead_letters ORDER BY app_identity, delivery_id',
      );
      this.claimIntent = this.database.prepare(`
        UPDATE reconciler_enqueue_intents
        SET state = 'inflight', attempts = attempts + 1, claim_token = ?, claim_until = ?
        WHERE app_identity = ? AND delivery_id = ? AND state != 'complete' AND state != 'dead-letter'
          AND (state = 'pending' OR claim_until < ?)
      `);
      this.completeIntent = this.database.prepare(`
        UPDATE reconciler_enqueue_intents SET state = 'complete', claim_token = NULL, claim_until = NULL
        WHERE app_identity = ? AND delivery_id = ? AND state = 'inflight' AND claim_token = ?
      `);
      this.retryIntent = this.database.prepare(`
        UPDATE reconciler_enqueue_intents SET state = ?, claim_token = NULL, claim_until = NULL
        WHERE app_identity = ? AND delivery_id = ? AND state = 'inflight' AND claim_token = ?
      `);
    } catch (error) {
      this.database.close();
      throw new ReconcilerPersistenceError('enqueue', { cause: error });
    }
  }

  async enqueueOnce(appIdentity: string, deliveryId: string, rawBody: Buffer) {
    try {
      const result = this.insertIntent.run(appIdentity, deliveryId, Buffer.from(rawBody));
      return result.changes === 1 ? 'enqueued' : 'duplicate';
    } catch (error) {
      throw new ReconcilerPersistenceError('enqueue', { cause: error });
    }
  }

  recordDeadLetter(
    appIdentity: string,
    deliveryId: string,
    rawBody: Buffer,
    attempts: number,
  ): void {
    try {
      this.insertDeadLetter.run(appIdentity, deliveryId, Buffer.from(rawBody), attempts);
    } catch (error) {
      throw new ReconcilerPersistenceError('dead-letter', { cause: error });
    }
  }

  listPending(): PendingIntent[] {
    return (
      this.database
        .prepare(
          "SELECT app_identity AS appIdentity, delivery_id AS deliveryId, raw_body AS body FROM reconciler_enqueue_intents WHERE state != 'complete' AND state != 'dead-letter' ORDER BY app_identity, delivery_id",
        )
        .all() as unknown as Array<PendingIntent & { body: Uint8Array }>
    ).map((row) => ({ ...row, body: Buffer.from(row.body) }));
  }

  claimNext(maxAttempts: number, leaseMs = 30_000): ClaimedReconcilerIntent | undefined {
    const now = Date.now();
    this.database.exec('BEGIN IMMEDIATE');
    try {
      const expired = this.database
        .prepare(
          "SELECT app_identity AS appIdentity, delivery_id AS deliveryId, raw_body AS body, attempts FROM reconciler_enqueue_intents WHERE state = 'inflight' AND claim_until < ? AND attempts >= ?",
        )
        .all(now, maxAttempts) as unknown as Array<
        PendingIntent & { body: Uint8Array; attempts: number }
      >;
      for (const intent of expired) {
        this.retryIntent.run(
          'dead-letter',
          intent.appIdentity,
          intent.deliveryId,
          this.database
            .prepare(
              'SELECT claim_token AS claimToken FROM reconciler_enqueue_intents WHERE app_identity = ? AND delivery_id = ?',
            )
            .get(intent.appIdentity, intent.deliveryId)?.claimToken as string,
        );
        this.insertDeadLetter.run(
          intent.appIdentity,
          intent.deliveryId,
          Buffer.from(intent.body),
          intent.attempts,
        );
      }
      const row = this.database
        .prepare(
          `SELECT app_identity AS appIdentity, delivery_id AS deliveryId, raw_body AS body, attempts
        FROM reconciler_enqueue_intents WHERE (state = 'pending' OR (state = 'inflight' AND claim_until < ?))
        AND attempts < ? ORDER BY app_identity, delivery_id LIMIT 1`,
        )
        .get(now, maxAttempts) as
        (Omit<PendingIntent, 'body'> & { body: Uint8Array; attempts: number }) | undefined;
      if (!row) {
        this.database.exec('COMMIT');
        return undefined;
      }
      const claimToken = randomUUID();
      const result = this.claimIntent.run(
        claimToken,
        now + leaseMs,
        row.appIdentity,
        row.deliveryId,
        now,
      );
      if (result.changes !== 1) {
        this.database.exec('COMMIT');
        return undefined;
      }
      const claimed = this.database
        .prepare(
          'SELECT attempts FROM reconciler_enqueue_intents WHERE app_identity = ? AND delivery_id = ?',
        )
        .get(row.appIdentity, row.deliveryId) as { attempts: number };
      this.database.exec('COMMIT');
      return {
        appIdentity: row.appIdentity,
        deliveryId: row.deliveryId,
        body: Buffer.from(row.body),
        attempts: claimed.attempts,
        claimToken,
      };
    } catch (error) {
      this.database.exec('ROLLBACK');
      throw error;
    }
  }

  finishClaim(
    intent: ClaimedReconcilerIntent,
    outcome: 'complete' | 'pending' | 'dead-letter',
  ): void {
    this.database.exec('BEGIN IMMEDIATE');
    try {
      const result =
        outcome === 'complete'
          ? this.completeIntent.run(intent.appIdentity, intent.deliveryId, intent.claimToken)
          : this.retryIntent.run(outcome, intent.appIdentity, intent.deliveryId, intent.claimToken);
      if (result.changes === 1 && outcome === 'dead-letter') {
        this.insertDeadLetter.run(
          intent.appIdentity,
          intent.deliveryId,
          intent.body,
          intent.attempts,
        );
      }
      this.database.exec('COMMIT');
    } catch (error) {
      this.database.exec('ROLLBACK');
      throw new ReconcilerPersistenceError(outcome === 'dead-letter' ? 'dead-letter' : 'enqueue', {
        cause: error,
      });
    }
  }

  listDeadLetters(): DeadLetter[] {
    return (
      this.selectDeadLetters.all() as unknown as Array<DeadLetter & { body: Uint8Array }>
    ).map((row) => ({ ...row, body: Buffer.from(row.body) }));
  }

  close(): void {
    this.database.close();
  }
}

export type LocalReconcilerDeliveryInput = Omit<ReconcilerDeliveryInput, 'port'> & {
  readonly outbox: LocalReconcilerOutbox;
  readonly port?: ReconcilerEnqueueOncePort;
};

/** Run real signature/retry intake and persist only its exhausted terminal outcomes. */
export async function receiveReconcilerDeliveryLocally(
  input: LocalReconcilerDeliveryInput,
): Promise<ReconcilerIntakeOutcome> {
  const { outbox, port = outbox, ...delivery } = input;
  const body = Buffer.from(delivery.body);
  const appIdentity = delivery.appIdentity;
  const deliveryId = delivery.deliveryId;
  let persistenceFailure: ReconcilerPersistenceError | undefined;
  const trackedPort: ReconcilerEnqueueOncePort = {
    async enqueueOnce(identity, id, bytes) {
      try {
        return await port.enqueueOnce(identity, id, bytes);
      } catch (error) {
        if (error instanceof ReconcilerPersistenceError) persistenceFailure = error;
        throw error;
      }
    },
  };
  const outcome = await receiveReconcilerDelivery({ ...delivery, body, port: trackedPort });
  if (outcome.kind === 'dead-letter') {
    if (persistenceFailure) throw persistenceFailure;
    outbox.recordDeadLetter(appIdentity, deliveryId, body, outcome.attempts);
  }
  return outcome;
}
