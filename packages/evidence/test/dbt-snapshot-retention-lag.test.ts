import { describe, expect, it } from 'vitest';
import { reviewDbtSnapshotRetentionLag } from '../src/dbt-snapshot-retention-lag.js';

const snapshot = (
  unique_id: string,
  source_ids: string[],
  gap: { value: number; unit: string } | null,
  overrides: Partial<{ dynamic_schedule: boolean; file: string; line: number }> = {},
) => ({
  unique_id,
  source_ids,
  max_collection_gap: gap,
  dynamic_schedule: overrides.dynamic_schedule ?? false,
  source: { file: overrides.file ?? 'snapshots.yml', line: overrides.line ?? 3 },
});
const source = (
  unique_id: string,
  retention: { value: number; unit: string } | null,
  file = 'sources.yml',
  line = 7,
) => ({ unique_id, retention, source: { file, line } });
const assess = (snapshots: ReturnType<typeof snapshot>[], sources: ReturnType<typeof source>[]) =>
  reviewDbtSnapshotRetentionLag({ snapshots, sources }).assessments;

describe('reviewDbtSnapshotRetentionLag', () => {
  it('reports a definite deficit when the source lifetime is shorter than the snapshot gap', () => {
    expect(
      assess(
        [snapshot('snapshot.pkg.orders', ['source.pkg.orders'], { value: 4, unit: 'day' })],
        [source('source.pkg.orders', { value: 72, unit: 'hour' })],
      ),
    ).toMatchObject([
      {
        snapshot_id: 'snapshot.pkg.orders',
        source_id: 'source.pkg.orders',
        status: 'exceeds',
        deficit_milliseconds: '86400000',
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('marks an exact equality boundary separately from a definite excess', () => {
    expect(
      assess(
        [
          snapshot('snapshot.pkg.equal', ['source.pkg.equal'], { value: 2, unit: 'day' }),
          snapshot('snapshot.pkg.slow', ['source.pkg.slow'], { value: 49, unit: 'hour' }),
        ],
        [
          source('source.pkg.equal', { value: 48, unit: 'hour' }),
          source('source.pkg.slow', { value: 2, unit: 'day' }),
        ],
      ).map(({ status }) => status),
    ).toEqual(['boundary', 'exceeds']);
  });

  it('checks every exact upstream source feeding one snapshot', () => {
    const result = assess(
      [
        snapshot('snapshot.pkg.joined', ['source.pkg.fast', 'source.pkg.short'], {
          value: 5,
          unit: 'day',
        }),
      ],
      [
        source('source.pkg.fast', { value: 10, unit: 'day' }),
        source('source.pkg.short', { value: 4, unit: 'day' }),
      ],
    );
    expect(result.map(({ source_id, status }) => [source_id, status])).toEqual([
      ['source.pkg.fast', 'fits'],
      ['source.pkg.short', 'exceeds'],
    ]);
  });

  it('does not match unrelated same-named sources across packages', () => {
    expect(
      assess(
        [snapshot('snapshot.alpha.daily', ['source.alpha.orders'], { value: 3, unit: 'day' })],
        [source('source.beta.orders', { value: 1, unit: 'day' })],
      )[0],
    ).toMatchObject({
      source_id: 'source.alpha.orders',
      status: 'inconclusive',
      upstream_source: null,
    });
  });

  it('compares equivalent fixed duration units exactly', () => {
    expect(
      assess(
        [snapshot('snapshot.pkg.daily', ['source.pkg.daily'], { value: 24, unit: 'hour' })],
        [source('source.pkg.daily', { value: 1, unit: 'day' })],
      )[0]?.status,
    ).toBe('boundary');
  });

  it('leaves missing lineage, dynamic schedules and calendar comparisons inconclusive', () => {
    expect(
      assess(
        [
          snapshot('snapshot.pkg.none', [], { value: 1, unit: 'day' }),
          snapshot(
            'snapshot.pkg.dynamic',
            ['source.pkg.known'],
            { value: 1, unit: 'day' },
            {
              dynamic_schedule: true,
            },
          ),
          snapshot('snapshot.pkg.calendar', ['source.pkg.calendar'], { value: 1, unit: 'month' }),
        ],
        [
          source('source.pkg.known', { value: 1, unit: 'hour' }),
          source('source.pkg.calendar', { value: 31, unit: 'day' }),
        ],
      ).map(({ status }) => status),
    ).toEqual(['inconclusive', 'inconclusive', 'inconclusive']);
  });

  it('shows a repaired schedule as fitting and sorts output deterministically', () => {
    const repaired = assess(
      [snapshot('snapshot.pkg.fixed', ['source.pkg.raw'], { value: 12, unit: 'hour' })],
      [source('source.pkg.raw', { value: 1, unit: 'day' })],
    );
    expect(repaired[0]).toMatchObject({ status: 'fits', deficit_milliseconds: null });
    expect(
      assess(
        [
          snapshot('snapshot.pkg.z', ['source.pkg.z'], { value: 1, unit: 'day' }),
          snapshot('snapshot.pkg.a', ['source.pkg.a'], { value: 1, unit: 'day' }),
        ],
        [
          source('source.pkg.z', { value: 2, unit: 'day' }),
          source('source.pkg.a', { value: 2, unit: 'day' }),
        ],
      ).map(({ snapshot_id }) => snapshot_id),
    ).toEqual(['snapshot.pkg.a', 'snapshot.pkg.z']);
  });
});
