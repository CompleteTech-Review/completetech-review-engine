import { describe, expect, it } from 'vitest';
import {
  DBT_SNAPSHOT_SOURCE_RETARGET_VERSION,
  reviewDbtSnapshotSourceRetargets,
  type DbtClassifiedSnapshotRecord,
  type DbtSnapshotSourceRef,
} from '../src/dbt-snapshot-source-retarget.js';

const src = (file: string, line: number) => ({ file, line });

const snapshot = (
  unique_id: string,
  dependsOnNodes: readonly string[] | undefined,
  line: number,
  options?: { file?: string; label?: string },
): DbtClassifiedSnapshotRecord => ({
  unique_id,
  resource_type: 'snapshot',
  ...(options?.label !== undefined ? { label: options.label } : {}),
  source: src(options?.file ?? 'snapshots/users.sql', line),
  ...(dependsOnNodes !== undefined ? { dependsOnNodes } : {}),
});

const upstream = (
  unique_id: string,
  resource_type: 'model' | 'source',
  line: number,
  options?: { file?: string; label?: string; metadataHash?: string },
): DbtSnapshotSourceRef => ({
  unique_id,
  resource_type,
  ...(options?.label !== undefined ? { label: options.label } : {}),
  ...(options?.metadataHash !== undefined ? { metadataHash: options.metadataHash } : {}),
  source: src(options?.file ?? 'models/sources.yml', line),
});

describe('reviewDbtSnapshotSourceRetargets', () => {
  it('detects same-name sources in different packages as a retarget', () => {
    const result = reviewDbtSnapshotSourceRetargets({
      classifiedSnapshotIds: ['snapshot.analytics.users_history'],
      before: {
        complete: true,
        snapshots: [snapshot('snapshot.analytics.users_history', ['source.alpha.raw.users'], 4)],
        upstreams: [
          upstream('source.alpha.raw.users', 'source', 10, {
            file: 'models/alpha/sources.yml',
            label: 'raw.users',
          }),
        ],
      },
      after: {
        complete: true,
        snapshots: [snapshot('snapshot.analytics.users_history', ['source.beta.raw.users'], 6)],
        upstreams: [
          upstream('source.beta.raw.users', 'source', 14, {
            file: 'models/beta/sources.yml',
            label: 'raw.users',
          }),
        ],
      },
    });

    expect(result.validatorVersion).toBe(DBT_SNAPSHOT_SOURCE_RETARGET_VERSION);
    expect(result.evidenceLevel).toBe('model_inferred');
    expect(result.assessments).toEqual([
      {
        unique_id: 'snapshot.analytics.users_history',
        status: 'retargeted',
        beforeDependencyId: 'source.alpha.raw.users',
        afterDependencyId: 'source.beta.raw.users',
        beforeDependency: {
          unique_id: 'source.alpha.raw.users',
          resource_type: 'source',
          label: 'raw.users',
          source: { file: 'models/alpha/sources.yml', line: 10 },
        },
        afterDependency: {
          unique_id: 'source.beta.raw.users',
          resource_type: 'source',
          label: 'raw.users',
          source: { file: 'models/beta/sources.yml', line: 14 },
        },
        beforeSnapshotSources: [{ file: 'snapshots/users.sql', line: 4 }],
        afterSnapshotSources: [{ file: 'snapshots/users.sql', line: 6 }],
        unresolvedNodeIds: [],
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('detects a source-to-model change while leaving unchanged siblings unchanged', () => {
    const result = reviewDbtSnapshotSourceRetargets({
      classifiedSnapshotIds: ['snapshot.analytics.orders_hist', 'snapshot.analytics.users_hist'],
      before: {
        complete: true,
        snapshots: [
          snapshot('snapshot.analytics.users_hist', ['source.analytics.raw.users'], 5),
          snapshot('snapshot.analytics.orders_hist', ['source.analytics.raw.orders'], 8, {
            file: 'snapshots/orders.sql',
          }),
        ],
        upstreams: [
          upstream('source.analytics.raw.users', 'source', 11),
          upstream('source.analytics.raw.orders', 'source', 20),
        ],
      },
      after: {
        complete: true,
        snapshots: [
          snapshot('snapshot.analytics.orders_hist', ['source.analytics.raw.orders'], 8, {
            file: 'snapshots/orders.sql',
          }),
          snapshot('snapshot.analytics.users_hist', ['model.analytics.stg_users'], 7),
        ],
        upstreams: [
          upstream('model.analytics.stg_users', 'model', 1, { file: 'models/stg_users.sql' }),
          upstream('source.analytics.raw.orders', 'source', 20),
        ],
      },
    });

    expect(
      result.assessments.map((a) => ({
        unique_id: a.unique_id,
        status: a.status,
        beforeDependencyId: a.beforeDependencyId,
        afterDependencyId: a.afterDependencyId,
        beforeKind: a.beforeDependency?.resource_type,
        afterKind: a.afterDependency?.resource_type,
      })),
    ).toEqual([
      {
        unique_id: 'snapshot.analytics.orders_hist',
        status: 'unchanged',
        beforeDependencyId: 'source.analytics.raw.orders',
        afterDependencyId: 'source.analytics.raw.orders',
        beforeKind: 'source',
        afterKind: 'source',
      },
      {
        unique_id: 'snapshot.analytics.users_hist',
        status: 'retargeted',
        beforeDependencyId: 'source.analytics.raw.users',
        afterDependencyId: 'model.analytics.stg_users',
        beforeKind: 'source',
        afterKind: 'model',
      },
    ]);
  });

  it('separates label renames, metadata changes, and removed snapshots from retargets', () => {
    const result = reviewDbtSnapshotSourceRetargets({
      classifiedSnapshotIds: [
        'snapshot.pkg.label',
        'snapshot.pkg.meta',
        'snapshot.pkg.removed',
        'snapshot.pkg.new',
      ],
      before: {
        complete: true,
        snapshots: [
          snapshot('snapshot.pkg.label', ['source.pkg.raw.a'], 1, { label: 'old_name' }),
          snapshot('snapshot.pkg.meta', ['source.pkg.raw.b'], 2),
          snapshot('snapshot.pkg.removed', ['source.pkg.raw.c'], 3),
        ],
        upstreams: [
          upstream('source.pkg.raw.a', 'source', 10, { label: 'a_label' }),
          upstream('source.pkg.raw.b', 'source', 11, { metadataHash: 'hash-v1' }),
          upstream('source.pkg.raw.c', 'source', 12),
        ],
      },
      after: {
        complete: true,
        snapshots: [
          snapshot('snapshot.pkg.label', ['source.pkg.raw.a'], 1, { label: 'new_name' }),
          snapshot('snapshot.pkg.meta', ['source.pkg.raw.b'], 2),
          snapshot('snapshot.pkg.new', ['source.pkg.raw.d'], 4),
        ],
        upstreams: [
          upstream('source.pkg.raw.a', 'source', 10, { label: 'a_label' }),
          upstream('source.pkg.raw.b', 'source', 11, { metadataHash: 'hash-v2' }),
          upstream('source.pkg.raw.d', 'source', 13),
        ],
      },
    });

    expect(result.assessments.map(({ unique_id, status }) => [unique_id, status])).toEqual([
      ['snapshot.pkg.label', 'label-renamed'],
      ['snapshot.pkg.meta', 'metadata-changed'],
      ['snapshot.pkg.new', 'not-in-before'],
      ['snapshot.pkg.removed', 'removed-snapshot'],
    ]);
  });

  it('treats multiple inputs, unresolved nodes, incomplete captures, and duplicates conservatively', () => {
    const result = reviewDbtSnapshotSourceRetargets({
      classifiedSnapshotIds: [
        'snapshot.pkg.ambiguous',
        'snapshot.pkg.duplicate-dep',
        'snapshot.pkg.duplicate-snap',
        'snapshot.pkg.duplicate-upstream',
        'snapshot.pkg.incomplete-dep',
        'snapshot.pkg.unresolved',
      ],
      before: {
        complete: true,
        snapshots: [
          snapshot('snapshot.pkg.ambiguous', ['source.pkg.a', 'source.pkg.b'], 1),
          snapshot('snapshot.pkg.duplicate-dep', ['source.pkg.a', 'source.pkg.a'], 2),
          snapshot('snapshot.pkg.duplicate-snap', ['source.pkg.a'], 9, { file: 'z.sql' }),
          snapshot('snapshot.pkg.duplicate-snap', ['source.pkg.a'], 3, { file: 'a.sql' }),
          snapshot('snapshot.pkg.duplicate-upstream', ['source.pkg.dup'], 4),
          snapshot('snapshot.pkg.incomplete-dep', undefined, 5),
          snapshot('snapshot.pkg.unresolved', ['source.pkg.missing'], 6),
        ],
        upstreams: [
          upstream('source.pkg.a', 'source', 10),
          upstream('source.pkg.b', 'source', 11),
          upstream('source.pkg.dup', 'source', 12),
          upstream('source.pkg.dup', 'source', 13),
        ],
      },
      after: {
        complete: true,
        snapshots: [
          snapshot('snapshot.pkg.ambiguous', ['source.pkg.b'], 1),
          snapshot('snapshot.pkg.duplicate-dep', ['source.pkg.a'], 2),
          snapshot('snapshot.pkg.duplicate-snap', ['source.pkg.a'], 3, { file: 'a.sql' }),
          snapshot('snapshot.pkg.duplicate-upstream', ['source.pkg.dup'], 4),
          snapshot('snapshot.pkg.incomplete-dep', ['source.pkg.a'], 5),
          snapshot('snapshot.pkg.unresolved', ['source.pkg.a'], 6),
        ],
        upstreams: [upstream('source.pkg.a', 'source', 10), upstream('source.pkg.b', 'source', 11)],
      },
    });

    expect(
      result.assessments.map(({ unique_id, status, unresolvedNodeIds }) => [
        unique_id,
        status,
        unresolvedNodeIds,
      ]),
    ).toEqual([
      ['snapshot.pkg.ambiguous', 'ambiguous-inputs', []],
      ['snapshot.pkg.duplicate-dep', 'duplicate-identity', []],
      ['snapshot.pkg.duplicate-snap', 'duplicate-identity', []],
      ['snapshot.pkg.duplicate-upstream', 'duplicate-identity', []],
      ['snapshot.pkg.incomplete-dep', 'incomplete-capture', []],
      ['snapshot.pkg.unresolved', 'unresolved-upstream', ['source.pkg.missing']],
    ]);

    const dupSnap = result.assessments.find((a) => a.unique_id === 'snapshot.pkg.duplicate-snap');
    expect(dupSnap?.beforeSnapshotSources).toEqual([
      { file: 'a.sql', line: 3 },
      { file: 'z.sql', line: 9 },
    ]);
  });

  it('produces deterministic ordering regardless of input order', () => {
    const snapshotsBefore = [
      snapshot('snapshot.z.two', ['source.pkg.two'], 2),
      snapshot('snapshot.a.one', ['source.pkg.one'], 1),
    ];
    const snapshotsAfter = [
      snapshot('snapshot.a.one', ['source.pkg.one'], 1),
      snapshot('snapshot.z.two', ['source.pkg.three'], 2),
    ];
    const upstreams = [
      upstream('source.pkg.three', 'source', 30),
      upstream('source.pkg.one', 'source', 10),
      upstream('source.pkg.two', 'source', 20),
    ];

    const first = reviewDbtSnapshotSourceRetargets({
      classifiedSnapshotIds: ['snapshot.z.two', 'snapshot.a.one'],
      before: { complete: true, snapshots: snapshotsBefore, upstreams },
      after: { complete: true, snapshots: snapshotsAfter, upstreams },
    });
    const second = reviewDbtSnapshotSourceRetargets({
      classifiedSnapshotIds: ['snapshot.a.one', 'snapshot.z.two'],
      before: {
        complete: true,
        snapshots: [...snapshotsBefore].reverse(),
        upstreams: [...upstreams].reverse(),
      },
      after: {
        complete: true,
        snapshots: [...snapshotsAfter].reverse(),
        upstreams: [...upstreams].reverse(),
      },
    });

    expect(first).toEqual(second);
    expect(first.assessments.map((a) => a.unique_id)).toEqual(['snapshot.a.one', 'snapshot.z.two']);
  });

  it('treats incomplete capture flags conservatively even when a snapshot is missing in after', () => {
    const result = reviewDbtSnapshotSourceRetargets({
      classifiedSnapshotIds: ['snapshot.pkg.maybe-removed'],
      before: {
        complete: true,
        snapshots: [snapshot('snapshot.pkg.maybe-removed', ['source.pkg.raw.a'], 1)],
        upstreams: [upstream('source.pkg.raw.a', 'source', 2)],
      },
      after: {
        complete: false,
        snapshots: [],
        upstreams: [],
      },
    });

    expect(result.assessments[0]?.status).toBe('incomplete-capture');
  });

  it('rejects malformed, duplicate-requirement, and unbounded inputs', () => {
    expect(() =>
      reviewDbtSnapshotSourceRetargets({
        classifiedSnapshotIds: ['snapshot.pkg.a', 'snapshot.pkg.a'],
        before: { complete: true, snapshots: [], upstreams: [] },
        after: { complete: true, snapshots: [], upstreams: [] },
      }),
    ).toThrow('invalid normalized input');

    expect(() =>
      reviewDbtSnapshotSourceRetargets({
        classifiedSnapshotIds: ['bad id'],
        before: { complete: true, snapshots: [], upstreams: [] },
        after: { complete: true, snapshots: [], upstreams: [] },
      }),
    ).toThrow('invalid normalized input');

    expect(() =>
      reviewDbtSnapshotSourceRetargets({
        classifiedSnapshotIds: Array.from({ length: 1001 }, (_, index) => `snapshot.pkg.${index}`),
        before: { complete: true, snapshots: [], upstreams: [] },
        after: { complete: true, snapshots: [], upstreams: [] },
      }),
    ).toThrow('invalid normalized input');
  });
});
