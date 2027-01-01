import { describe, expect, it } from 'vitest';
import {
  DBT_SNAPSHOT_OPEN_ROW_CONTRACT_VERSION,
  reviewDbtSnapshotOpenRowContract,
  type DbtSnapshotConsumerPredicateKind,
  type DbtSnapshotOpenRowConsumer,
  type DbtSnapshotOpenRowProducer,
  type DbtSnapshotOpenRowRepresentation,
} from '../src/dbt-snapshot-open-row-contract.js';

const producer = (
  unique_id: string,
  openRow: DbtSnapshotOpenRowRepresentation,
  line: number,
  options: { file?: string; column?: string; enabled?: boolean } = {},
): DbtSnapshotOpenRowProducer => ({
  unique_id,
  enabled: options.enabled ?? true,
  validToColumn: options.column ?? 'dbt_valid_to',
  openRow,
  source: { file: options.file ?? 'snapshots.yml', line },
});

const consumer = (
  unique_id: string,
  snapshot_id: string,
  predicate: DbtSnapshotConsumerPredicateKind,
  line: number,
  options: { file?: string; column?: string } = {},
): DbtSnapshotOpenRowConsumer => ({
  unique_id,
  snapshot_id,
  column: options.column ?? 'dbt_valid_to',
  predicate,
  source: { file: options.file ?? 'models.sql', line },
});

const compare = (
  beforeSnapshots: DbtSnapshotOpenRowProducer[],
  beforeConsumers: DbtSnapshotOpenRowConsumer[],
  afterSnapshots: DbtSnapshotOpenRowProducer[],
  afterConsumers: DbtSnapshotOpenRowConsumer[],
  lineageComplete: { before?: boolean; after?: boolean } = {},
) =>
  reviewDbtSnapshotOpenRowContract({
    before: {
      lineageComplete: lineageComplete.before ?? true,
      snapshots: beforeSnapshots,
      consumers: beforeConsumers,
    },
    after: {
      lineageComplete: lineageComplete.after ?? true,
      snapshots: afterSnapshots,
      consumers: afterConsumers,
    },
  });

describe('reviewDbtSnapshotOpenRowContract', () => {
  it('flags a null check that breaks when producer switches from null to sentinel', () => {
    const report = compare(
      [producer('snapshot.pkg.orders', { kind: 'null' }, 4, { file: 'snap-before.yml' })],
      [
        consumer('model.pkg.active_orders', 'snapshot.pkg.orders', { kind: 'is_null' }, 12, {
          file: 'active-before.sql',
        }),
      ],
      [
        producer('snapshot.pkg.orders', { kind: 'sentinel', value: '9999-12-31' }, 9, {
          file: 'snap-after.yml',
        }),
      ],
      [
        consumer('model.pkg.active_orders', 'snapshot.pkg.orders', { kind: 'is_null' }, 12, {
          file: 'active-after.sql',
        }),
      ],
    );

    expect(report).toEqual({
      validatorVersion: DBT_SNAPSHOT_OPEN_ROW_CONTRACT_VERSION,
      evidenceLevel: 'model_inferred',
      lineageComplete: true,
      assessments: [
        {
          snapshotId: 'snapshot.pkg.orders',
          consumerId: 'model.pkg.active_orders',
          column: 'dbt_valid_to',
          status: 'contract-broken',
          beforeOpenRow: { kind: 'null' },
          afterOpenRow: { kind: 'sentinel', value: '9999-12-31' },
          beforePredicate: { kind: 'is_null' },
          afterPredicate: { kind: 'is_null' },
          beforeProducerSource: { file: 'snap-before.yml', line: 4 },
          afterProducerSource: { file: 'snap-after.yml', line: 9 },
          beforeConsumerSource: { file: 'active-before.sql', line: 12 },
          afterConsumerSource: { file: 'active-after.sql', line: 12 },
          evidenceLevel: 'model_inferred',
        },
      ],
    });
  });

  it('flags an equality predicate that breaks when producer switches from sentinel to null', () => {
    const report = compare(
      [producer('snapshot.pkg.orders', { kind: 'sentinel', value: '9999-12-31' }, 1)],
      [
        consumer(
          'model.pkg.active_orders',
          'snapshot.pkg.orders',
          {
            kind: 'equals',
            value: '9999-12-31',
          },
          5,
        ),
      ],
      [producer('snapshot.pkg.orders', { kind: 'null' }, 2)],
      [
        consumer(
          'model.pkg.active_orders',
          'snapshot.pkg.orders',
          {
            kind: 'equals',
            value: '9999-12-31',
          },
          6,
        ),
      ],
    );

    expect(report.assessments[0]).toMatchObject({
      status: 'contract-broken',
      beforeOpenRow: { kind: 'sentinel', value: '9999-12-31' },
      afterOpenRow: { kind: 'null' },
      beforePredicate: { kind: 'equals', value: '9999-12-31' },
      afterPredicate: { kind: 'equals', value: '9999-12-31' },
    });
  });

  it('reports synchronized migration when producer and consumer change together', () => {
    const report = compare(
      [producer('snapshot.pkg.orders', { kind: 'null' }, 1)],
      [consumer('model.pkg.active_orders', 'snapshot.pkg.orders', { kind: 'is_null' }, 3)],
      [producer('snapshot.pkg.orders', { kind: 'sentinel', value: '9999-12-31' }, 2)],
      [
        consumer(
          'model.pkg.active_orders',
          'snapshot.pkg.orders',
          { kind: 'equals', value: '9999-12-31' },
          4,
        ),
      ],
    );

    expect(report.assessments[0]?.status).toBe('synchronized-migration');
  });

  it('flags a sentinel changed to another literal without inferring dialect conversion', () => {
    const broken = compare(
      [producer('snapshot.pkg.orders', { kind: 'sentinel', value: '9999-12-31' }, 1)],
      [
        consumer(
          'model.pkg.active_orders',
          'snapshot.pkg.orders',
          { kind: 'equals', value: '9999-12-31' },
          3,
        ),
      ],
      [producer('snapshot.pkg.orders', { kind: 'sentinel', value: '9999-12-31T00:00:00Z' }, 2)],
      [
        consumer(
          'model.pkg.active_orders',
          'snapshot.pkg.orders',
          { kind: 'equals', value: '9999-12-31' },
          4,
        ),
      ],
    );

    expect(broken.assessments[0]?.status).toBe('contract-broken');

    const synced = compare(
      [producer('snapshot.pkg.orders', { kind: 'sentinel', value: '9999-12-31' }, 1)],
      [
        consumer(
          'model.pkg.active_orders',
          'snapshot.pkg.orders',
          { kind: 'equals', value: '9999-12-31' },
          3,
        ),
      ],
      [producer('snapshot.pkg.orders', { kind: 'sentinel', value: '2999-12-31' }, 2)],
      [
        consumer(
          'model.pkg.active_orders',
          'snapshot.pkg.orders',
          { kind: 'equals', value: '2999-12-31' },
          4,
        ),
      ],
    );

    expect(synced.assessments[0]?.status).toBe('synchronized-migration');
  });

  it('tracks multiple consumers independently and sorts deterministically', () => {
    const beforeConsumers = [
      consumer('model.pkg.zeta', 'snapshot.pkg.orders', { kind: 'is_null' }, 20),
      consumer('model.pkg.alpha', 'snapshot.pkg.orders', { kind: 'is_null' }, 10),
    ];
    const afterConsumers = [
      consumer(
        'model.pkg.alpha',
        'snapshot.pkg.orders',
        { kind: 'equals', value: '9999-12-31' },
        11,
      ),
      consumer('model.pkg.zeta', 'snapshot.pkg.orders', { kind: 'is_null' }, 21),
    ];

    const first = compare(
      [producer('snapshot.pkg.orders', { kind: 'null' }, 1)],
      beforeConsumers,
      [producer('snapshot.pkg.orders', { kind: 'sentinel', value: '9999-12-31' }, 2)],
      afterConsumers,
    );
    const reordered = compare(
      [producer('snapshot.pkg.orders', { kind: 'null' }, 1)],
      [...beforeConsumers].reverse(),
      [producer('snapshot.pkg.orders', { kind: 'sentinel', value: '9999-12-31' }, 2)],
      [...afterConsumers].reverse(),
    );

    expect(first).toEqual(reordered);
    expect(first.assessments.map(({ consumerId, status }) => [consumerId, status])).toEqual([
      ['model.pkg.alpha', 'synchronized-migration'],
      ['model.pkg.zeta', 'contract-broken'],
    ]);
  });

  it('keeps unrelated snapshots sharing the same validity column name isolated', () => {
    const report = compare(
      [
        producer('snapshot.alpha.customers', { kind: 'null' }, 1),
        producer('snapshot.beta.customers', { kind: 'null' }, 2),
      ],
      [
        consumer('model.alpha.active', 'snapshot.alpha.customers', { kind: 'is_null' }, 10),
        consumer('model.beta.active', 'snapshot.beta.customers', { kind: 'is_null' }, 20),
        consumer('model.alpha.other_col', 'snapshot.alpha.customers', { kind: 'is_null' }, 30, {
          column: 'updated_at',
        }),
      ],
      [
        producer('snapshot.alpha.customers', { kind: 'sentinel', value: '9999-12-31' }, 3),
        producer('snapshot.beta.customers', { kind: 'null' }, 4),
      ],
      [
        consumer('model.alpha.active', 'snapshot.alpha.customers', { kind: 'is_null' }, 11),
        consumer('model.beta.active', 'snapshot.beta.customers', { kind: 'is_null' }, 21),
        consumer('model.alpha.other_col', 'snapshot.alpha.customers', { kind: 'is_null' }, 31, {
          column: 'updated_at',
        }),
      ],
    );

    expect(
      report.assessments.map(({ snapshotId, consumerId, status }) => [
        snapshotId,
        consumerId,
        status,
      ]),
    ).toEqual([
      ['snapshot.alpha.customers', 'model.alpha.active', 'contract-broken'],
      ['snapshot.beta.customers', 'model.beta.active', 'unchanged'],
    ]);
  });

  it('marks unknown producer or consumer expressions as unknown-expression', () => {
    const report = compare(
      [
        producer('snapshot.pkg.unknown_prod', { kind: 'unknown' }, 1),
        producer('snapshot.pkg.unknown_cons', { kind: 'null' }, 2),
      ],
      [
        consumer('model.pkg.a', 'snapshot.pkg.unknown_prod', { kind: 'is_null' }, 10),
        consumer('model.pkg.b', 'snapshot.pkg.unknown_cons', { kind: 'unknown' }, 20),
      ],
      [
        producer('snapshot.pkg.unknown_prod', { kind: 'sentinel', value: '9999-12-31' }, 3),
        producer('snapshot.pkg.unknown_cons', { kind: 'sentinel', value: '9999-12-31' }, 4),
      ],
      [
        consumer('model.pkg.a', 'snapshot.pkg.unknown_prod', { kind: 'is_null' }, 11),
        consumer('model.pkg.b', 'snapshot.pkg.unknown_cons', { kind: 'is_null' }, 21),
      ],
    );

    expect(report.assessments.map(({ snapshotId, status }) => [snapshotId, status])).toEqual([
      ['snapshot.pkg.unknown_cons', 'unknown-expression'],
      ['snapshot.pkg.unknown_prod', 'unknown-expression'],
    ]);
  });

  it('reports incomplete-lineage when capture is incomplete and still flags known breaks', () => {
    const missingConsumer = compare(
      [producer('snapshot.pkg.orders', { kind: 'null' }, 1)],
      [],
      [producer('snapshot.pkg.orders', { kind: 'sentinel', value: '9999-12-31' }, 2)],
      [],
      { after: false },
    );

    expect(missingConsumer.lineageComplete).toBe(false);
    expect(missingConsumer.assessments).toEqual([
      {
        snapshotId: 'snapshot.pkg.orders',
        consumerId: null,
        column: 'dbt_valid_to',
        status: 'incomplete-lineage',
        beforeOpenRow: { kind: 'null' },
        afterOpenRow: { kind: 'sentinel', value: '9999-12-31' },
        beforePredicate: null,
        afterPredicate: null,
        beforeProducerSource: { file: 'snapshots.yml', line: 1 },
        afterProducerSource: { file: 'snapshots.yml', line: 2 },
        beforeConsumerSource: null,
        afterConsumerSource: null,
        evidenceLevel: 'model_inferred',
      },
    ]);

    const partialLineageWithKnownBreak = compare(
      [producer('snapshot.pkg.orders', { kind: 'null' }, 1)],
      [
        consumer('model.pkg.dropped', 'snapshot.pkg.orders', { kind: 'is_null' }, 5),
        consumer('model.pkg.present', 'snapshot.pkg.orders', { kind: 'is_null' }, 6),
      ],
      [producer('snapshot.pkg.orders', { kind: 'sentinel', value: '9999-12-31' }, 2)],
      [consumer('model.pkg.present', 'snapshot.pkg.orders', { kind: 'is_null' }, 7)],
      { after: false },
    );

    expect(partialLineageWithKnownBreak.lineageComplete).toBe(false);
    expect(
      partialLineageWithKnownBreak.assessments.map(({ consumerId, status }) => [
        consumerId,
        status,
      ]),
    ).toEqual([
      ['model.pkg.dropped', 'incomplete-lineage'],
      ['model.pkg.present', 'contract-broken'],
    ]);
  });

  it('distinguishes disabled snapshots, added/removed consumers, aligned and preexisting mismatches', () => {
    const report = compare(
      [
        producer('snapshot.pkg.disabled', { kind: 'null' }, 1, { enabled: false }),
        producer('snapshot.pkg.active', { kind: 'null' }, 2),
      ],
      [
        consumer('model.pkg.disabled_c', 'snapshot.pkg.disabled', { kind: 'is_null' }, 10),
        consumer('model.pkg.removed', 'snapshot.pkg.active', { kind: 'is_null' }, 11),
        consumer(
          'model.pkg.aligned',
          'snapshot.pkg.active',
          { kind: 'equals', value: '9999-12-31' },
          12,
        ),
        consumer(
          'model.pkg.mismatch',
          'snapshot.pkg.active',
          { kind: 'equals', value: '2099-01-01' },
          13,
        ),
      ],
      [
        producer('snapshot.pkg.disabled', { kind: 'sentinel', value: '9999-12-31' }, 3),
        producer('snapshot.pkg.active', { kind: 'sentinel', value: '9999-12-31' }, 4),
      ],
      [
        consumer('model.pkg.disabled_c', 'snapshot.pkg.disabled', { kind: 'is_null' }, 20),
        consumer('model.pkg.added', 'snapshot.pkg.active', { kind: 'is_null' }, 21),
        consumer(
          'model.pkg.aligned',
          'snapshot.pkg.active',
          { kind: 'equals', value: '9999-12-31' },
          22,
        ),
        consumer(
          'model.pkg.mismatch',
          'snapshot.pkg.active',
          { kind: 'equals', value: '2099-01-01' },
          23,
        ),
      ],
    );

    expect(
      report.assessments.map(({ snapshotId, consumerId, status }) => [
        snapshotId,
        consumerId,
        status,
      ]),
    ).toEqual([
      ['snapshot.pkg.active', 'model.pkg.added', 'consumer-added'],
      ['snapshot.pkg.active', 'model.pkg.aligned', 'contract-aligned'],
      ['snapshot.pkg.active', 'model.pkg.mismatch', 'preexisting-mismatch'],
      ['snapshot.pkg.active', 'model.pkg.removed', 'consumer-removed'],
      ['snapshot.pkg.disabled', 'model.pkg.disabled_c', 'disabled'],
    ]);
  });

  it('rejects malformed, duplicate, blank sentinel, traversal ID, and oversized inputs', () => {
    expect(() =>
      compare(
        [producer('bad id', { kind: 'null' }, 1)],
        [],
        [producer('bad id', { kind: 'null' }, 2)],
        [],
      ),
    ).toThrow('invalid dbt snapshot open-row contract input');

    expect(() =>
      compare([producer('snapshot.pkg/../escape', { kind: 'null' }, 1)], [], [], []),
    ).toThrow('invalid dbt snapshot open-row contract input');

    expect(() =>
      compare(
        [
          producer('snapshot.pkg.dup', { kind: 'null' }, 1),
          producer('snapshot.pkg.dup', { kind: 'null' }, 2),
        ],
        [],
        [],
        [],
      ),
    ).toThrow('invalid dbt snapshot open-row contract input');

    expect(() =>
      compare([producer('snapshot.pkg.one', { kind: 'sentinel', value: '   ' }, 1)], [], [], []),
    ).toThrow('invalid dbt snapshot open-row contract input');

    expect(() =>
      compare(
        [producer('snapshot.pkg.one', { kind: 'null' }, 1)],
        [
          consumer('model.pkg.c', 'snapshot.pkg.one', { kind: 'is_null' }, 1),
          consumer('model.pkg.c', 'snapshot.pkg.one', { kind: 'is_null' }, 2),
        ],
        [],
        [],
      ),
    ).toThrow('invalid dbt snapshot open-row contract input');

    const tooMany = Array.from({ length: 1001 }, (_, i) =>
      producer(`snapshot.pkg.s${i}`, { kind: 'null' }, i + 1),
    );
    expect(() => compare(tooMany, [], [], [])).toThrow(
      'invalid dbt snapshot open-row contract input',
    );
  });
});
