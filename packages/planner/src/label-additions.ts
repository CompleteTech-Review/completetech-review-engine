import { planObjectDiff, type ApprovedObject, type InventorySnapshot } from './plan-object-diff.js';

export type LabelAddition = Readonly<{
  key: `label:${string}`;
  digest: string;
}>;

export type LabelProposal =
  | Readonly<{ status: 'create'; key: `label:${string}`; digest: string }>
  | Readonly<{ status: 'reused'; key: `label:${string}`; digest: string; id: string }>
  | Readonly<{
      status: 'review';
      key: `label:${string}`;
      digest: string;
      id: string;
      existingDigest: string;
    }>;

/** Proposes additive label work from caller-approved entries and a complete repository snapshot. */
export function planLabelAdditions(
  repository: string,
  approved: readonly LabelAddition[],
  inventory: InventorySnapshot,
): LabelProposal[] {
  if (!Array.isArray(approved) || approved.some((entry) => !entry?.key.startsWith('label:'))) {
    throw new Error('approved entries must be labels');
  }
  const diff = planObjectDiff(repository, approved as readonly ApprovedObject[], inventory);
  return diff.map((entry) => {
    if (entry.action === 'create')
      return { status: 'create', key: entry.key as `label:${string}`, digest: entry.digest };
    if (entry.action === 'no_op')
      return {
        status: 'reused',
        key: entry.key as `label:${string}`,
        digest: entry.digest,
        id: entry.id,
      };
    const existing = inventory.objects.find((object) => object.key === entry.key)!;
    return {
      status: 'review',
      key: entry.key as `label:${string}`,
      digest: entry.digest,
      id: entry.id,
      existingDigest: existing.digest,
    };
  });
}
