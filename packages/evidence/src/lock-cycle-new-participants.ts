import { type LockOrderObservation } from './lock-order-inversions.js';
import { findLockCycleWitnesses, type LockCycleWitness } from './lock-cycle-witnesses.js';
import { NormalizationError } from './sarif.js';

export interface LockCycleSnapshot {
  readonly complete: boolean;
  readonly observations: readonly LockOrderObservation[];
}

export interface LockCycleNewParticipantFinding {
  readonly componentLocks: readonly string[];
  readonly newComponentLocks: readonly string[];
  readonly newCycleLocks: readonly string[];
  readonly newNonWitnessComponentLocks: readonly string[];
  readonly headWitness: LockCycleWitness;
  readonly evidenceLevel: 'model_inferred';
}

export interface LockCycleNewParticipantsResult {
  readonly status: 'complete' | 'insufficient';
  readonly evidenceLevel: 'model_inferred';
  readonly baseComplete: boolean;
  readonly headComplete: boolean;
  readonly baseTruncated: boolean;
  readonly headTruncated: boolean;
  readonly findings: readonly LockCycleNewParticipantFinding[];
  readonly summary: string;
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Compares two RaceWatch lock-order snapshots using `findLockCycleWitnesses`
 * and reports locks that newly appear in head `componentLocks` relative to
 * the union of base `componentLocks` across returned multi-actor witnesses.
 *
 * This is an internal, advisory Tier 0 check. It compares only returned
 * witness sets by caller-supplied canonical lock identity, never infers
 * historical absence from a missing witness, and never parses summary prose.
 * Incomplete or truncated snapshots are reported as `insufficient`.
 * Observed lock order alone cannot establish a runtime deadlock.
 */
export function findLockCycleNewParticipants(input: {
  readonly base: LockCycleSnapshot;
  readonly head: LockCycleSnapshot;
}): LockCycleNewParticipantsResult {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new NormalizationError('invalid_input');
  }

  const baseResult = findLockCycleWitnesses(input.base);
  const headResult = findLockCycleWitnesses(input.head);

  if (
    !baseResult.complete ||
    !headResult.complete ||
    baseResult.truncated ||
    headResult.truncated
  ) {
    return Object.freeze({
      status: 'insufficient',
      evidenceLevel: 'model_inferred',
      baseComplete: baseResult.complete,
      headComplete: headResult.complete,
      baseTruncated: baseResult.truncated,
      headTruncated: headResult.truncated,
      findings: Object.freeze([]),
      summary:
        'Lock cycle inventory is incomplete or truncated; newly participating locks cannot be determined from the compared snapshots. Observed lock order alone cannot establish a runtime deadlock.',
    });
  }

  const baseComponentLocks = new Set<string>();
  for (const witness of baseResult.findings) {
    for (const lock of witness.componentLocks) {
      baseComponentLocks.add(lock);
    }
  }

  const findings: LockCycleNewParticipantFinding[] = [];
  for (const witness of headResult.findings) {
    const newComponentLocks = [...new Set(witness.componentLocks)]
      .filter((lock) => !baseComponentLocks.has(lock))
      .sort(compareText);
    if (newComponentLocks.length === 0) continue;

    const cycleLockSet = new Set(witness.cycleLocks);
    const newCycleLocks = newComponentLocks.filter((lock) => cycleLockSet.has(lock));
    const newNonWitnessComponentLocks = newComponentLocks.filter((lock) => !cycleLockSet.has(lock));

    findings.push(
      Object.freeze({
        componentLocks: Object.freeze([...witness.componentLocks]),
        newComponentLocks: Object.freeze(newComponentLocks),
        newCycleLocks: Object.freeze(newCycleLocks),
        newNonWitnessComponentLocks: Object.freeze(newNonWitnessComponentLocks),
        headWitness: witness,
        evidenceLevel: 'model_inferred',
      }),
    );
  }

  const newLockCount = findings.reduce(
    (total, finding) => total + finding.newComponentLocks.length,
    0,
  );
  const summary =
    findings.length === 0
      ? 'No locks newly appeared in reported multi-actor cyclic components between the compared complete snapshots; observed lock order alone cannot establish a runtime deadlock.'
      : `Observed ${newLockCount} lock${newLockCount === 1 ? '' : 's'} newly present in ${findings.length} reported multi-actor cyclic component${findings.length === 1 ? '' : 's'} relative to the base returned witness set; observed lock order alone cannot establish a runtime deadlock.`;

  return Object.freeze({
    status: 'complete',
    evidenceLevel: 'model_inferred',
    baseComplete: true,
    headComplete: true,
    baseTruncated: false,
    headTruncated: false,
    findings: Object.freeze(findings),
    summary,
  });
}
