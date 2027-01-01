import { planLabelAdditions, type LabelAddition, type LabelProposal } from './label-additions.js';
import type { InventorySnapshot } from './plan-object-diff.js';

export type LabelObservation = Readonly<{
  key: `label:${string}`;
  expectedId?: string;
  expectedDigest: string;
}>;

export type LabelPreservationResult = Readonly<{
  proposals: readonly LabelProposal[];
  missing: readonly LabelObservation[];
  replaced: readonly Readonly<{ key: `label:${string}`; expectedId: string; observedId: string }>[];
  modified: readonly Readonly<{
    key: `label:${string}`;
    id: string;
    expectedDigest: string;
    observedDigest: string;
  }>[];
  unresolvedConflicts: readonly Readonly<{
    key: `label:${string}`;
    expectedDigest: string;
    existingDigest: string;
  }>[];
  verifiedCreations: readonly Readonly<{ key: `label:${string}`; id: string; digest: string }>[];
  complete: boolean;
}>;

function validateFreshInventory(repository: string, inventory: InventorySnapshot): void {
  if (!inventory || inventory.repository !== repository) throw new Error('repository mismatch');
  if (inventory.complete !== true || !Array.isArray(inventory.objects))
    throw new Error('inventory must be complete');
  const keys = new Set<string>();
  const ids = new Set<string>();
  for (const object of inventory.objects) {
    if (
      !object ||
      typeof object.key !== 'string' ||
      typeof object.digest !== 'string' ||
      !object.digest ||
      typeof object.id !== 'string' ||
      !object.id ||
      object.id.trim() !== object.id ||
      !/^(?:label|issue|milestone|sub_issue|blocked_by):\s*\S/.test(object.key)
    ) {
      throw new Error('invalid inventory object');
    }
    if (keys.has(object.key)) throw new Error('duplicate inventory key');
    if (ids.has(object.id)) throw new Error('duplicate inventory identity');
    keys.add(object.key);
    ids.add(object.id);
  }
}

/** Replans from the prior complete observation, then compares it with a fresh complete readback. */
export function verifyPlannerLabelPreservation(
  repository: string,
  approved: readonly LabelAddition[],
  prior: InventorySnapshot,
  fresh: InventorySnapshot,
): LabelPreservationResult {
  const proposals = planLabelAdditions(repository, approved, prior);
  validateFreshInventory(repository, fresh);
  const priorLabels = prior.objects.filter((object) => object.key.startsWith('label:'));
  const freshLabels = new Map(
    fresh.objects
      .filter((object) => object.key.startsWith('label:'))
      .map((object) => [object.key, object]),
  );
  const missing: LabelObservation[] = [];
  const replaced: { key: `label:${string}`; expectedId: string; observedId: string }[] = [];
  const modified: {
    key: `label:${string}`;
    id: string;
    expectedDigest: string;
    observedDigest: string;
  }[] = [];

  for (const expected of priorLabels) {
    const observed = freshLabels.get(expected.key);
    if (!observed) {
      missing.push({
        key: expected.key as `label:${string}`,
        expectedId: expected.id,
        expectedDigest: expected.digest,
      });
    } else if (observed.id !== expected.id) {
      replaced.push({
        key: expected.key as `label:${string}`,
        expectedId: expected.id,
        observedId: observed.id,
      });
    } else if (observed.digest !== expected.digest) {
      modified.push({
        key: expected.key as `label:${string}`,
        id: observed.id,
        expectedDigest: expected.digest,
        observedDigest: observed.digest,
      });
    }
  }

  const unresolvedConflicts = proposals.flatMap((proposal) =>
    proposal.status === 'review'
      ? [
          {
            key: proposal.key,
            expectedDigest: proposal.digest,
            existingDigest: proposal.existingDigest,
          },
        ]
      : [],
  );
  const verifiedCreations: { key: `label:${string}`; id: string; digest: string }[] = [];
  for (const proposal of proposals) {
    if (proposal.status !== 'create') continue;
    const observed = freshLabels.get(proposal.key);
    if (!observed) {
      missing.push({ key: proposal.key, expectedDigest: proposal.digest });
    } else if (observed.digest !== proposal.digest) {
      modified.push({
        key: proposal.key,
        id: observed.id,
        expectedDigest: proposal.digest,
        observedDigest: observed.digest,
      });
    } else {
      verifiedCreations.push({ key: proposal.key, id: observed.id, digest: observed.digest });
    }
  }

  return {
    proposals,
    missing,
    replaced,
    modified,
    unresolvedConflicts,
    verifiedCreations,
    complete:
      missing.length === 0 &&
      replaced.length === 0 &&
      modified.length === 0 &&
      unresolvedConflicts.length === 0 &&
      verifiedCreations.length ===
        proposals.filter((proposal) => proposal.status === 'create').length,
  };
}
