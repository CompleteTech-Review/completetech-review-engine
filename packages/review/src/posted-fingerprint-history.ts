import type { PostedFingerprintHistory } from './publisher.js';

export type PostedFingerprintReceiptOutcome = 'confirmed' | 'planned' | 'failed' | 'ambiguous';

export interface PostedFingerprintReceiptObservation {
  readonly receiptId: string;
  readonly tenantId: string;
  readonly repository: string;
  readonly pullRequestNumber: number;
  readonly algorithm: string;
  readonly anchorCodec: string;
  readonly fingerprint: string;
  readonly placement: 'inline' | 'summary';
  readonly outcome: PostedFingerprintReceiptOutcome;
}

export interface PostedFingerprintReceiptBatch {
  readonly tenantId: string;
  readonly repository: string;
  readonly pullRequestNumber: number;
  readonly algorithm: string;
  readonly anchorCodec: string;
  readonly complete: boolean;
  readonly observations: readonly PostedFingerprintReceiptObservation[];
}

export type PostedFingerprintHistoryProjection =
  | { readonly status: 'projected'; readonly history: PostedFingerprintHistory }
  | {
      readonly status: 'blocked';
      readonly reason: 'incomplete' | 'ambiguous' | 'invalid' | 'conflict';
    };

/** Project caller-authorized receipt observations into planner history. */
export function projectPostedFingerprintHistory(
  batch: PostedFingerprintReceiptBatch,
): PostedFingerprintHistoryProjection {
  if (!batch || typeof batch !== 'object' || batch.complete !== true) {
    return { status: 'blocked', reason: 'incomplete' };
  }
  if (
    !nonempty(batch.tenantId) ||
    !nonempty(batch.repository) ||
    !Number.isSafeInteger(batch.pullRequestNumber) ||
    batch.pullRequestNumber <= 0 ||
    !nonempty(batch.algorithm) ||
    !nonempty(batch.anchorCodec) ||
    !Array.isArray(batch.observations)
  ) {
    return { status: 'blocked', reason: 'invalid' };
  }

  const receipts = new Map<string, PostedFingerprintReceiptObservation>();
  const fingerprints = new Set<string>();
  for (const observation of batch.observations) {
    if (
      !observation ||
      typeof observation !== 'object' ||
      !nonempty(observation.receiptId) ||
      observation.tenantId !== batch.tenantId ||
      !sameRepository(observation.repository, batch.repository) ||
      observation.pullRequestNumber !== batch.pullRequestNumber ||
      observation.algorithm !== batch.algorithm ||
      observation.anchorCodec !== batch.anchorCodec ||
      !nonempty(observation.fingerprint) ||
      (observation.placement !== 'inline' && observation.placement !== 'summary') ||
      !['confirmed', 'planned', 'failed', 'ambiguous'].includes(observation.outcome)
    ) {
      return { status: 'blocked', reason: 'invalid' };
    }
    const prior = receipts.get(observation.receiptId);
    if (prior && !sameObservation(prior, observation)) {
      return { status: 'blocked', reason: 'conflict' };
    }
    receipts.set(observation.receiptId, observation);
    if (observation.outcome === 'ambiguous') {
      return { status: 'blocked', reason: 'ambiguous' };
    }
    if (observation.outcome === 'confirmed' && observation.placement === 'inline') {
      fingerprints.add(observation.fingerprint);
    }
  }

  return {
    status: 'projected',
    history: {
      tenantId: batch.tenantId,
      repository: batch.repository,
      pullRequestNumber: batch.pullRequestNumber,
      fingerprintIdentity: { algorithm: batch.algorithm, anchorCodec: batch.anchorCodec },
      fingerprints: [...fingerprints],
    },
  };
}

function nonempty(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function sameRepository(left: unknown, right: string): boolean {
  return typeof left === 'string' && left.toLowerCase() === right.toLowerCase();
}

function sameObservation(
  left: PostedFingerprintReceiptObservation,
  right: PostedFingerprintReceiptObservation,
): boolean {
  return (
    left.tenantId === right.tenantId &&
    sameRepository(left.repository, right.repository) &&
    left.pullRequestNumber === right.pullRequestNumber &&
    left.algorithm === right.algorithm &&
    left.anchorCodec === right.anchorCodec &&
    left.fingerprint === right.fingerprint &&
    left.placement === right.placement &&
    left.outcome === right.outcome
  );
}
