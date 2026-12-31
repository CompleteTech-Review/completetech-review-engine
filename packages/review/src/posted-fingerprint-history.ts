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

interface ReceiptSnapshot {
  readonly receiptId: string;
  readonly tenantId: unknown;
  readonly repository: unknown;
  readonly pullRequestNumber: unknown;
  readonly algorithm: unknown;
  readonly anchorCodec: unknown;
  readonly fingerprint: unknown;
  readonly placement: unknown;
  readonly outcome: unknown;
}

/** Project caller-authorized receipt observations into planner history. */
export function projectPostedFingerprintHistory(
  batch: PostedFingerprintReceiptBatch,
): PostedFingerprintHistoryProjection {
  if (!batch || typeof batch !== 'object') return { status: 'blocked', reason: 'incomplete' };

  let tenantId: unknown;
  let repository: unknown;
  let pullRequestNumber: unknown;
  let algorithm: unknown;
  let anchorCodec: unknown;
  let complete: unknown;
  let observations: unknown;
  try {
    tenantId = batch.tenantId;
    repository = batch.repository;
    pullRequestNumber = batch.pullRequestNumber;
    algorithm = batch.algorithm;
    anchorCodec = batch.anchorCodec;
    complete = batch.complete;
    observations = batch.observations;
  } catch {
    return { status: 'blocked', reason: 'invalid' };
  }
  if (complete !== true) return { status: 'blocked', reason: 'incomplete' };
  if (
    !nonempty(tenantId) ||
    !nonempty(repository) ||
    !Number.isSafeInteger(pullRequestNumber) ||
    (pullRequestNumber as number) <= 0 ||
    !nonempty(algorithm) ||
    !nonempty(anchorCodec) ||
    !Array.isArray(observations)
  ) {
    return { status: 'blocked', reason: 'invalid' };
  }

  const snapshots: ReceiptSnapshot[] = [];
  try {
    const inventoryExtent = observations.length;
    const inventory: unknown[] = [];
    for (let index = 0; index < inventoryExtent; index += 1) {
      if (!Object.hasOwn(observations, index)) return { status: 'blocked', reason: 'invalid' };
      inventory.push(observations[index]);
    }

    const membershipIsStable = (): boolean => {
      if (observations.length !== inventoryExtent) return false;
      for (let index = 0; index < inventoryExtent; index += 1) {
        if (!Object.hasOwn(observations, index) || observations[index] !== inventory[index]) {
          return false;
        }
      }
      return true;
    };

    if (!membershipIsStable()) return { status: 'blocked', reason: 'invalid' };
    for (const candidate of inventory) {
      const observation = candidate as PostedFingerprintReceiptObservation | null;
      if (!observation || typeof observation !== 'object') {
        return { status: 'blocked', reason: 'invalid' };
      }
      const receiptId = observation.receiptId;
      snapshots.push({
        receiptId,
        tenantId: observation.tenantId,
        repository: observation.repository,
        pullRequestNumber: observation.pullRequestNumber,
        algorithm: observation.algorithm,
        anchorCodec: observation.anchorCodec,
        fingerprint: observation.fingerprint,
        placement: observation.placement,
        outcome: observation.outcome,
      });
      if (!membershipIsStable()) return { status: 'blocked', reason: 'invalid' };
    }
  } catch {
    return { status: 'blocked', reason: 'invalid' };
  }

  const receipts = new Map<string, ReceiptSnapshot>();
  const fingerprints = new Set<string>();
  let ambiguous = false;
  for (const observation of snapshots) {
    if (
      !nonempty(observation.receiptId) ||
      observation.tenantId !== tenantId ||
      !sameRepository(observation.repository, repository) ||
      observation.pullRequestNumber !== pullRequestNumber ||
      observation.algorithm !== algorithm ||
      observation.anchorCodec !== anchorCodec ||
      !nonempty(observation.fingerprint) ||
      (observation.placement !== 'inline' && observation.placement !== 'summary') ||
      !['confirmed', 'planned', 'failed', 'ambiguous'].includes(observation.outcome as string)
    ) {
      return { status: 'blocked', reason: 'invalid' };
    }
    const prior = receipts.get(observation.receiptId);
    if (prior && !sameObservation(prior, observation)) {
      return { status: 'blocked', reason: 'conflict' };
    }
    receipts.set(observation.receiptId, observation);
    if (observation.outcome === 'ambiguous') ambiguous = true;
    if (observation.outcome === 'confirmed' && observation.placement === 'inline') {
      fingerprints.add(observation.fingerprint);
    }
  }
  if (ambiguous) return { status: 'blocked', reason: 'ambiguous' };

  return {
    status: 'projected',
    history: {
      tenantId,
      repository,
      pullRequestNumber: pullRequestNumber as number,
      fingerprintIdentity: { algorithm, anchorCodec },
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

function sameObservation(left: ReceiptSnapshot, right: ReceiptSnapshot): boolean {
  return (
    left.tenantId === right.tenantId &&
    sameRepository(left.repository, right.repository as string) &&
    left.pullRequestNumber === right.pullRequestNumber &&
    left.algorithm === right.algorithm &&
    left.anchorCodec === right.anchorCodec &&
    left.fingerprint === right.fingerprint &&
    left.placement === right.placement &&
    left.outcome === right.outcome
  );
}
