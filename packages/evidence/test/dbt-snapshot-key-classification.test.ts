import { describe, expect, it } from 'vitest';
import { compareDbtSnapshotKeyClassification } from '../src/dbt-snapshot-key-classification.js';

const snapshot = (
  uniqueId: string,
  components: { expression: string; source?: { modelId: string; columnName: string } }[],
) => ({
  uniqueId,
  keyComponents: components,
});
const source = (modelId: string, columnName: string) => ({ modelId, columnName });
const classified = (modelId: string, columnName: string, classificationIds: string[]) => ({
  modelId,
  columnName,
  classificationIds,
});
const revision = (
  snapshots: ReturnType<typeof snapshot>[],
  classifiedColumns: ReturnType<typeof classified>[],
  complete = true,
) => ({
  complete,
  snapshots,
  classifiedColumns,
});
const compare = (base: object, head: object) =>
  compareDbtSnapshotKeyClassification({ base: base as never, head: head as never });

describe('dbt snapshot key classification', () => {
  it('ignores key component reordering and reports only newly exposed coordinates', () => {
    const result = compare(
      revision(
        [
          snapshot('snapshot.pkg.orders', [
            { expression: 'account_id', source: source('model.pkg.orders', 'account_id') },
            { expression: 'region', source: source('model.pkg.orders', 'region') },
          ]),
        ],
        [classified('model.pkg.orders', 'account_id', ['pii'])],
      ),
      revision(
        [
          snapshot('snapshot.pkg.orders', [
            { expression: 'region', source: source('model.pkg.orders', 'region') },
            { expression: 'account_id', source: source('model.pkg.orders', 'account_id') },
          ]),
        ],
        [classified('model.pkg.orders', 'account_id', ['pii'])],
      ),
    );
    expect(result.exposures).toEqual([]);
    expect(result.evidenceLevel).toBe('model_inferred');
  });

  it('emits one observation per retained snapshot and source column when snapshots share a source', () => {
    const old = revision(
      [snapshot('snapshot.alpha.contact', []), snapshot('snapshot.beta.contact', [])],
      [classified('model.pkg.people', 'email', ['pii'])],
    );
    const now = revision(
      [
        snapshot('snapshot.alpha.contact', [
          { expression: 'email', source: source('model.pkg.people', 'email') },
        ]),
        snapshot('snapshot.beta.contact', [
          { expression: 'email', source: source('model.pkg.people', 'email') },
        ]),
      ],
      [classified('model.pkg.people', 'email', ['pii'])],
    );
    expect(compare(old, now).exposures).toEqual([
      {
        snapshotId: 'snapshot.alpha.contact',
        sourceModelId: 'model.pkg.people',
        sourceColumnName: 'email',
        classificationIds: ['pii'],
        causes: ['key_changed'],
        evidenceLevel: 'model_inferred',
      },
      {
        snapshotId: 'snapshot.beta.contact',
        sourceModelId: 'model.pkg.people',
        sourceColumnName: 'email',
        classificationIds: ['pii'],
        causes: ['key_changed'],
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('attributes a newly added classification on an unchanged key component', () => {
    const key = [
      snapshot('snapshot.pkg.people', [
        { expression: 'email', source: source('model.pkg.people', 'email') },
      ]),
    ];
    const result = compare(
      revision(key, [classified('model.pkg.people', 'email', ['existing'])]),
      revision(key, [classified('model.pkg.people', 'email', ['existing', 'pii'])]),
    );
    expect(result.exposures).toEqual([
      {
        snapshotId: 'snapshot.pkg.people',
        sourceModelId: 'model.pkg.people',
        sourceColumnName: 'email',
        classificationIds: ['existing', 'pii'],
        causes: ['classification_changed'],
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('does not report removed key components or unresolved expression lineage', () => {
    const result = compare(
      revision(
        [
          snapshot('snapshot.pkg.events', [
            { expression: 'email', source: source('model.pkg.events', 'email') },
            { expression: 'lower(email)' },
          ]),
        ],
        [classified('model.pkg.events', 'email', ['pii'])],
      ),
      revision(
        [snapshot('snapshot.pkg.events', [{ expression: 'lower(email)' }])],
        [classified('model.pkg.events', 'email', ['pii'])],
      ),
    );
    expect(result.exposures).toEqual([]);
  });

  it('qualifies same-named columns by package model ID and withholds incomplete comparisons', () => {
    const oldKey = [
      snapshot('snapshot.pkg.customer', [
        { expression: 'id', source: source('model.one.customer', 'id') },
      ]),
    ];
    const newKey = [
      snapshot('snapshot.pkg.customer', [
        { expression: 'id', source: source('model.two.customer', 'id') },
      ]),
    ];
    expect(
      compare(
        revision(oldKey, [
          classified('model.one.customer', 'id', ['pii']),
          classified('model.two.customer', 'id', ['pii']),
        ]),
        revision(newKey, [
          classified('model.one.customer', 'id', ['pii']),
          classified('model.two.customer', 'id', ['pii']),
        ]),
      ).exposures,
    ).toEqual([
      {
        snapshotId: 'snapshot.pkg.customer',
        sourceModelId: 'model.two.customer',
        sourceColumnName: 'id',
        classificationIds: ['pii'],
        causes: ['key_changed'],
        evidenceLevel: 'model_inferred',
      },
    ]);
    expect(compare(revision(oldKey, []), revision(newKey, [], false)).uncomparable).toEqual([
      'incomplete-head-coverage',
    ]);
  });

  it('rejects duplicate snapshot and classification coordinates', () => {
    expect(() =>
      compare(
        revision([snapshot('snapshot.pkg.x', []), snapshot('snapshot.pkg.x', [])], []),
        revision([], []),
      ),
    ).toThrow();
    expect(() =>
      compare(
        revision([], [classified('model.pkg.x', 'id', []), classified('model.pkg.x', 'id', [])]),
        revision([], []),
      ),
    ).toThrow();
  });
});
