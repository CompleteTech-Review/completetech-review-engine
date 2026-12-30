import { createRequire } from 'node:module';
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
  private readonly selectPending: ReturnType<Sqlite.DatabaseSync['prepare']>;
  private readonly selectDeadLetters: ReturnType<Sqlite.DatabaseSync['prepare']>;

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
      this.insertIntent = this.database.prepare(
        'INSERT OR IGNORE INTO reconciler_enqueue_intents (app_identity, delivery_id, raw_body) VALUES (?, ?, ?)',
      );
      this.insertDeadLetter = this.database.prepare(
        'INSERT OR IGNORE INTO reconciler_dead_letters (app_identity, delivery_id, raw_body, attempts) VALUES (?, ?, ?, ?)',
      );
      this.selectPending = this.database.prepare(
        'SELECT app_identity AS appIdentity, delivery_id AS deliveryId, raw_body AS body FROM reconciler_enqueue_intents ORDER BY app_identity, delivery_id',
      );
      this.selectDeadLetters = this.database.prepare(
        'SELECT app_identity AS appIdentity, delivery_id AS deliveryId, raw_body AS body, attempts FROM reconciler_dead_letters ORDER BY app_identity, delivery_id',
      );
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
    return (this.selectPending.all() as unknown as Array<PendingIntent & { body: Uint8Array }>).map(
      (row) => ({ ...row, body: Buffer.from(row.body) }),
    );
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
