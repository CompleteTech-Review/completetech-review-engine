import { describe, expect, it } from 'vitest';
import {
  compareDbtTestExclusionTags,
  type DbtTestIdentity,
} from '../src/dbt-test-exclusion-tags.js';

const model = 'model.shop.orders';
const test = (uniqueId: string, fields: Partial<DbtTestIdentity> = {}): DbtTestIdentity => ({
  uniqueId,
  packageName: 'shop',
  name: 'not_null_orders_id',
  modelId: model,
  ...fields,
});
const selection = (
  traces: { testId: string; includedBy?: string[]; excludedBy?: string[] }[],
  complete = true,
) => ({
  complete,
  traces: traces.map((t) => ({
    testId: t.testId,
    includedBy: t.includedBy ?? [],
    excludedBy: t.excludedBy ?? [],
  })),
});
const compare = (
  before: DbtTestIdentity[],
  after: DbtTestIdentity[],
  b: ReturnType<typeof selection>,
  a: ReturnType<typeof selection>,
) =>
  compareDbtTestExclusionTags({
    beforeManifest: { manifestVersion: 'v12', tests: before },
    afterManifest: { manifestVersion: 'v12', tests: after },
    beforeSelection: b,
    afterSelection: a,
  });

describe('dbt test selection loss evidence', () => {
  it('reports tag exclusion with normalized provenance', () => {
    const t = test('test.shop.not_null_orders_id');
    const result = compare(
      [t],
      [t],
      selection([{ testId: t.uniqueId, includedBy: ['tag:critical'] }]),
      selection([
        { testId: t.uniqueId, includedBy: ['tag:critical'], excludedBy: ['tag:skip_ci'] },
      ]),
    );
    expect(result.losses).toMatchObject([
      { testId: t.uniqueId, reason: 'excluded', excludedBy: ['tag:skip_ci'] },
    ]);
    expect(result.evidenceLevel).toBe('model_inferred');
  });

  it('retains a test included indirectly through another selector', () => {
    const t = test('test.shop.indirect');
    const result = compare(
      [t],
      [t],
      selection([{ testId: t.uniqueId, includedBy: ['selector:nightly'] }]),
      selection([{ testId: t.uniqueId, includedBy: ['selector:nightly', 'selector:smoke'] }]),
    );
    expect(result.losses).toEqual([]);
  });

  it('uses package scoped identities for tests with the same name', () => {
    const one = test('test.alpha.shared', { packageName: 'alpha', name: 'shared' });
    const two = test('test.beta.shared', { packageName: 'beta', name: 'shared' });
    const result = compare(
      [one, two],
      [two],
      selection([
        { testId: one.uniqueId, includedBy: ['all'] },
        { testId: two.uniqueId, includedBy: ['all'] },
      ]),
      selection([{ testId: two.uniqueId, includedBy: ['all'] }]),
    );
    expect(result.losses.map((x) => x.testId)).toEqual([one.uniqueId]);
  });

  it('leaves moved column tests inconclusive and treats empty complete selection as meaningful', () => {
    const old = test('test.shop.old_column', { name: 'unique_test', columnName: 'old_col' });
    const moved = test('test.shop.new_column', { name: 'unique_test', columnName: 'new_col' });
    const movedResult = compare(
      [old],
      [moved],
      selection([{ testId: old.uniqueId, includedBy: ['all'] }]),
      selection([{ testId: moved.uniqueId }]),
    );
    expect(movedResult.losses).toEqual([]);
    expect(movedResult.diagnostics).toContainEqual({
      code: 'moved-column',
      beforeTestId: old.uniqueId,
      afterTestId: moved.uniqueId,
    });
    const empty = compare(
      [old],
      [old],
      selection([{ testId: old.uniqueId, includedBy: ['all'] }]),
      selection([{ testId: old.uniqueId }]),
    );
    expect(empty.losses[0]?.reason).toBe('excluded');
  });

  it('distinguishes manifest removal and makes incomplete selection or missing traces inconclusive', () => {
    const t = test('test.shop.removed');
    const removed = compare(
      [t],
      [],
      selection([{ testId: t.uniqueId, includedBy: ['all'] }]),
      selection([]),
    );
    expect(removed.losses[0]?.reason).toBe('removed-from-manifest');
    const incomplete = compare(
      [t],
      [t],
      selection([{ testId: t.uniqueId, includedBy: ['all'] }]),
      selection([], false),
    );
    expect(incomplete.losses).toEqual([]);
    expect(incomplete.diagnostics).toContainEqual({ code: 'incomplete-selection', side: 'after' });
    const missing = compare(
      [t],
      [t],
      selection([{ testId: t.uniqueId, includedBy: ['all'] }]),
      selection([]),
    );
    expect(missing.losses).toEqual([]);
    expect(missing.diagnostics).toContainEqual({
      code: 'incomplete-trace',
      side: 'after',
      testId: t.uniqueId,
    });
  });

  it('keeps duplicate logical identities inconclusive across versioned manifests', () => {
    const first = test('test.shop.first');
    const duplicate = test('test.shop.second');
    const result = compare(
      [first, duplicate],
      [first],
      selection([
        { testId: first.uniqueId, includedBy: ['all'] },
        { testId: duplicate.uniqueId, includedBy: ['all'] },
      ]),
      selection([{ testId: first.uniqueId, includedBy: ['all'] }]),
    );
    expect(result.losses).toEqual([]);
    expect(result.diagnostics).toContainEqual({
      code: 'ambiguous-identity',
      identity: JSON.stringify(['shop', 'not_null_orders_id', model, null]),
    });
  });
});
