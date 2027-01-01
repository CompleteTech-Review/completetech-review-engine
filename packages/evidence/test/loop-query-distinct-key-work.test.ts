import { describe, expect, it } from 'vitest';
import {
  LOOP_QUERY_DISTINCT_KEY_WORK_VERSION,
  compareLoopQueryDistinctKeyWork,
  type LoopQueryDistinctKeyWorkload,
  type LoopQueryKeyBatch,
} from '../src/loop-query-distinct-key-work.js';

const batch = (
  batchIdentity: string,
  keys: readonly (string | null)[] | null,
): LoopQueryKeyBatch => ({
  batchIdentity,
  keys,
});

const workload = (
  batches: readonly LoopQueryKeyBatch[],
  overrides: Partial<LoopQueryDistinctKeyWorkload> = {},
): LoopQueryDistinctKeyWorkload => ({
  scopeIdentity: 'loop/orders',
  siteIdentity: 'site/load-items',
  readIdentity: 'read/items-by-id',
  tenantIdentity: 'tenant/a',
  predicateIdentity: 'predicate/active',
  file: 'src/orders.ts',
  line: 12,
  repeatable: 'repeatable',
  interveningWrite: 'none',
  batchesComplete: true,
  batches,
  ...overrides,
});

const snapshot = (workloads: readonly LoopQueryDistinctKeyWorkload[], complete = true) => ({
  complete,
  workloads,
});

describe('loop query distinct key work', () => {
  it('ignores repeated keys confined to a single batch', () => {
    const result = compareLoopQueryDistinctKeyWork({
      before: snapshot([workload([batch('b1', ['k1', 'k2'])], { line: 10 })]),
      after: snapshot([workload([batch('b1', ['k1', 'k1', 'k2', 'k2'])], { line: 14 })]),
    });
    expect(result).toEqual({
      validatorVersion: LOOP_QUERY_DISTINCT_KEY_WORK_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [],
    });
  });

  it('measures redundant key work for overlap across three batches', () => {
    const result = compareLoopQueryDistinctKeyWork({
      before: snapshot([
        workload([batch('b1', ['k1', 'k2']), batch('b2', ['k3', 'k4']), batch('b3', ['k5'])], {
          line: 10,
        }),
      ]),
      after: snapshot([
        workload(
          [
            batch('b1', ['k1', 'k2', 'k2']),
            batch('b2', ['k2', 'k3']),
            batch('b3', ['k1', 'k2', 'k3']),
          ],
          { file: 'src/orders-loader.ts', line: 28 },
        ),
      ]),
    });

    expect(result).toEqual({
      validatorVersion: LOOP_QUERY_DISTINCT_KEY_WORK_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [
        {
          code: 'redundant-key-work-increased',
          scopeIdentity: 'loop/orders',
          siteIdentity: 'site/load-items',
          readIdentity: 'read/items-by-id',
          tenantIdentity: 'tenant/a',
          predicateIdentity: 'predicate/active',
          before: {
            file: 'src/orders.ts',
            line: 10,
            batchCount: 3,
            distinctPerBatchWork: 5,
            distinctUnionWork: 5,
            redundantKeyWork: 0,
          },
          after: {
            file: 'src/orders-loader.ts',
            line: 28,
            batchCount: 3,
            distinctPerBatchWork: 7,
            distinctUnionWork: 3,
            redundantKeyWork: 4,
          },
          redundantKeyWorkDelta: 4,
          evidenceLevel: 'model_inferred',
        },
      ],
    });

    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain('latency');
    expect(serialized).not.toContain('cache');
    expect(serialized).not.toContain('"k1"');
    expect(serialized).not.toContain('"k2"');
  });

  it('produces identical deterministic results when batches and workloads are reordered', () => {
    const beforeA = workload([batch('b1', ['k1', 'k2']), batch('b2', ['k3'])], {
      scopeIdentity: 'loop/a',
    });
    const beforeB = workload([batch('b1', ['x1']), batch('b2', ['x2'])], {
      scopeIdentity: 'loop/b',
    });
    const afterA = workload(
      [batch('b1', ['k1', 'k2']), batch('b2', ['k2', 'k3']), batch('b3', ['k1'])],
      { scopeIdentity: 'loop/a', line: 20 },
    );
    const afterB = workload([batch('b1', ['x1', 'x2']), batch('b2', ['x2', 'x3'])], {
      scopeIdentity: 'loop/b',
      line: 30,
    });

    const first = compareLoopQueryDistinctKeyWork({
      before: snapshot([beforeA, beforeB]),
      after: snapshot([afterA, afterB]),
    });
    const reordered = compareLoopQueryDistinctKeyWork({
      before: snapshot([
        workload([...beforeB.batches].reverse(), { scopeIdentity: 'loop/b' }),
        workload([...beforeA.batches].reverse(), { scopeIdentity: 'loop/a' }),
      ]),
      after: snapshot([
        workload([...afterB.batches].reverse(), { scopeIdentity: 'loop/b', line: 30 }),
        workload([...afterA.batches].reverse(), { scopeIdentity: 'loop/a', line: 20 }),
      ]),
    });

    expect(reordered).toEqual(first);
    expect(
      first.diagnostics.map((item) =>
        item.code === 'inconclusive' ? item.code : item.scopeIdentity,
      ),
    ).toEqual(['loop/a', 'loop/b']);
  });

  it('keeps separate tenants and predicates independent', () => {
    const result = compareLoopQueryDistinctKeyWork({
      before: snapshot([
        workload([batch('b1', ['k1', 'k2'])], {
          siteIdentity: 'site/tenant',
          tenantIdentity: 'tenant/a',
        }),
        workload([batch('b1', ['k1', 'k2'])], {
          siteIdentity: 'site/predicate',
          predicateIdentity: 'predicate/active',
        }),
      ]),
      after: snapshot([
        workload([batch('b1', ['k1', 'k2']), batch('b2', ['k1', 'k2'])], {
          siteIdentity: 'site/tenant',
          tenantIdentity: 'tenant/b',
        }),
        workload([batch('b1', ['k1', 'k2']), batch('b2', ['k1', 'k2'])], {
          siteIdentity: 'site/predicate',
          predicateIdentity: 'predicate/archived',
        }),
      ]),
    });
    expect(result.status).toBe('complete');
    expect(result.diagnostics).toEqual([]);
  });

  it('returns inconclusive for missing key identities or incomplete inputs', () => {
    const baseBefore = workload([batch('b1', ['k1', 'k2'])]);

    expect(
      compareLoopQueryDistinctKeyWork({
        before: snapshot([baseBefore]),
        after: snapshot([workload([batch('b1', ['k1', null]), batch('b2', ['k1'])])]),
      }),
    ).toMatchObject({ status: 'inconclusive', diagnostics: [{ code: 'inconclusive' }] });

    expect(
      compareLoopQueryDistinctKeyWork({
        before: snapshot([baseBefore]),
        after: snapshot([workload([batch('b1', null), batch('b2', ['k1'])])]),
      }),
    ).toMatchObject({ status: 'inconclusive', diagnostics: [{ code: 'inconclusive' }] });

    expect(
      compareLoopQueryDistinctKeyWork({
        before: snapshot([baseBefore]),
        after: snapshot([workload([batch('b1', ['k1'])], { batchesComplete: false })]),
      }),
    ).toMatchObject({ status: 'inconclusive', diagnostics: [{ code: 'inconclusive' }] });

    expect(
      compareLoopQueryDistinctKeyWork({
        before: snapshot([baseBefore], false),
        after: snapshot([workload([batch('b1', ['k1']), batch('b2', ['k1'])])]),
      }),
    ).toMatchObject({ status: 'inconclusive', diagnostics: [{ code: 'inconclusive' }] });

    expect(
      compareLoopQueryDistinctKeyWork({
        before: snapshot([baseBefore]),
        after: snapshot([
          workload([batch('b1', ['k1']), batch('b2', ['k1'])], { repeatable: 'unknown' }),
        ]),
      }),
    ).toMatchObject({ status: 'inconclusive', diagnostics: [{ code: 'inconclusive' }] });

    expect(
      compareLoopQueryDistinctKeyWork({
        before: snapshot([baseBefore]),
        after: snapshot([
          workload([batch('b1', ['k1']), batch('b2', ['k1'])], { interveningWrite: 'unknown' }),
        ]),
      }),
    ).toMatchObject({ status: 'inconclusive', diagnostics: [{ code: 'inconclusive' }] });
  });

  it('does not report redundancy across an intervening write or non-repeatable read', () => {
    const result = compareLoopQueryDistinctKeyWork({
      before: snapshot([
        workload([batch('b1', ['k1'])], { siteIdentity: 'site/write' }),
        workload([batch('b1', ['k1'])], { siteIdentity: 'site/mutable' }),
      ]),
      after: snapshot([
        workload([batch('b1', ['k1']), batch('b2', ['k1'])], {
          siteIdentity: 'site/write',
          interveningWrite: 'present',
        }),
        workload([batch('b1', ['k1']), batch('b2', ['k1'])], {
          siteIdentity: 'site/mutable',
          repeatable: 'not-repeatable',
        }),
      ]),
    });
    expect(result.status).toBe('complete');
    expect(result.diagnostics).toEqual([]);
  });

  it('rejects malformed, duplicate, and oversized inputs', () => {
    expect(() => compareLoopQueryDistinctKeyWork(null as never)).toThrow();
    expect(() =>
      compareLoopQueryDistinctKeyWork({
        before: snapshot([]),
        after: snapshot([workload([batch('b1', [''])])]),
      }),
    ).toThrow();
    expect(() =>
      compareLoopQueryDistinctKeyWork({
        before: snapshot([]),
        after: snapshot([workload([batch('b1', ['k1'])], { file: '../escape.ts' })]),
      }),
    ).toThrow();
    expect(() =>
      compareLoopQueryDistinctKeyWork({
        before: snapshot([]),
        after: snapshot([workload([batch('b1', ['k1'])], { line: 0 })]),
      }),
    ).toThrow();
    expect(() =>
      compareLoopQueryDistinctKeyWork({
        before: snapshot([]),
        after: snapshot([workload([batch('b1', ['k1']), batch('b1', ['k2'])])]),
      }),
    ).toThrow();
    expect(() =>
      compareLoopQueryDistinctKeyWork({
        before: snapshot([]),
        after: snapshot([workload([batch('b1', ['k1'])]), workload([batch('b2', ['k2'])])]),
      }),
    ).toThrow();
    expect(() =>
      compareLoopQueryDistinctKeyWork({
        before: snapshot([]),
        after: snapshot([
          workload([
            batch(
              'b1',
              Array.from({ length: 1_001 }, (_, index) => `k-${index}`),
            ),
          ]),
        ]),
      }),
    ).toThrow();
  });
});
