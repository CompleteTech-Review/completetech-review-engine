import { describe, expect, it } from 'vitest';
import { assessDataStewardDbtResults } from '../src/datasteward-dbt-results.js';

const scope = { installationId: 1, repositoryId: 2, headSha: 'a'.repeat(40) };
const invocationId = 'invocation-1';
const modelUniqueId = 'model.analytics.orders';
const testUniqueId = 'test.analytics.not_null_orders_id.abc123';
const finding = {
  id: 'finding-1',
  headSha: scope.headSha,
  evidenceLevel: 'model_inferred' as const,
};
const association = {
  ...scope,
  invocationId,
  modelUniqueId,
  testUniqueId,
  findingId: finding.id,
  verified: true,
};
const runResults = (results: unknown[], complete = true, invocation = invocationId) =>
  assessDataStewardDbtResults(
    {
      scope,
      finding,
      invocationId,
      modelUniqueId,
      testUniqueId,
      association,
      complete,
      runResults: { invocationId: invocation, results },
    },
    scope,
  );
const failure = { uniqueId: testUniqueId, status: 'fail', failures: 1 };

describe('DataSteward dbt run_results', () => {
  it('maps a matched failing assertion through the verified scoped association', () => {
    expect(runResults([failure])).toMatchObject({
      evidenceLevel: 'test_reproduced',
      evidenceRefs: [`dbt:${invocationId}:${testUniqueId}`],
      card: 'Matching CI evidence supports this finding.',
      summary: 'Matching CI evidence supports this finding.',
    });
  });

  it("doesn't match another package's similarly named test or infer by model name", () => {
    expect(
      runResults([{ ...failure, uniqueId: 'test.other.not_null_orders_id.abc123' }]),
    ).toMatchObject({
      evidenceLevel: 'model_inferred',
      evidenceRefs: [],
    });
    expect(
      assessDataStewardDbtResults(
        {
          scope,
          finding,
          invocationId,
          modelUniqueId,
          testUniqueId,
          association: { ...association, verified: false },
          complete: true,
          runResults: { invocationId, results: [failure] },
        },
        scope,
      ).evidenceLevel,
    ).toBe('model_inferred');
  });

  it('does not promote duplicate test IDs, even when their outcomes agree', () => {
    expect(runResults([failure, failure])).toMatchObject({
      evidenceLevel: 'model_inferred',
      evidenceRefs: [],
    });
  });

  it('rejects stale result scopes and invocation mismatches', () => {
    expect(() =>
      assessDataStewardDbtResults(
        {
          scope,
          finding,
          invocationId,
          modelUniqueId,
          testUniqueId,
          association: { ...association, headSha: 'b'.repeat(40) },
          complete: true,
          runResults: { invocationId, results: [failure] },
        },
        scope,
      ),
    ).toThrow('DataSteward dbt results scope mismatch');
    expect(() => runResults([failure], true, 'other-invocation')).toThrow(
      'DataSteward dbt results invocation mismatch',
    );
  });

  it('distinguishes assertion failures from errors, warnings, skipped tests and non-test nodes', () => {
    expect(
      runResults([
        { uniqueId: testUniqueId, status: 'error', failures: 0 },
        { uniqueId: testUniqueId, status: 'warn', failures: 1 },
        { uniqueId: testUniqueId, status: 'skipped', failures: 0 },
        { uniqueId: 'model.analytics.orders', status: 'fail', failures: 1 },
      ]).evidenceLevel,
    ).toBe('model_inferred');
    expect(runResults([{ ...failure, failures: 0 }]).evidenceLevel).toBe('model_inferred');
  });

  it('reports partial and absent results consistently in the card and summary', () => {
    const partial = runResults([], false);
    expect(partial.card).toContain('unknown');
    expect(partial.summary).toContain('unknown');
    expect(partial.card).toContain('incomplete');
    expect(partial.summary).toContain('incomplete');
    const absent = runResults([]);
    expect(absent.card).toContain('No CI evidence');
    expect(absent.summary).toContain('No CI evidence');
  });

  it('rejects raw sample data and compiled SQL without echoing it', () => {
    for (const extra of [
      { sampleRows: [{ email: 'private-row@example.invalid' }] },
      { compiledCode: 'select private_column from private_table' },
    ]) {
      let error = '';
      try {
        runResults([{ ...failure, ...extra }]);
      } catch (caught) {
        error = String(caught);
      }
      expect(error).toContain('Invalid DataSteward dbt run_results');
      expect(error).not.toContain('private');
    }
  });
});
