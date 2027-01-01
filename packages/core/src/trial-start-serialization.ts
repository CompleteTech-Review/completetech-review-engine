import { z } from 'zod';
import { calculateTrialCapacityWindow } from './trial-capacity-window.js';

const identity = z.string().trim().min(1);
const instant = z.number().int().safe();
const inputSchema = z
  .object({
    customerId: identity,
    productId: identity,
    installationId: identity,
    requestId: identity,
    planCap: z.number().int().safe().nonnegative(),
    usage: z.number().int().safe().nonnegative(),
    now: instant,
  })
  .strict();

export interface TrialStartRecord {
  readonly customerId: string;
  readonly productId: string;
  readonly installationId: string;
  readonly requestId: string;
  readonly startedAt: number;
  readonly endsAt: number;
}

export interface TrialStartHistory {
  readonly complete: boolean;
  readonly verified: boolean;
  readonly trials: readonly {
    readonly customerId: string;
    readonly productId: string;
    readonly installationId: string;
    readonly startedAt: number;
    readonly cancelledAt: number | null;
    readonly convertedAt: number | null;
  }[];
}

/** Operations execute atomically under the port's scope and request identity locks. */
export interface TrialStartTransaction {
  readHistory(): Promise<TrialStartHistory>;
  /** Find a request across every customer and product. */
  findRequest(requestId: string): Promise<TrialStartRecord | undefined>;
  recordStart(record: TrialStartRecord): Promise<void>;
}

/** Serialize transactions sharing a customer/product scope or request ID.
 * Request IDs are globally unique, including across concurrent transactions.
 */
export interface TrialStartTransactionalPort {
  transaction<T>(
    scope: { readonly customerId: string; readonly productId: string; readonly requestId: string },
    operation: (transaction: TrialStartTransaction) => Promise<T>,
  ): Promise<T>;
}

export interface TrialStartResult {
  readonly status: 'started' | 'replayed';
  readonly startedAt: number;
  readonly endsAt: number;
}

const TRIAL_DURATION = 14 * 24 * 60 * 60 * 1000;

/** Atomically checks verified history and records one customer/product trial start. */
export async function startTrialOnce(
  port: TrialStartTransactionalPort,
  rawInput: unknown,
): Promise<TrialStartResult> {
  const input = inputSchema.parse(rawInput);
  return port.transaction(
    { customerId: input.customerId, productId: input.productId, requestId: input.requestId },
    async (transaction) => {
      const rawHistory = await transaction.readHistory();
      const complete = rawHistory.complete;
      const verified = rawHistory.verified;
      if (!complete || !verified) {
        throw new Error('Verified complete trial history is required');
      }
      const history: TrialStartHistory = {
        complete,
        verified,
        trials: rawHistory.trials.map((trial) => ({
          customerId: trial.customerId,
          productId: trial.productId,
          installationId: trial.installationId,
          startedAt: trial.startedAt,
          cancelledAt: trial.cancelledAt,
          convertedAt: trial.convertedAt,
        })),
      };
      const rawExisting = await transaction.findRequest(input.requestId);
      if (rawExisting) {
        const existing: TrialStartRecord = {
          customerId: rawExisting.customerId,
          productId: rawExisting.productId,
          installationId: rawExisting.installationId,
          requestId: rawExisting.requestId,
          startedAt: rawExisting.startedAt,
          endsAt: rawExisting.endsAt,
        };
        if (
          existing.requestId !== input.requestId ||
          existing.customerId !== input.customerId ||
          existing.productId !== input.productId ||
          existing.installationId !== input.installationId
        ) {
          throw new Error('Trial start request identity conflicts with its original scope');
        }
        if (!Number.isSafeInteger(existing.startedAt) || !Number.isSafeInteger(existing.endsAt)) {
          throw new Error('Trial start request identity conflicts with trial history');
        }
        // Apply history validation at the accepted instant when the retry clock is behind.
        calculateTrialCapacityWindow({
          customerId: input.customerId,
          productId: input.productId,
          installationId: input.installationId,
          history,
          planCap: input.planCap,
          usage: input.usage,
          now: Math.max(input.now, existing.startedAt),
        });
        const corresponding = history.trials.find(
          (trial) =>
            trial.customerId === existing.customerId &&
            trial.productId === existing.productId &&
            trial.installationId === existing.installationId &&
            trial.startedAt === existing.startedAt,
        );
        if (!corresponding || existing.endsAt !== existing.startedAt + TRIAL_DURATION) {
          throw new Error('Trial start request identity conflicts with trial history');
        }
        return {
          status: 'replayed',
          startedAt: existing.startedAt,
          endsAt: existing.endsAt,
        };
      }

      const capacity = calculateTrialCapacityWindow({
        customerId: input.customerId,
        productId: input.productId,
        installationId: input.installationId,
        history,
        planCap: input.planCap,
        usage: input.usage,
        now: input.now,
      });
      if (capacity.status === 'history_unavailable') {
        throw new Error('Verified complete trial history is required');
      }

      if (!capacity.eligible) throw new Error(`Trial cannot start: ${capacity.status}`);
      const endsAt = input.now + TRIAL_DURATION;
      if (!Number.isSafeInteger(endsAt)) throw new Error('Trial end time is outside safe range');
      const record: TrialStartRecord = {
        customerId: input.customerId,
        productId: input.productId,
        installationId: input.installationId,
        requestId: input.requestId,
        startedAt: input.now,
        endsAt,
      };
      await transaction.recordStart(record);
      return { status: 'started', startedAt: record.startedAt, endsAt: record.endsAt };
    },
  );
}
