import { z } from 'zod';

import { calculateTrialCapacityWindow } from './trial-capacity-window.js';

const instant = z.number().int().safe();
const identity = z.string().trim().min(1);
const trialSchema = z
  .object({
    customerId: identity,
    productId: identity,
    installationId: identity,
    startedAt: instant,
    cancelledAt: instant.nullable(),
    convertedAt: instant.nullable(),
  })
  .strict();
const inputSchema = z
  .object({
    customerId: identity,
    productId: identity,
    installationId: identity,
    history: z
      .object({ complete: z.boolean(), verified: z.boolean(), trials: z.array(trialSchema) })
      .strict()
      .nullish(),
    requiredStores: z.array(identity).min(1),
    completedStores: z.array(
      z
        .object({
          customerId: identity,
          productId: identity,
          trialStartedAt: instant,
          cancelledAt: instant,
          storeId: identity,
          completedAt: instant,
        })
        .strict(),
    ),
    unresolvedHolds: z.array(identity),
    now: instant,
  })
  .strict();

const THIRTY_DAYS = 30 * 24 * 60 * 60 * 1000;

export interface TrialCancellationTracking {
  readonly status: 'history_unavailable' | 'incomplete' | 'overdue' | 'complete';
  readonly trialCapacity: ReturnType<typeof calculateTrialCapacityWindow>;
  readonly trialIdentity: {
    readonly customerId: string;
    readonly productId: string;
    readonly installationId: string;
    readonly startedAt: number;
    readonly cancelledAt: number;
  } | null;
  readonly deadlineAt: number | null;
  readonly overdue: boolean;
  readonly missingStores: readonly string[];
  readonly unresolvedHolds: readonly string[];
  readonly completionRecord: {
    readonly customerId: string;
    readonly productId: string;
    readonly trialStartedAt: number;
    readonly cancelledAt: number;
    readonly deadlineAt: number;
    readonly completedAt: number;
    readonly stores: readonly string[];
  } | null;
}

/** Derives an offline cancellation tracking snapshot from verified trial history and caller evidence. */
export function calculateTrialCancellationTracking(input: unknown): TrialCancellationTracking {
  const parsed = inputSchema.parse(input);
  const trialCapacity = calculateTrialCapacityWindow({
    customerId: parsed.customerId,
    productId: parsed.productId,
    installationId: parsed.installationId,
    history: parsed.history,
    planCap: 0,
    usage: 0,
    now: parsed.now,
  });

  if (trialCapacity.status === 'history_unavailable') {
    return {
      status: 'history_unavailable',
      trialCapacity,
      trialIdentity: null,
      deadlineAt: null,
      overdue: false,
      missingStores: [...new Set(parsed.requiredStores)],
      unresolvedHolds: [...new Set(parsed.unresolvedHolds)],
      completionRecord: null,
    };
  }

  const matching = parsed.history!.trials.filter(
    (trial) =>
      trial.customerId === parsed.customerId &&
      trial.productId === parsed.productId &&
      trial.cancelledAt !== null,
  );
  if (matching.length !== 1) {
    throw new Error('Expected exactly one cancelled trial in verified history');
  }
  const trial = matching[0]!;
  const cancelledAt = trial.cancelledAt!;
  const deadlineAt = cancelledAt + THIRTY_DAYS;
  if (!Number.isSafeInteger(deadlineAt)) throw new Error('Invalid cancellation deadline');

  const requiredStores = [...new Set(parsed.requiredStores)].sort();
  const matchingEvidence = parsed.completedStores.filter(
    (evidence) =>
      evidence.customerId === trial.customerId &&
      evidence.productId === trial.productId &&
      evidence.trialStartedAt === trial.startedAt &&
      evidence.cancelledAt === cancelledAt &&
      evidence.completedAt >= cancelledAt &&
      evidence.completedAt <= parsed.now &&
      requiredStores.includes(evidence.storeId),
  );
  const completionByStore = new Map<string, number>();
  for (const evidence of matchingEvidence) {
    const prior = completionByStore.get(evidence.storeId);
    if (prior === undefined || evidence.completedAt < prior) {
      completionByStore.set(evidence.storeId, evidence.completedAt);
    }
  }
  const completedStores = new Set(completionByStore.keys());
  const missingStores = requiredStores.filter((storeId) => !completedStores.has(storeId));
  const unresolvedHolds = [...new Set(parsed.unresolvedHolds)].sort();
  const complete = missingStores.length === 0 && unresolvedHolds.length === 0;
  const overdue = !complete && parsed.now >= deadlineAt;
  const completionRecord = complete
    ? {
        customerId: trial.customerId,
        productId: trial.productId,
        trialStartedAt: trial.startedAt,
        cancelledAt,
        deadlineAt,
        completedAt: Math.max(...completionByStore.values()),
        stores: requiredStores,
      }
    : null;

  return {
    status: complete ? 'complete' : overdue ? 'overdue' : 'incomplete',
    trialCapacity,
    trialIdentity: {
      customerId: trial.customerId,
      productId: trial.productId,
      installationId: trial.installationId,
      startedAt: trial.startedAt,
      cancelledAt,
    },
    deadlineAt,
    overdue,
    missingStores,
    unresolvedHolds,
    completionRecord,
  };
}
