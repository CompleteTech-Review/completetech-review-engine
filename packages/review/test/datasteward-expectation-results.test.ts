import { describe, expect, it } from 'vitest';
import { adaptGreatExpectationsResults } from '../src/datasteward-expectation-results.js';

const scope = { installationId: 7, repositoryId: 11, headSha: 'a'.repeat(40) };
const binding = {
  findingId: 'finding-current',
  suiteName: 'orders',
  suiteRevision: 'rev-4',
  expectationType: 'expect_column_values_to_not_be_null',
  column: 'customer_id',
  datasetRef: 'warehouse/orders',
};
const run = {
  ...scope,
  runId: 'run-1',
  executed: true,
  suiteName: binding.suiteName,
  suiteRevision: binding.suiteRevision,
  datasetRef: binding.datasetRef,
  complete: true,
  results: [
    {
      expectationType: binding.expectationType,
      column: binding.column,
      datasetRef: binding.datasetRef,
      status: 'failed',
      observedCount: 3,
      unexpectedCount: 1,
    },
  ],
};
const finding = { id: binding.findingId, headSha: scope.headSha, evidenceLevel: 'model_inferred' };
const adapt = (
  input: unknown = { bindings: [binding], finding, run },
  reviewScope: unknown = scope,
) => adaptGreatExpectationsResults(input, reviewScope);

describe('Great Expectations result adapter', () => {
  it('promotes only a verified executed failure matching suite revision, expectation identity and dataset', () => {
    expect(adapt()).toMatchObject({
      evidenceLevel: 'test_reproduced',
      evidenceRefs: ['run-1'],
    });
  });

  it('does not match stale suite revisions or reported finding IDs', () => {
    const stale = { ...run, suiteRevision: 'rev-3' };
    expect(adapt({ bindings: [binding], finding, run: stale })).toMatchObject({
      evidenceLevel: 'model_inferred',
      evidenceRefs: [],
    });
    const reportedIdIsNotUsed = {
      bindings: [{ ...binding, findingId: 'different-finding' }],
      finding,
      run,
    };
    expect(adapt(reportedIdIsNotUsed)).toMatchObject({
      evidenceLevel: 'model_inferred',
      evidenceRefs: [],
    });
  });

  it('distinguishes repeated expectation types by column and dataset reference', () => {
    const bindings = [binding, { ...binding, findingId: 'other-finding', column: 'order_id' }];
    expect(adapt({ bindings, finding, run })).toMatchObject({
      evidenceLevel: 'test_reproduced',
      evidenceRefs: ['run-1'],
    });
    expect(
      adapt({ bindings: [{ ...binding, datasetRef: 'warehouse/archive' }], finding, run }),
    ).toMatchObject({ evidenceLevel: 'model_inferred', evidenceRefs: [] });
  });

  it('keeps incomplete suites, passed expectations and validation exceptions from promotion', () => {
    expect(adapt({ bindings: [binding], finding, run: { ...run, complete: false } })).toMatchObject(
      {
        evidenceLevel: 'model_inferred',
        evidenceRefs: [],
      },
    );
    expect(
      adapt({
        bindings: [binding],
        finding,
        run: { ...run, results: [{ ...run.results[0], status: 'passed' }] },
      }),
    ).toMatchObject({ evidenceLevel: 'model_inferred', evidenceRefs: [] });
    expect(
      adapt({
        bindings: [binding],
        finding,
        run: { ...run, results: [{ ...run.results[0], status: 'exception' }] },
      }),
    ).toMatchObject({ evidenceLevel: 'model_inferred', evidenceRefs: [] });
  });

  it('binds the run to reviewed scope and head before assessment', () => {
    for (const change of [
      { headSha: 'b'.repeat(40) },
      { repositoryId: 9 },
      { installationId: 9 },
      { executed: false },
    ]) {
      expect(() => adapt({ bindings: [binding], finding, run: { ...run, ...change } })).toThrow();
    }
    expect(() => adapt(undefined, { ...scope, headSha: 'c'.repeat(40) })).toThrow();
  });

  it('rejects sample-row canaries without disclosing their values', () => {
    const canary = 'private-sample-canary-84031';
    let error = '';
    try {
      adapt({
        bindings: [binding],
        finding,
        run: { ...run, results: [{ ...run.results[0], sampleRows: [{ value: canary }] }] },
      });
    } catch (caught) {
      error = String(caught);
    }
    expect(error).toContain('Invalid Great Expectations validation summary');
    expect(error).not.toContain(canary);
  });

  it('accepts bounded metadata and rejects oversized or unknown fields atomically', () => {
    expect(
      adapt({ bindings: [binding], finding, run: { ...run, metadata: { batchLabel: 'nightly' } } }),
    ).toMatchObject({ evidenceLevel: 'test_reproduced' });
    expect(() =>
      adapt({
        bindings: [binding],
        finding,
        run: { ...run, metadata: { blob: 'x'.repeat(4097) } },
      }),
    ).toThrow('Invalid Great Expectations validation summary');
    expect(() =>
      adapt({ bindings: [binding], finding, run: { ...run, rawResult: 'anything' } }),
    ).toThrow('Invalid Great Expectations validation summary');
  });
});
