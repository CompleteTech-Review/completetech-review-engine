import { describe, expect, it } from 'vitest';
import {
  reviewDbtSnapshotFreshnessSources,
  type DbtSnapshotFreshnessCapture,
  type DbtSnapshotFreshnessModel,
  type DbtSnapshotFreshnessNode,
} from '../src/dbt-snapshot-freshness-source.js';

const snapshotId = 'snapshot.app.orders';
const modelId = 'model.app.orders';
const snapshotSource = { file: 'snapshots/orders.yml', line: 3 };
const bindingSource = { file: 'snapshots/orders.yml', line: 7 };
const modelSource = { file: 'models/orders.sql', line: 1 };
const columnSource = { file: 'models/orders.sql', line: 5 };

const binding = (columnName = 'modified_at', modelVersion: string | null = '1') => ({
  kind: 'column' as const,
  modelId,
  modelVersion,
  columnName,
  source: bindingSource,
});

const snapshot: DbtSnapshotFreshnessNode = {
  unique_id: snapshotId,
  resource_type: 'snapshot',
  enabled: true,
  strategy: 'timestamp',
  updated_at: binding(),
  source: snapshotSource,
};

const model = (names: string[], version: string | null = '1'): DbtSnapshotFreshnessModel => ({
  unique_id: modelId,
  resource_type: 'model',
  version,
  source: modelSource,
  outputs: {
    complete: true,
    columns: names.map((name) => ({ name, source: columnSource })),
  },
});

const capture = (
  models: DbtSnapshotFreshnessModel[],
  snapshots: DbtSnapshotFreshnessNode[] = [snapshot],
): DbtSnapshotFreshnessCapture => ({ complete: true, snapshots, models });

const supplied = capture([
  {
    ...model([]),
    outputs: {
      complete: true,
      columns: [
        { name: 'id', source: { ...columnSource, line: 4 } },
        { name: 'modified_at', source: columnSource },
      ],
    },
  },
]);
const missing = capture([model(['id'])]);
const status = (after: DbtSnapshotFreshnessCapture, before = supplied) =>
  reviewDbtSnapshotFreshnessSources({ before, after }).assessments[0]?.status;

describe('reviewDbtSnapshotFreshnessSources', () => {
  it('locates a formerly supplied column on the exact bound version across a switch', () => {
    const nextModel = { file: 'models/v2/orders.sql', line: 2 };
    const nextBinding = { ...binding('modified_at', '2'), source: { ...bindingSource, line: 12 } };
    const nextSnapshot = { ...snapshotSource, line: 8 };
    const after = capture(
      [
        model(['modified_at']),
        { ...model(['modified_at'], '2'), unique_id: 'model.other.orders' },
        { ...model(['id'], '2'), source: nextModel },
      ],
      [{ ...snapshot, source: nextSnapshot, updated_at: nextBinding }],
    );
    expect(reviewDbtSnapshotFreshnessSources({ before: supplied, after })).toEqual({
      validatorVersion: '1.0.0',
      evidenceLevel: 'model_inferred',
      assessments: [
        {
          unique_id: snapshotId,
          status: 'missing-column',
          evidenceLevel: 'model_inferred',
          before: {
            snapshotSources: [snapshotSource],
            strategy: 'timestamp',
            updated_at: binding(),
            modelSource,
            columnSource,
          },
          after: {
            snapshotSources: [nextSnapshot],
            strategy: 'timestamp',
            updated_at: nextBinding,
            modelSource: nextModel,
            columnSource: null,
          },
        },
      ],
    });
  });

  it('distinguishes a stale reference from a corrected binding on the same renamed output', () => {
    const renamed = model(['changed_at']);
    expect(status(capture([renamed]))).toBe('missing-column');
    const corrected = capture([renamed], [{ ...snapshot, updated_at: binding('changed_at') }]);
    expect(status(corrected)).toBe('binding-changed');
    expect(status(capture([renamed], [{ ...snapshot, updated_at: binding('typo') }]))).toBe(
      'missing-column',
    );
    expect(status(supplied)).toBe('unchanged');
    expect(status(missing, missing)).toBe('missing-in-before');
  });

  it('isolates model IDs and treats an explicitly unversioned model as its own target', () => {
    const other = { ...model(['modified_at']), unique_id: 'model.other.orders' };
    expect(status(capture([other, model([])]))).toBe('missing-column');
    expect(status(capture([other]))).toBe('unresolved-model');
    const unversioned = { ...snapshot, updated_at: binding('modified_at', null) };
    expect(status(capture([model(['modified_at'])], [unversioned]))).toBe('unresolved-model');
    expect(status(capture([model(['modified_at'], null)], [unversioned]))).toBe('binding-changed');
    expect(
      status(
        capture(
          [model(['modified_at'], '2')],
          [{ ...snapshot, updated_at: binding('modified_at', '2') }],
        ),
      ),
    ).toBe('binding-changed');
  });

  it('follows an explicit model change even when the original model still supplies the column', () => {
    const otherId = 'model.other.orders';
    const retargeted = { ...snapshot, updated_at: { ...binding(), modelId: otherId } };
    const after = (names: string[]) =>
      capture([model(['modified_at']), { ...model(names), unique_id: otherId }], [retargeted]);
    expect(status(after(['modified_at']))).toBe('binding-changed');
    expect(status(after([]))).toBe('missing-column');
    expect(status(capture([model(['modified_at']), { ...model([]), unique_id: otherId }]))).toBe(
      'unchanged',
    );
  });

  it('compares only retained, enabled timestamp snapshots', () => {
    const after = capture([model([])], [{ ...snapshot, unique_id: 'snapshot.other.orders' }]);
    expect(reviewDbtSnapshotFreshnessSources({ before: supplied, after }).assessments).toEqual([]);
    const check = capture([], [{ ...snapshot, strategy: 'check', updated_at: null }]);
    expect(status(check)).toBe('non-timestamp');
    expect(status(missing, check)).toBe('non-timestamp');
    expect(status(capture([], [{ ...snapshot, enabled: false }]))).toBe('disabled');
    expect(status(capture([], [{ ...snapshot, strategy: null }]))).toBe('incomplete-capture');
  });

  it('withholds conclusions for either incomplete capture or inventory and unresolved references', () => {
    const partial = capture([{ ...model([]), outputs: { complete: false, columns: [] } }]);
    for (const revision of [
      { ...missing, complete: false },
      partial,
      capture([{ ...model([]), outputs: null }]),
    ]) {
      expect(status(revision)).toBe('incomplete-capture');
      expect(status(missing, revision)).toBe('incomplete-capture');
    }
    const partialWithMatch = capture([
      {
        ...model([]),
        outputs: { complete: false, columns: [{ name: 'modified_at', source: columnSource }] },
      },
    ]);
    expect(status(missing, partialWithMatch)).toBe('incomplete-capture');
    expect(status(partialWithMatch)).toBe('incomplete-capture');
    expect(status(missing, capture([]))).toBe('unresolved-model');
    expect(status(capture([], [{ ...snapshot, updated_at: null }]))).toBe('unresolved-reference');
  });

  it('does not infer a column from a computed expression with unknown dependencies or echo raw fields', () => {
    const computed = {
      kind: 'expression' as const,
      source: bindingSource,
      sql: 'coalesce(modified_at, created_at)',
    };
    const expression = capture([model([])], [{ ...snapshot, updated_at: computed }]);
    const report = reviewDbtSnapshotFreshnessSources({ before: supplied, after: expression });
    expect(report.assessments[0]?.status).toBe('unresolved-reference');
    expect(report.assessments[0]?.after.updated_at).toEqual({
      kind: 'expression',
      source: bindingSource,
    });
    expect(status(missing, expression)).toBe('unresolved-reference');
  });

  it('does not choose between duplicate snapshots, model versions or output columns', () => {
    const earlier = { ...snapshotSource, line: 1 };
    const after = capture([], [snapshot, { ...snapshot, source: earlier }]);
    const report = reviewDbtSnapshotFreshnessSources({ before: supplied, after });
    expect(report.assessments[0]?.status).toBe('duplicate-identity');
    expect(report.assessments[0]?.after.snapshotSources).toEqual([earlier, snapshotSource]);
    expect(status(capture([model([]), model(['modified_at'])]))).toBe('duplicate-identity');
    expect(status(missing, capture([model(['modified_at', 'modified_at'])]))).toBe(
      'duplicate-identity',
    );
  });

  it('orders assessments by exact snapshot ID independently of input ordering', () => {
    const sibling = { ...snapshot, unique_id: 'snapshot.beta.orders', updated_at: binding('id') };
    const snapshots = [sibling, snapshot];
    const before = capture([model(['modified_at', 'id']), model([], '2')], snapshots);
    const after = capture([model(['id'])], snapshots);
    const first = reviewDbtSnapshotFreshnessSources({ before, after });
    const reverse = [...snapshots].reverse();
    expect(first).toEqual(
      reviewDbtSnapshotFreshnessSources({
        before: capture([model([], '2'), model(['id', 'modified_at'])], reverse),
        after: capture([model(['id'])], reverse),
      }),
    );
    expect(first.assessments.map(({ unique_id, status }) => [unique_id, status])).toEqual([
      [snapshotId, 'missing-column'],
      [sibling.unique_id, 'unchanged'],
    ]);
  });

  it('rejects malformed, sparse or oversized normalized inputs even outside retained snapshots', () => {
    const invalid = [
      null,
      { ...missing, complete: 'yes' },
      { ...missing, snapshots: Array(2) },
      { ...missing, snapshots: Array(1001).fill(snapshot) },
      { ...missing, models: Array(1001).fill(model([])) },
      capture([model(Array(1001).fill('id'))]),
      capture([model(['x'.repeat(257)])]),
      capture([model([' '])]),
      capture([model([], 'v'.repeat(257))]),
      capture([{ ...model([]), source: { ...modelSource, line: 0 } }]),
      capture([{ ...model([]), outputs: { complete: true, columns: Array(1) } }]),
      capture([], [{ ...snapshot, unique_id: 'x'.repeat(513) }]),
      capture([], [{ ...snapshot, updated_at: { ...binding(), modelId: 'bad/../id' } }]),
      capture(
        [],
        [{ ...snapshot, updated_at: { ...binding(), source: { file: 'x'.repeat(257), line: 1 } } }],
      ),
      capture([], [{ ...snapshot, updated_at: binding('coalesce(a,b)') }]),
    ];
    for (const after of invalid) {
      expect(() =>
        reviewDbtSnapshotFreshnessSources({
          before: capture([], []),
          after: after as DbtSnapshotFreshnessCapture,
        }),
      ).toThrow('invalid normalized input');
    }
  });
});
