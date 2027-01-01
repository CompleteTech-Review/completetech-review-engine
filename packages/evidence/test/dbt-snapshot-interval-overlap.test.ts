import { describe, expect, it } from 'vitest';
import {
  DBT_SNAPSHOT_INTERVAL_OVERLAP_VERSION,
  reviewDbtSnapshotIntervalOverlap,
  type DbtSnapshotIntervalConsumer,
  type DbtSnapshotIntervalSnapshot,
} from '../src/dbt-snapshot-interval-overlap.js';

const snapshot = (
  uniqueId: string,
  lowerInclusive: boolean | null,
  upperInclusive: boolean | null,
  options: Partial<
    Pick<
      DbtSnapshotIntervalSnapshot,
      'enabled' | 'contiguousBoundaries' | 'validFromColumn' | 'validToColumn' | 'source'
    >
  > = {},
): DbtSnapshotIntervalSnapshot => ({
  uniqueId,
  enabled: options.enabled ?? true,
  validFromColumn:
    options.validFromColumn === undefined ? 'dbt_valid_from' : options.validFromColumn,
  validToColumn: options.validToColumn === undefined ? 'dbt_valid_to' : options.validToColumn,
  lowerInclusive,
  upperInclusive,
  contiguousBoundaries:
    options.contiguousBoundaries === undefined ? true : options.contiguousBoundaries,
  source: options.source ?? { file: 'snapshots.yml', line: 10 },
});

const consumer = (
  consumerId: string,
  snapshotId: string,
  lowerInclusive: boolean | null,
  upperInclusive: boolean | null,
  options: Partial<
    Pick<DbtSnapshotIntervalConsumer, 'enabled' | 'validFromColumn' | 'validToColumn' | 'source'>
  > = {},
): DbtSnapshotIntervalConsumer => ({
  consumerId,
  snapshotId,
  enabled: options.enabled ?? true,
  validFromColumn:
    options.validFromColumn === undefined ? 'dbt_valid_from' : options.validFromColumn,
  validToColumn: options.validToColumn === undefined ? 'dbt_valid_to' : options.validToColumn,
  lowerInclusive,
  upperInclusive,
  source: options.source ?? { file: 'models/mart.yml', line: 20 },
});

describe('reviewDbtSnapshotIntervalOverlap', () => {
  it('detects a newly ambiguous join when snapshot validity changes from half-open to closed', () => {
    const report = reviewDbtSnapshotIntervalOverlap({
      before: {
        snapshots: [snapshot('snapshot.pkg.orders', true, false)],
        consumers: [consumer('model.pkg.order_pit', 'snapshot.pkg.orders', true, true)],
      },
      after: {
        snapshots: [snapshot('snapshot.pkg.orders', true, true)],
        consumers: [consumer('model.pkg.order_pit', 'snapshot.pkg.orders', true, true)],
      },
    });

    expect(report).toEqual({
      validatorVersion: DBT_SNAPSHOT_INTERVAL_OVERLAP_VERSION,
      evidenceLevel: 'model_inferred',
      conditionalOnSuppliedModel: true,
      assessments: [
        {
          consumerId: 'model.pkg.order_pit',
          beforeSnapshotId: 'snapshot.pkg.orders',
          afterSnapshotId: 'snapshot.pkg.orders',
          status: 'overlap-introduced',
          beforeMatchCount: 1,
          afterMatchCount: 2,
          beforeSource: { file: 'models/mart.yml', line: 20 },
          afterSource: { file: 'models/mart.yml', line: 20 },
          evidenceLevel: 'model_inferred',
        },
      ],
    });
  });

  it('distinguishes half-open, closed, and open intervals and separates overlaps from gaps', () => {
    const report = reviewDbtSnapshotIntervalOverlap({
      before: {
        snapshots: [
          snapshot('snapshot.pkg.half_left', true, false),
          snapshot('snapshot.pkg.half_right', false, true),
          snapshot('snapshot.pkg.to_open', true, false),
          snapshot('snapshot.pkg.from_open', false, false),
          snapshot('snapshot.pkg.stay_open', false, false),
          snapshot('snapshot.pkg.resolve_overlap', true, true),
        ],
        consumers: [
          consumer('model.pkg.c_half_left', 'snapshot.pkg.half_left', true, false),
          consumer('model.pkg.c_half_right', 'snapshot.pkg.half_right', false, true),
          consumer('model.pkg.c_gap_new', 'snapshot.pkg.to_open', true, false),
          consumer('model.pkg.c_gap_fixed', 'snapshot.pkg.from_open', false, false),
          consumer('model.pkg.c_gap_existing', 'snapshot.pkg.stay_open', false, false),
          consumer('model.pkg.c_overlap_fixed', 'snapshot.pkg.resolve_overlap', true, true),
        ],
      },
      after: {
        snapshots: [
          snapshot('snapshot.pkg.half_left', true, false),
          snapshot('snapshot.pkg.half_right', false, true),
          snapshot('snapshot.pkg.to_open', false, false),
          snapshot('snapshot.pkg.from_open', true, false),
          snapshot('snapshot.pkg.stay_open', false, false),
          snapshot('snapshot.pkg.resolve_overlap', true, false),
        ],
        consumers: [
          consumer('model.pkg.c_half_left', 'snapshot.pkg.half_left', true, false),
          consumer('model.pkg.c_half_right', 'snapshot.pkg.half_right', false, true),
          consumer('model.pkg.c_gap_new', 'snapshot.pkg.to_open', true, false),
          consumer('model.pkg.c_gap_fixed', 'snapshot.pkg.from_open', true, false),
          consumer('model.pkg.c_gap_existing', 'snapshot.pkg.stay_open', false, false),
          consumer('model.pkg.c_overlap_fixed', 'snapshot.pkg.resolve_overlap', true, true),
        ],
      },
    });

    expect(
      report.assessments.map(({ consumerId, status, beforeMatchCount, afterMatchCount }) => ({
        consumerId,
        status,
        beforeMatchCount,
        afterMatchCount,
      })),
    ).toEqual([
      {
        consumerId: 'model.pkg.c_gap_existing',
        status: 'existing-gap',
        beforeMatchCount: 0,
        afterMatchCount: 0,
      },
      {
        consumerId: 'model.pkg.c_gap_fixed',
        status: 'gap-resolved',
        beforeMatchCount: 0,
        afterMatchCount: 1,
      },
      {
        consumerId: 'model.pkg.c_gap_new',
        status: 'gap-introduced',
        beforeMatchCount: 1,
        afterMatchCount: 0,
      },
      {
        consumerId: 'model.pkg.c_half_left',
        status: 'unchanged',
        beforeMatchCount: 1,
        afterMatchCount: 1,
      },
      {
        consumerId: 'model.pkg.c_half_right',
        status: 'unchanged',
        beforeMatchCount: 1,
        afterMatchCount: 1,
      },
      {
        consumerId: 'model.pkg.c_overlap_fixed',
        status: 'overlap-resolved',
        beforeMatchCount: 2,
        afterMatchCount: 1,
      },
    ]);
  });

  it('reports an existing overlap separately from a newly introduced overlap', () => {
    const report = reviewDbtSnapshotIntervalOverlap({
      before: {
        snapshots: [snapshot('snapshot.pkg.orders', true, true)],
        consumers: [consumer('model.pkg.order_pit', 'snapshot.pkg.orders', true, true)],
      },
      after: {
        snapshots: [snapshot('snapshot.pkg.orders', true, true)],
        consumers: [consumer('model.pkg.order_pit', 'snapshot.pkg.orders', true, true)],
      },
    });

    expect(report.assessments[0]).toMatchObject({
      status: 'existing-overlap',
      beforeMatchCount: 2,
      afterMatchCount: 2,
    });
  });

  it('does not report an overlap when a simultaneous consumer correction preserves a single match', () => {
    const report = reviewDbtSnapshotIntervalOverlap({
      before: {
        snapshots: [snapshot('snapshot.pkg.orders', true, false)],
        consumers: [consumer('model.pkg.order_pit', 'snapshot.pkg.orders', true, true)],
      },
      after: {
        snapshots: [snapshot('snapshot.pkg.orders', true, true)],
        consumers: [consumer('model.pkg.order_pit', 'snapshot.pkg.orders', true, false)],
      },
    });

    expect(report.assessments[0]).toMatchObject({
      status: 'unchanged',
      beforeMatchCount: 1,
      afterMatchCount: 1,
    });
  });

  it('keeps different snapshots sharing column names isolated by exact identity', () => {
    const before = {
      snapshots: [
        snapshot('snapshot.beta.orders', true, true),
        snapshot('snapshot.alpha.orders', true, false),
      ],
      consumers: [
        consumer('model.beta.pit', 'snapshot.beta.orders', true, false),
        consumer('model.alpha.pit', 'snapshot.alpha.orders', true, true),
      ],
    };
    const after = {
      snapshots: [
        snapshot('snapshot.beta.orders', true, true),
        snapshot('snapshot.alpha.orders', true, true),
      ],
      consumers: [
        consumer('model.beta.pit', 'snapshot.beta.orders', true, false),
        consumer('model.alpha.pit', 'snapshot.alpha.orders', true, true),
      ],
    };

    const first = reviewDbtSnapshotIntervalOverlap({ before, after });
    const reordered = reviewDbtSnapshotIntervalOverlap({
      before: {
        snapshots: [...before.snapshots].reverse(),
        consumers: [...before.consumers].reverse(),
      },
      after: {
        snapshots: [...after.snapshots].reverse(),
        consumers: [...after.consumers].reverse(),
      },
    });

    expect(first).toEqual(reordered);
    expect(first.assessments.map(({ consumerId, status }) => [consumerId, status])).toEqual([
      ['model.alpha.pit', 'overlap-introduced'],
      ['model.beta.pit', 'unchanged'],
    ]);
  });

  it('marks unknown boundary lineage, missing snapshots, and column mismatches inconclusive', () => {
    const report = reviewDbtSnapshotIntervalOverlap({
      before: {
        snapshots: [
          snapshot('snapshot.pkg.unknown_boundary', true, true, { contiguousBoundaries: null }),
          snapshot('snapshot.pkg.non_contiguous', true, true, { contiguousBoundaries: false }),
          snapshot('snapshot.pkg.unknown_bound', true, null),
          snapshot('snapshot.pkg.col_mismatch', true, true),
          snapshot('snapshot.pkg.disabled_snap', true, false, { enabled: false }),
        ],
        consumers: [
          consumer('model.pkg.c1', 'snapshot.pkg.unknown_boundary', true, true),
          consumer('model.pkg.c2', 'snapshot.pkg.non_contiguous', true, true),
          consumer('model.pkg.c3', 'snapshot.pkg.unknown_bound', true, true),
          consumer('model.pkg.c4', 'snapshot.pkg.col_mismatch', true, true, {
            validToColumn: 'effective_to',
          }),
          consumer('model.pkg.c5', 'snapshot.pkg.missing', true, true),
          consumer('model.pkg.c6', 'snapshot.pkg.disabled_snap', true, true),
        ],
      },
      after: {
        snapshots: [
          snapshot('snapshot.pkg.unknown_boundary', true, true, { contiguousBoundaries: true }),
          snapshot('snapshot.pkg.non_contiguous', true, true, { contiguousBoundaries: true }),
          snapshot('snapshot.pkg.unknown_bound', true, true),
          snapshot('snapshot.pkg.col_mismatch', true, true),
          snapshot('snapshot.pkg.disabled_snap', true, true),
        ],
        consumers: [
          consumer('model.pkg.c1', 'snapshot.pkg.unknown_boundary', true, true),
          consumer('model.pkg.c2', 'snapshot.pkg.non_contiguous', true, true),
          consumer('model.pkg.c3', 'snapshot.pkg.unknown_bound', true, true),
          consumer('model.pkg.c4', 'snapshot.pkg.col_mismatch', true, true, {
            validToColumn: 'effective_to',
          }),
          consumer('model.pkg.c5', 'snapshot.pkg.missing', true, true),
          consumer('model.pkg.c6', 'snapshot.pkg.disabled_snap', true, true),
        ],
      },
    });

    expect(
      report.assessments.map(({ consumerId, status, beforeMatchCount }) => [
        consumerId,
        status,
        beforeMatchCount,
      ]),
    ).toEqual([
      ['model.pkg.c1', 'inconclusive', null],
      ['model.pkg.c2', 'inconclusive', null],
      ['model.pkg.c3', 'inconclusive', null],
      ['model.pkg.c4', 'inconclusive', null],
      ['model.pkg.c5', 'inconclusive', null],
      ['model.pkg.c6', 'disabled', null],
    ]);
  });

  it('assesses retained consumers only and rejects invalid, duplicate, or oversized inputs', () => {
    expect(
      reviewDbtSnapshotIntervalOverlap({
        before: {
          snapshots: [snapshot('snapshot.pkg.orders', true, false)],
          consumers: [consumer('model.pkg.removed', 'snapshot.pkg.orders', true, false)],
        },
        after: {
          snapshots: [snapshot('snapshot.pkg.orders', true, true)],
          consumers: [consumer('model.pkg.added', 'snapshot.pkg.orders', true, true)],
        },
      }).assessments,
    ).toEqual([]);

    expect(() =>
      reviewDbtSnapshotIntervalOverlap({
        before: {
          snapshots: [snapshot('bad id', true, false)],
          consumers: [],
        },
        after: { snapshots: [], consumers: [] },
      }),
    ).toThrow('invalid dbt snapshot interval-overlap input');

    expect(() =>
      reviewDbtSnapshotIntervalOverlap({
        before: {
          snapshots: [
            snapshot('snapshot.pkg.dup', true, false),
            snapshot('snapshot.pkg.dup', true, true),
          ],
          consumers: [],
        },
        after: { snapshots: [], consumers: [] },
      }),
    ).toThrow('invalid dbt snapshot interval-overlap input');

    const tooMany = Array.from({ length: 1001 }, (_, index) =>
      snapshot(`snapshot.pkg.s${index}`, true, false),
    );
    expect(() =>
      reviewDbtSnapshotIntervalOverlap({
        before: { snapshots: tooMany, consumers: [] },
        after: { snapshots: [], consumers: [] },
      }),
    ).toThrow('invalid dbt snapshot interval-overlap input');
  });
});
