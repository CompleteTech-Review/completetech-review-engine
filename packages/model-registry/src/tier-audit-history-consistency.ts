import type { TierReadbackSnapshot } from './tier-readback.js';
import {
  assertTierReadbackAuditPinConsistency,
  projectTierReadbackAuditDiff,
  validateTierReadbackAuditSnapshot,
  type TierReadbackAuditDiff,
  type TierReadbackAuditDiffInput,
} from './tier-readback-audit-diff.js';

export const MAX_TIER_READBACK_AUDIT_HISTORY_SNAPSHOTS = 128;

export interface TierReadbackAuditHistory {
  readonly tenant: string;
  readonly diffs: readonly TierReadbackAuditDiff[];
}

const invalid = (): never => {
  throw new TypeError('Invalid tier readback audit diff');
};

/**
 * Validates a caller-ordered sequence of snapshots for a single confirmed scope
 * and returns ordered adjacent audit diffs only after the entire sequence passes.
 */
export function projectTierReadbackAuditHistory(
  snapshots: readonly TierReadbackSnapshot[],
  input: TierReadbackAuditDiffInput,
): TierReadbackAuditHistory {
  if (
    !Array.isArray(snapshots) ||
    snapshots.length < 2 ||
    snapshots.length > MAX_TIER_READBACK_AUDIT_HISTORY_SNAPSHOTS ||
    input?.sameMappingScope !== true
  )
    invalid();

  for (const snapshot of snapshots) {
    validateTierReadbackAuditSnapshot(snapshot);
  }

  const first = snapshots[0]!;
  const expectedTenant = first.tenant;
  const expectedTiers = new Set(first.tiers.map((tier) => tier.tier));

  for (let index = 1; index < snapshots.length; index += 1) {
    const snapshot = snapshots[index]!;
    if (snapshot.tenant !== expectedTenant || snapshot.tiers.length !== expectedTiers.size) {
      invalid();
    }
    for (const tier of snapshot.tiers) {
      if (!expectedTiers.has(tier.tier)) invalid();
    }
  }

  assertTierReadbackAuditPinConsistency(snapshots);

  const diffs: TierReadbackAuditDiff[] = [];
  for (let index = 1; index < snapshots.length; index += 1) {
    diffs.push(
      projectTierReadbackAuditDiff(snapshots[index - 1]!, snapshots[index]!, {
        sameMappingScope: true,
      }),
    );
  }

  return Object.freeze({
    tenant: expectedTenant,
    diffs: Object.freeze(diffs),
  });
}
