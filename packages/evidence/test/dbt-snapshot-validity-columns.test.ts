import { describe, expect, it } from 'vitest';
import { reviewDbtSnapshotValidityColumns } from '../src/dbt-snapshot-validity-columns.js';

const snapshot = (
  unique_id: string,
  validity_start: string | null,
  validity_end: string | null,
) => ({ unique_id, validity_start, validity_end });
const reference = (model_id: string, snapshot_id: string, column_name: string) => ({
  model_id,
  snapshot_id,
  column_name,
});
const review = (overrides: Record<string, unknown> = {}) =>
  reviewDbtSnapshotValidityColumns({
    before: [snapshot('snapshot.pkg.orders', 'valid_from', 'valid_to')],
    after: [snapshot('snapshot.pkg.orders', 'started_at', 'ended_at')],
    beforeReferences: [
      reference('model.pkg.report', 'snapshot.pkg.orders', 'valid_from'),
      reference('model.pkg.report', 'snapshot.pkg.orders', 'valid_to'),
    ],
    afterReferences: [
      reference('model.pkg.report', 'snapshot.pkg.orders', 'started_at'),
      reference('model.pkg.report', 'snapshot.pkg.orders', 'ended_at'),
    ],
    snapshotInventoriesComplete: true,
    lineageComplete: true,
    columnInventoriesComplete: true,
    ...overrides,
  } as never);

describe('reviewDbtSnapshotValidityColumns', () => {
  it('joins snapshots by unique ID across packages and recognizes migrated consumers', () => {
    const result = review({
      before: [
        snapshot('snapshot.alpha.orders', 'old_start', 'old_end'),
        snapshot('snapshot.beta.orders', 'valid_from', 'valid_to'),
      ],
      after: [
        snapshot('snapshot.alpha.orders', 'new_start', 'new_end'),
        snapshot('snapshot.beta.orders', 'valid_from', 'valid_to'),
      ],
      beforeReferences: [reference('model.alpha.report', 'snapshot.alpha.orders', 'old_start')],
      afterReferences: [reference('model.alpha.report', 'snapshot.alpha.orders', 'new_start')],
    });
    expect(result.assessments.map(({ unique_id, status }) => [unique_id, status])).toEqual([
      ['snapshot.alpha.orders', 'renamed-migrated'],
      ['snapshot.beta.orders', 'unchanged'],
    ]);
  });

  it('highlights retained consumers that still reference a removed effective column', () => {
    const result = review({
      afterReferences: [
        reference('model.pkg.report', 'snapshot.pkg.orders', 'valid_from'),
        reference('model.pkg.report', 'snapshot.pkg.orders', 'ended_at'),
      ],
    });
    expect(result.assessments[0]).toMatchObject({
      status: 'stale-consumer',
      staleReferences: [
        {
          model_id: 'model.pkg.report',
          removed_column: 'valid_from',
          replacement_column: 'started_at',
        },
      ],
    });
  });

  it('uses explicit effective aliases and accepts corrected consumers', () => {
    const result = review({
      before: [snapshot('snapshot.pkg.orders', 'created_alias', 'changed_alias')],
      after: [snapshot('snapshot.pkg.orders', 'new_created_alias', 'new_changed_alias')],
      beforeReferences: [reference('model.pkg.report', 'snapshot.pkg.orders', 'created_alias')],
      afterReferences: [reference('model.pkg.report', 'snapshot.pkg.orders', 'new_created_alias')],
    });
    expect(result.assessments[0]?.status).toBe('renamed-migrated');
  });

  it('separates missing lineage and incomplete column inventories', () => {
    expect(review({ lineageComplete: false }).assessments[0]?.status).toBe('incomplete-lineage');
    expect(
      review({
        columnInventoriesComplete: false,
      }).assessments[0]?.status,
    ).toBe('incomplete-columns');
    expect(review({ snapshotInventoriesComplete: false }).assessments[0]?.status).toBe(
      'incomplete-columns',
    );
  });

  it('marks unchanged effective names unchanged regardless of consumer inventory', () => {
    const result = review({ after: [snapshot('snapshot.pkg.orders', 'valid_from', 'valid_to')] });
    expect(result.assessments[0]?.status).toBe('unchanged');
  });
});
