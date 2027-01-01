import { describe, expect, it } from 'vitest';
import {
  DBT_SNAPSHOT_CADENCE_RETENTION_VERSION,
  reviewDbtSnapshotCadenceRetention,
  type DbtSnapshotCadenceNode,
  type DbtSnapshotReadSchedule,
  type DbtTombstoneLifetimePolicy,
} from '../src/dbt-snapshot-cadence-retention.js';

const src = (file: string, line: number) => ({ file, line });

const node = (
  unique_id: string,
  sourceId: string | null | undefined,
  line: number,
  options?: { enabled?: boolean; readsTombstones?: boolean; file?: string },
): DbtSnapshotCadenceNode => ({
  unique_id,
  enabled: options?.enabled ?? true,
  ...(sourceId !== undefined ? { sourceId } : {}),
  readsTombstones: options?.readsTombstones ?? true,
  source: src(options?.file ?? 'snapshots/model.sql', line),
});

const schedule = (
  snapshotId: string,
  readInstantsMs: readonly number[],
  line: number,
  options?: { complete?: boolean; file?: string },
): DbtSnapshotReadSchedule => ({
  snapshotId,
  complete: options?.complete ?? true,
  readInstantsMs,
  source: src(options?.file ?? 'schedules/dbt.yml', line),
});

const policy = (
  sourceId: string,
  lifetimeMs: number | null | undefined,
  expiryBoundary: 'exclusive' | 'inclusive' | null | undefined,
  line = 10,
  file = 'sources/retention.yml',
): DbtTombstoneLifetimePolicy => ({
  sourceId,
  ...(lifetimeMs !== undefined ? { lifetimeMs } : {}),
  ...(expiryBoundary !== undefined ? { expiryBoundary } : {}),
  source: src(file, line),
});

describe('reviewDbtSnapshotCadenceRetention', () => {
  it('flags a newly exposed gap when a middle scheduled read is removed', () => {
    const result = reviewDbtSnapshotCadenceRetention({
      interval: { startMs: 0, endMs: 1200 },
      tombstoneLifetimes: [policy('source.pkg.raw.orders', 600, 'exclusive', 12)],
      before: {
        nodes: [node('snapshot.pkg.orders', 'source.pkg.raw.orders', 4, { file: 'old.sql' })],
        schedules: [
          schedule('snapshot.pkg.orders', [0, 400, 800, 1200], 8, { file: 'old-sched.yml' }),
        ],
      },
      after: {
        nodes: [node('snapshot.pkg.orders', 'source.pkg.raw.orders', 6, { file: 'new.sql' })],
        schedules: [schedule('snapshot.pkg.orders', [0, 800, 1200], 10, { file: 'new-sched.yml' })],
      },
    });

    expect(result.validatorVersion).toBe(DBT_SNAPSHOT_CADENCE_RETENTION_VERSION);
    expect(result.evidenceLevel).toBe('model_inferred');
    expect(result.interval).toEqual({ startMs: 0, endMs: 1200 });
    expect(result.assessments).toEqual([
      {
        snapshotId: 'snapshot.pkg.orders',
        sourceId: 'source.pkg.raw.orders',
        status: 'newly-exposed-gap',
        uncertaintyReasons: [],
        lifetimeMs: 600,
        expiryBoundary: 'exclusive',
        newlyExposedGaps: [
          {
            previousReadMs: 0,
            nextReadMs: 800,
            gapMs: 800,
            lifetimeMs: 600,
            expiryBoundary: 'exclusive',
          },
        ],
        beforeSnapshotSource: { file: 'old.sql', line: 4 },
        afterSnapshotSource: { file: 'new.sql', line: 6 },
        beforeScheduleSource: { file: 'old-sched.yml', line: 8 },
        afterScheduleSource: { file: 'new-sched.yml', line: 10 },
        lifetimeSource: { file: 'sources/retention.yml', line: 12 },
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('detects irregular spacing even when average cadence is unchanged', () => {
    const result = reviewDbtSnapshotCadenceRetention({
      interval: { startMs: 0, endMs: 1200 },
      tombstoneLifetimes: [policy('source.pkg.raw.users', 600, 'exclusive')],
      before: {
        nodes: [node('snapshot.pkg.users', 'source.pkg.raw.users', 1)],
        schedules: [schedule('snapshot.pkg.users', [0, 400, 800, 1200], 2)],
      },
      after: {
        nodes: [node('snapshot.pkg.users', 'source.pkg.raw.users', 1)],
        // Same 3 gaps, same average gap of 400ms, but final gap is 900ms > 600ms.
        schedules: [schedule('snapshot.pkg.users', [0, 200, 300, 1200], 3)],
      },
    });

    expect(result.assessments[0]).toMatchObject({
      status: 'newly-exposed-gap',
      newlyExposedGaps: [
        {
          previousReadMs: 300,
          nextReadMs: 1200,
          gapMs: 900,
          lifetimeMs: 600,
          expiryBoundary: 'exclusive',
        },
      ],
    });
  });

  it('handles exact expiry according to stated exclusive and inclusive boundary semantics', () => {
    const base = {
      interval: { startMs: 0, endMs: 600 },
      before: {
        nodes: [node('snapshot.pkg.events', 'source.pkg.raw.events', 1)],
        schedules: [schedule('snapshot.pkg.events', [0, 300, 600], 2)],
      },
      after: {
        nodes: [node('snapshot.pkg.events', 'source.pkg.raw.events', 1)],
        schedules: [schedule('snapshot.pkg.events', [0, 600], 3)],
      },
    };

    const exclusive = reviewDbtSnapshotCadenceRetention({
      ...base,
      tombstoneLifetimes: [policy('source.pkg.raw.events', 600, 'exclusive')],
    });
    expect(exclusive.assessments[0]).toMatchObject({
      status: 'no-gap',
      newlyExposedGaps: [],
    });

    const inclusive = reviewDbtSnapshotCadenceRetention({
      ...base,
      tombstoneLifetimes: [policy('source.pkg.raw.events', 600, 'inclusive')],
    });
    expect(inclusive.assessments[0]).toMatchObject({
      status: 'newly-exposed-gap',
      newlyExposedGaps: [
        {
          previousReadMs: 0,
          nextReadMs: 600,
          gapMs: 600,
          lifetimeMs: 600,
          expiryBoundary: 'inclusive',
        },
      ],
    });
  });

  it('isolates source reuse across two snapshots and flags only the affected one', () => {
    const result = reviewDbtSnapshotCadenceRetention({
      interval: { startMs: 0, endMs: 1200 },
      tombstoneLifetimes: [policy('source.pkg.shared', 600, 'exclusive')],
      before: {
        nodes: [
          node('snapshot.pkg.second', 'source.pkg.shared', 2),
          node('snapshot.pkg.first', 'source.pkg.shared', 1),
        ],
        schedules: [
          schedule('snapshot.pkg.second', [0, 400, 800, 1200], 20),
          schedule('snapshot.pkg.first', [0, 400, 800, 1200], 10),
        ],
      },
      after: {
        nodes: [
          node('snapshot.pkg.first', 'source.pkg.shared', 1),
          node('snapshot.pkg.second', 'source.pkg.shared', 2),
        ],
        schedules: [
          schedule('snapshot.pkg.first', [0, 400, 800, 1200], 11),
          schedule('snapshot.pkg.second', [0, 900, 1200], 21),
        ],
      },
    });

    expect(
      result.assessments.map(({ snapshotId, sourceId, status, newlyExposedGaps }) => ({
        snapshotId,
        sourceId,
        status,
        gapCount: newlyExposedGaps.length,
      })),
    ).toEqual([
      {
        snapshotId: 'snapshot.pkg.first',
        sourceId: 'source.pkg.shared',
        status: 'no-gap',
        gapCount: 0,
      },
      {
        snapshotId: 'snapshot.pkg.second',
        sourceId: 'source.pkg.shared',
        status: 'newly-exposed-gap',
        gapCount: 1,
      },
    ]);
  });

  it('reports a clean reschedule with no exposed gaps', () => {
    const result = reviewDbtSnapshotCadenceRetention({
      interval: { startMs: 0, endMs: 1200 },
      tombstoneLifetimes: [policy('source.pkg.raw.items', 600, 'exclusive')],
      before: {
        nodes: [node('snapshot.pkg.items', 'source.pkg.raw.items', 1)],
        schedules: [schedule('snapshot.pkg.items', [0, 400, 800, 1200], 2)],
      },
      after: {
        nodes: [node('snapshot.pkg.items', 'source.pkg.raw.items', 1)],
        schedules: [schedule('snapshot.pkg.items', [1200, 300, 900, 0, 600], 3)],
      },
    });

    expect(result.assessments[0]).toMatchObject({
      status: 'no-gap',
      newlyExposedGaps: [],
      uncertaintyReasons: [],
    });
  });

  it('separates existing gaps, resolved gaps, disabled nodes, and non-tombstone dependencies', () => {
    const result = reviewDbtSnapshotCadenceRetention({
      interval: { startMs: 0, endMs: 1000 },
      tombstoneLifetimes: [policy('source.pkg.a', 500, 'exclusive')],
      before: {
        nodes: [
          node('snapshot.pkg.existing', 'source.pkg.a', 1),
          node('snapshot.pkg.resolved', 'source.pkg.a', 2),
          node('snapshot.pkg.disabled', 'source.pkg.a', 3, { enabled: false }),
          node('snapshot.pkg.no-dep', 'source.pkg.a', 4, { readsTombstones: false }),
        ],
        schedules: [
          schedule('snapshot.pkg.existing', [0, 700, 1000], 10),
          schedule('snapshot.pkg.resolved', [0, 700, 1000], 11),
          schedule('snapshot.pkg.disabled', [0, 1000], 12),
          schedule('snapshot.pkg.no-dep', [0, 1000], 13),
        ],
      },
      after: {
        nodes: [
          node('snapshot.pkg.existing', 'source.pkg.a', 1),
          node('snapshot.pkg.resolved', 'source.pkg.a', 2),
          node('snapshot.pkg.disabled', 'source.pkg.a', 3, { enabled: true }),
          node('snapshot.pkg.no-dep', 'source.pkg.a', 4, { readsTombstones: false }),
        ],
        schedules: [
          schedule('snapshot.pkg.existing', [0, 700, 1000], 20),
          schedule('snapshot.pkg.resolved', [0, 400, 800, 1000], 21),
          schedule('snapshot.pkg.disabled', [0, 1000], 22),
          schedule('snapshot.pkg.no-dep', [0, 1000], 23),
        ],
      },
    });

    expect(result.assessments.map(({ snapshotId, status }) => [snapshotId, status])).toEqual([
      ['snapshot.pkg.disabled', 'disabled'],
      ['snapshot.pkg.existing', 'existing-gap'],
      ['snapshot.pkg.no-dep', 'no-tombstone-dependency'],
      ['snapshot.pkg.resolved', 'gap-resolved'],
    ]);
  });

  it('treats missing endpoints, unknown sources, incomplete schedules, and unspecified lifetime semantics as uncertain', () => {
    const result = reviewDbtSnapshotCadenceRetention({
      interval: { startMs: 0, endMs: 1000 },
      tombstoneLifetimes: [
        policy('source.pkg.ok', 500, 'exclusive'),
        policy('source.pkg.no-boundary', 500, null),
        policy('source.pkg.no-lifetime', undefined, 'exclusive'),
      ],
      before: {
        nodes: [
          node('snapshot.pkg.missing-endpoints', 'source.pkg.ok', 1),
          node('snapshot.pkg.unknown-source', null, 2),
          node('snapshot.pkg.incomplete-sched', 'source.pkg.ok', 3),
          node('snapshot.pkg.missing-policy', 'source.pkg.unlisted', 4),
          node('snapshot.pkg.no-boundary', 'source.pkg.no-boundary', 5),
          node('snapshot.pkg.no-lifetime', 'source.pkg.no-lifetime', 6),
        ],
        schedules: [
          schedule('snapshot.pkg.missing-endpoints', [200, 800], 10),
          schedule('snapshot.pkg.unknown-source', [0, 500, 1000], 11),
          schedule('snapshot.pkg.incomplete-sched', [0, 500, 1000], 12, { complete: false }),
          schedule('snapshot.pkg.missing-policy', [0, 500, 1000], 13),
          schedule('snapshot.pkg.no-boundary', [0, 500, 1000], 14),
          schedule('snapshot.pkg.no-lifetime', [0, 500, 1000], 15),
        ],
      },
      after: {
        nodes: [
          node('snapshot.pkg.missing-endpoints', 'source.pkg.ok', 1),
          node('snapshot.pkg.unknown-source', null, 2),
          node('snapshot.pkg.incomplete-sched', 'source.pkg.ok', 3),
          node('snapshot.pkg.missing-policy', 'source.pkg.unlisted', 4),
          node('snapshot.pkg.no-boundary', 'source.pkg.no-boundary', 5),
          node('snapshot.pkg.no-lifetime', 'source.pkg.no-lifetime', 6),
        ],
        schedules: [
          schedule('snapshot.pkg.missing-endpoints', [200, 800], 20),
          schedule('snapshot.pkg.unknown-source', [0, 500, 1000], 21),
          schedule('snapshot.pkg.incomplete-sched', [0, 500, 1000], 22, { complete: true }),
          schedule('snapshot.pkg.missing-policy', [0, 500, 1000], 23),
          schedule('snapshot.pkg.no-boundary', [0, 500, 1000], 24),
          schedule('snapshot.pkg.no-lifetime', [0, 500, 1000], 25),
        ],
      },
    });

    expect(
      result.assessments.map(({ snapshotId, status, uncertaintyReasons }) => [
        snapshotId,
        status,
        uncertaintyReasons,
      ]),
    ).toEqual([
      ['snapshot.pkg.incomplete-sched', 'uncertain', ['incomplete-schedule']],
      ['snapshot.pkg.missing-endpoints', 'uncertain', ['missing-endpoints']],
      ['snapshot.pkg.missing-policy', 'uncertain', ['missing-tombstone-lifetime']],
      ['snapshot.pkg.no-boundary', 'uncertain', ['unspecified-lifetime-semantics']],
      ['snapshot.pkg.no-lifetime', 'uncertain', ['unspecified-lifetime-semantics']],
      ['snapshot.pkg.unknown-source', 'uncertain', ['unknown-source-link']],
    ]);
  });

  it('rejects invalid intervals, out-of-range instants, duplicates, and unbounded inputs', () => {
    expect(() =>
      reviewDbtSnapshotCadenceRetention({
        interval: { startMs: 1000, endMs: 1000 },
        tombstoneLifetimes: [],
        before: { nodes: [], schedules: [] },
        after: { nodes: [], schedules: [] },
      }),
    ).toThrow('invalid normalized input');

    expect(() =>
      reviewDbtSnapshotCadenceRetention({
        interval: { startMs: 0, endMs: 1000 },
        tombstoneLifetimes: [],
        before: {
          nodes: [node('snapshot.pkg.a', 'source.pkg.a', 1)],
          schedules: [schedule('snapshot.pkg.a', [0, 1001], 2)],
        },
        after: { nodes: [], schedules: [] },
      }),
    ).toThrow('invalid normalized input');

    expect(() =>
      reviewDbtSnapshotCadenceRetention({
        interval: { startMs: 0, endMs: 1000 },
        tombstoneLifetimes: [
          policy('source.pkg.a', 500, 'exclusive'),
          policy('source.pkg.a', 500, 'exclusive'),
        ],
        before: { nodes: [], schedules: [] },
        after: { nodes: [], schedules: [] },
      }),
    ).toThrow('invalid normalized input');

    expect(() =>
      reviewDbtSnapshotCadenceRetention({
        interval: { startMs: 0, endMs: 1000 },
        tombstoneLifetimes: [policy('source.pkg.a', 0, 'exclusive')],
        before: { nodes: [], schedules: [] },
        after: { nodes: [], schedules: [] },
      }),
    ).toThrow('invalid normalized input');

    expect(() =>
      reviewDbtSnapshotCadenceRetention({
        interval: { startMs: 0, endMs: 1000 },
        tombstoneLifetimes: [],
        before: {
          nodes: Array.from({ length: 1001 }, (_, i) =>
            node(`snapshot.pkg.${i}`, 'source.pkg.a', 1),
          ),
          schedules: [],
        },
        after: { nodes: [], schedules: [] },
      }),
    ).toThrow('invalid normalized input');
  });
});
