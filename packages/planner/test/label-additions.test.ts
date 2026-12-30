import { describe, expect, it } from 'vitest';
import { planLabelAdditions, type LabelAddition } from '../src/label-additions.js';
import type { InventorySnapshot } from '../src/plan-object-diff.js';

const approved: readonly LabelAddition[] = [
  { key: 'label:new', digest: 'new-v1' },
  { key: 'label:matching', digest: 'same-v1' },
  { key: 'label:changed', digest: 'wanted-v2' },
];
const inventory: InventorySnapshot = {
  repository: 'repo-1',
  complete: true,
  objects: [
    { key: 'label:matching', digest: 'same-v1', id: 'label-1' },
    { key: 'label:changed', digest: 'old-v1', id: 'label-2' },
    { key: 'label:unrelated', digest: 'other-v1', id: 'label-3' },
    { key: 'issue:unrelated', digest: 'issue-v1', id: 'issue-1' },
  ],
};

describe('offline label additions', () => {
  it('proposes only missing labels, reuses matching identities, and flags conflicts in approved order', () => {
    expect(planLabelAdditions('repo-1', approved, inventory)).toEqual([
      { status: 'create', key: 'label:new', digest: 'new-v1' },
      { status: 'reused', key: 'label:matching', digest: 'same-v1', id: 'label-1' },
      {
        status: 'review',
        key: 'label:changed',
        digest: 'wanted-v2',
        id: 'label-2',
        existingDigest: 'old-v1',
      },
    ]);
  });

  it('rejects incomplete and cross-repository inventories', () => {
    expect(() =>
      planLabelAdditions('repo-1', approved, { ...inventory, complete: false } as never),
    ).toThrow();
    expect(() => planLabelAdditions('repo-2', approved, inventory)).toThrow();
  });

  it('rejects duplicate identities anywhere in the inventory', () => {
    expect(() =>
      planLabelAdditions('repo-1', approved, {
        ...inventory,
        objects: [...inventory.objects, { key: 'issue:another', digest: 'x', id: 'label-1' }],
      }),
    ).toThrow('duplicate inventory identity');
    expect(() =>
      planLabelAdditions('repo-1', approved, {
        ...inventory,
        objects: [...inventory.objects, { key: 'label:unrelated', digest: 'x', id: 'label-4' }],
      }),
    ).toThrow('duplicate inventory key');
  });

  it('converges after observing a created label and never creates a conflicting label', () => {
    const after: InventorySnapshot = {
      repository: 'repo-1',
      complete: true,
      objects: [...inventory.objects, { key: 'label:new', digest: 'new-v1', id: 'label-4' }],
    };
    const repeated = planLabelAdditions('repo-1', approved, after);
    expect(repeated[0]).toEqual({
      status: 'reused',
      key: 'label:new',
      digest: 'new-v1',
      id: 'label-4',
    });
    expect(
      repeated.some((proposal) => proposal.status === 'create' && proposal.key === 'label:changed'),
    ).toBe(false);
    expect(repeated[2]?.status).toBe('review');
  });

  it('rejects non-label approved entries', () => {
    expect(() =>
      planLabelAdditions('repo-1', [{ key: 'issue:one', digest: 'v1' } as never], inventory),
    ).toThrow('approved entries must be labels');
  });
});
