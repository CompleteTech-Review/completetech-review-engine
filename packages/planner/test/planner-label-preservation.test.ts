import { describe, expect, it } from 'vitest';
import { verifyPlannerLabelPreservation } from '../src/planner-label-preservation.js';
import type { InventorySnapshot } from '../src/plan-object-diff.js';

const approved = [{ key: 'label:new', digest: 'new-digest' }] as const;
const prior: InventorySnapshot = {
  repository: 'repo-1',
  complete: true,
  objects: [
    { key: 'label:customer', digest: 'customer-v1', id: 'customer-id' },
    { key: 'label:conflict', digest: 'old-color-description', id: 'conflict-id' },
    { key: 'issue:unrelated', digest: 'issue-v1', id: 'issue-id' },
  ],
};
const label = (key: string, digest: string, id: string) => ({
  key: `label:${key}` as const,
  digest,
  id,
});
const fresh = (objects: InventorySnapshot['objects']): InventorySnapshot => ({
  repository: 'repo-1',
  complete: true,
  objects,
});

describe('planner label preservation readback', () => {
  it('recomputes proposals and accepts a matching rerun with an intervening customer label', () => {
    const result = verifyPlannerLabelPreservation(
      'repo-1',
      approved,
      prior,
      fresh([
        label('customer', 'customer-v1', 'customer-id'),
        label('conflict', 'old-color-description', 'conflict-id'),
        label('new', 'new-digest', 'new-id'),
        label('customer-added-during-write', 'added-v1', 'added-id'),
        { key: 'issue:unrelated', digest: 'issue-v1', id: 'issue-id' },
      ]),
    );
    expect(result.proposals[0]).toEqual({
      status: 'create',
      key: 'label:new',
      digest: 'new-digest',
    });
    expect(result.verifiedCreations).toEqual([
      { key: 'label:new', id: 'new-id', digest: 'new-digest' },
    ]);
    expect(result.complete).toBe(true);
  });

  it('reports disappearance and replacement of unrelated customer labels separately', () => {
    const result = verifyPlannerLabelPreservation(
      'repo-1',
      approved,
      prior,
      fresh([
        label('customer', 'customer-v1', 'replacement-id'),
        label('conflict', 'old-color-description', 'conflict-id'),
        label('new', 'new-digest', 'new-id'),
      ]),
    );
    expect(result.replaced).toEqual([
      { key: 'label:customer', expectedId: 'customer-id', observedId: 'replacement-id' },
    ]);
    expect(result.missing).toEqual([]);
    expect(result.complete).toBe(false);
  });

  it('reports an unrelated customer label that disappeared', () => {
    const result = verifyPlannerLabelPreservation(
      'repo-1',
      approved,
      prior,
      fresh([
        label('conflict', 'old-color-description', 'conflict-id'),
        label('new', 'new-digest', 'new-id'),
      ]),
    );
    expect(result.missing).toEqual([
      {
        key: 'label:customer',
        expectedId: 'customer-id',
        expectedDigest: 'customer-v1',
      },
    ]);
    expect(result.complete).toBe(false);
  });

  it('reports changed color or description digest and keeps prior conflict unresolved', () => {
    const result = verifyPlannerLabelPreservation(
      'repo-1',
      [{ key: 'label:conflict', digest: 'wanted-v2' }],
      prior,
      fresh([
        label('customer', 'customer-v1', 'customer-id'),
        label('conflict', 'changed-color-description', 'conflict-id'),
      ]),
    );
    expect(result.modified).toEqual([
      {
        key: 'label:conflict',
        id: 'conflict-id',
        expectedDigest: 'old-color-description',
        observedDigest: 'changed-color-description',
      },
    ]);
    expect(result.unresolvedConflicts).toEqual([
      {
        key: 'label:conflict',
        expectedDigest: 'wanted-v2',
        existingDigest: 'old-color-description',
      },
    ]);
    expect(result.complete).toBe(false);
  });

  it('keeps a prior conflict unresolved even when fresh name and digest match the proposal', () => {
    const result = verifyPlannerLabelPreservation(
      'repo-1',
      [{ key: 'label:conflict', digest: 'wanted-v2' }],
      prior,
      fresh([
        label('customer', 'customer-v1', 'customer-id'),
        label('conflict', 'wanted-v2', 'conflict-id'),
      ]),
    );
    expect(result.proposals[0]?.status).toBe('review');
    expect(result.unresolvedConflicts).toHaveLength(1);
    expect(result.complete).toBe(false);
  });

  it('rejects incomplete prior or fresh observations and duplicate observed IDs', () => {
    expect(() =>
      verifyPlannerLabelPreservation(
        'repo-1',
        approved,
        { ...prior, complete: false } as never,
        prior,
      ),
    ).toThrow();
    expect(() =>
      verifyPlannerLabelPreservation('repo-1', approved, prior, {
        ...prior,
        complete: false,
      } as never),
    ).toThrow();
    expect(() =>
      verifyPlannerLabelPreservation(
        'repo-1',
        approved,
        prior,
        fresh([label('customer', 'customer-v1', 'same-id'), label('new', 'new-digest', 'same-id')]),
      ),
    ).toThrow('duplicate inventory identity');
  });
});
