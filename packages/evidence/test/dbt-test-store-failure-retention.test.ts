import { describe, expect, it } from 'vitest';
import {
  compareDbtTestStoreFailureRetention,
  type DbtFailureStorageAttachment,
  type DbtFailureStorageInventory,
} from '../src/dbt-test-store-failure-retention.js';
import type { CoverageStatus } from '../src/retention-path-coverage.js';

const repository = 'example/analytics';
const source = 'warehouse.core.orders';
const output = 'warehouse.audit.orders';
const model = { modelId: 'model.shop.orders', sourceRelation: source, requiresRetentionPath: true };
const test: DbtFailureStorageAttachment = {
  testId: 'test.shop.orders_unique',
  logicalTestId: 'orders.unique',
  modelId: model.modelId,
  scope: { kind: 'column', columnName: 'order_key' },
  resolved: true,
  enabled: true,
  effectiveStoreFailures: true,
  resultRelation: output,
};
const coverage = (revision: string, asset: string, status: CoverageStatus) => ({
  repository,
  revision,
  asset,
  status,
});
function inventory(revision: string, status: CoverageStatus): DbtFailureStorageInventory {
  return {
    repository,
    revision,
    complete: true,
    classifiedModels: [model],
    attachments: [test],
    coverage: [coverage(revision, source, 'observed'), coverage(revision, output, status)],
  };
}
const base = inventory('base', 'observed');
const head = inventory('head', 'missing');
const compare = (
  before: Partial<DbtFailureStorageInventory> = {},
  after: Partial<DbtFailureStorageInventory> = {},
) =>
  compareDbtTestStoreFailureRetention({
    base: { ...base, ...before },
    head: { ...head, ...after },
  });
const finding = {
  baseTestId: test.testId,
  testId: test.testId,
  sourceRelation: source,
  previousResultRelation: output,
  resultRelation: output,
  evidenceLevel: 'model_inferred',
};

describe('dbt stored failure retention', () => {
  it('reports only test and relation references when a covered source loses output protection', () => {
    const attachment = {
      ...test,
      get rows(): never {
        throw new Error('must not read rows');
      },
      get sql(): never {
        throw new Error('must not read SQL');
      },
    };
    expect(compare({}, { attachments: [attachment] })).toStrictEqual({
      evidenceLevel: 'model_inferred',
      findings: [finding],
      uncomparableTestIds: [],
    });
  });

  it('uses the resolved override even when a default or declared target suggests otherwise', () => {
    const off = { ...test, projectStoreFailures: true, effectiveStoreFailures: false };
    const on = { ...test, projectStoreFailures: false, effectiveStoreFailures: true };
    expect(
      compare(
        { attachments: [off], coverage: [coverage('base', source, 'observed')] },
        { attachments: [on] },
      ).findings,
    ).toEqual([{ ...finding, previousResultRelation: null }]);
    expect(compare({}, { attachments: [off] }).findings).toEqual([]);
  });

  it('follows a logical test across a manifest ID change and checks the new relation independently', () => {
    const target = 'warehouse.archive.orders';
    const moved = { ...test, testId: 'test.new.orders_unique', resultRelation: target };
    const after = {
      attachments: [moved],
      coverage: [
        coverage('head', source, 'observed'),
        coverage('head', output, 'observed'),
        coverage('head', target, 'missing'),
        coverage('head', 'another.archive.orders', 'observed'),
      ],
    };
    expect(compare({}, after).findings).toEqual([
      { ...finding, testId: moved.testId, resultRelation: target },
    ]);
    expect(
      compare(
        {},
        {
          attachments: [moved],
          coverage: [...head.coverage, coverage('head', target, 'observed')],
        },
      ).findings,
    ).toEqual([]);
  });

  it('does not repeat an existing gap or report restored or unchanged coverage', () => {
    expect(compare(inventory('base', 'missing')).findings).toEqual([]);
    expect(compare(inventory('base', 'missing'), inventory('head', 'observed')).findings).toEqual(
      [],
    );
    expect(compare({}, inventory('head', 'observed')).findings).toEqual([]);
  });

  it.each(['base', 'head'] as const)(
    'requires an enabled matched test and classified, covered source at %s',
    (side) => {
      const check = (change: Partial<DbtFailureStorageInventory>) =>
        side === 'base' ? compare(change) : compare({}, change);
      for (const change of [
        { attachments: [] },
        { attachments: [{ ...test, enabled: false }] },
        { attachments: [{ ...test, logicalTestId: 'other' }] },
        { attachments: [{ ...test, scope: { kind: 'model' as const } }] },
        { attachments: [{ ...test, scope: { kind: 'column' as const, columnName: 'other' } }] },
        {
          attachments: [{ ...test, modelId: 'model.other.orders' }],
          classifiedModels: [{ ...model, modelId: 'model.other.orders' }],
        },
        { classifiedModels: [] },
        { classifiedModels: [{ ...model, requiresRetentionPath: false }] },
        {
          coverage: [
            coverage(side, source, 'missing'),
            coverage(side, output, side === 'base' ? 'observed' : 'missing'),
          ],
        },
      ])
        expect(check(change).findings).toEqual([]);
    },
  );

  it.each(['base', 'head'] as const)(
    'keeps unresolved inheritance and incomplete evidence at %s inconclusive',
    (side) => {
      for (const change of [
        { attachments: [{ ...test, effectiveStoreFailures: null }] },
        { attachments: [{ ...test, resolved: false, scope: null }] },
        { attachments: [{ ...test, resultRelation: null }] },
        { complete: false },
        { coverage: [coverage(side, source, 'observed')] },
        { coverage: [coverage(side, source, 'observed'), coverage(side, output, 'unknown')] },
        {
          coverage: [
            coverage(side, source, 'unknown'),
            coverage(side, output, side === 'base' ? 'observed' : 'missing'),
          ],
        },
      ]) {
        const result = side === 'base' ? compare(change) : compare({}, change);
        expect(result.findings).toEqual([]);
        expect(result.uncomparableTestIds).toEqual([test.testId]);
      }
    },
  );

  it('keeps identically named outputs in separate schemas distinct and orders by stable test identity', () => {
    const other = 'warehouse.scratch.orders';
    const tests = ['z', 'a', 'b', 'c'].map((id) => ({
      ...test,
      logicalTestId: id,
      testId: 'test.' + id,
      scope: { kind: 'model' as const },
      resultRelation: id === 'b' ? other : output,
    }));
    const before = {
      attachments: tests,
      coverage: [...base.coverage, coverage('base', other, 'observed')],
    };
    const after = {
      attachments: tests.map((t) =>
        t.logicalTestId === 'c' ? { ...t, effectiveStoreFailures: null } : t,
      ),
      coverage: [...head.coverage, coverage('head', other, 'observed')],
    };
    const result = compare(before, after);
    expect(result.findings.map((f) => f.testId)).toEqual(['test.a', 'test.z']);
    expect(result.uncomparableTestIds).toEqual(['test.c']);
    expect(
      compare(
        { ...before, attachments: tests.toReversed() },
        {
          attachments: after.attachments.toReversed(),
          coverage: after.coverage.toReversed(),
        },
      ),
    ).toEqual(result);
  });

  it('checks each bound on otherwise valid, distinct records', () => {
    const attachments = Array.from({ length: 5000 }, (_, i) => ({
      ...test,
      testId: 'test.' + i,
      logicalTestId: 'logical.' + i,
    }));
    const classifiedModels = Array.from({ length: 5000 }, (_, i) => ({
      ...model,
      modelId: 'model.shop.m' + i,
    }));
    const paths = Array.from({ length: 10000 }, (_, i) =>
      coverage('head', 'db.audit.t' + i, 'observed'),
    );
    expect(compare({}, { attachments, classifiedModels, coverage: paths }).findings).toEqual([]);
    for (const change of [
      { attachments: [...attachments, test] },
      { classifiedModels: [...classifiedModels, model] },
      { coverage: [...paths, coverage('head', source, 'observed')] },
    ])
      expect(() => compare({}, change)).toThrow('invalid dbt failure storage inventory');
  });

  it('rejects ambiguous, malformed or mismatched inputs without echoing supplied values', () => {
    for (const change of [
      { repository: 'another', coverage: [] },
      { revision: 'base', coverage: base.coverage },
      { coverage: [coverage('base', output, 'missing')] },
      { coverage: [{ ...coverage('head', output, 'missing'), repository: 'another' }] },
      { coverage: [...head.coverage, coverage('head', output, 'observed')] },
      { classifiedModels: [model, model] },
      { attachments: [test, { ...test, testId: 'test.duplicate' }] },
      { attachments: [test, { ...test, logicalTestId: 'other' }] },
      { attachments: [{ ...test, resultRelation: 'orders' }] },
      { attachments: [{ ...test, resultRelation: 'raw value goes here' }] },
      { attachments: [{ ...test, testId: 'x'.repeat(513) }] },
      { attachments: [{ ...test, effectiveStoreFailures: 'false' }] },
      { coverage: [{ ...coverage('head', output, 'observed'), status: 'absent' }] },
      { attachments: [{ ...test, scope: null }] },
      { attachments: [{ ...test, enabled: 'true' }] },
      { attachments: [{ ...test, resultRelation: 'db.{{schema}}.test' }] },
    ]) {
      expect(() => compare({}, change as Partial<DbtFailureStorageInventory>)).toThrow(
        /^invalid dbt failure storage inventory$/,
      );
    }
  });
});
