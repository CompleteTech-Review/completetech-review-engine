import { describe, expect, it } from 'vitest';
import { assessDataStewardPanderaInventory } from '../src/pandera-check-inventory.js';

const scope = { installationId: 7, repositoryId: 19, headSha: 'a'.repeat(40) };
const finding = {
  id: 'finding-1',
  headSha: scope.headSha,
  evidenceLevel: 'model_inferred' as const,
};
const identity = (checkId: string, column?: string, schemaRevision = 'v3') => ({
  datasetId: 'orders',
  schemaRevision,
  scope: column ? { kind: 'column' as const, name: column } : { kind: 'dataframe' as const },
  checkId,
});
const observation = (id = identity('row_count'), fields: Record<string, unknown> = {}) => ({
  ...id,
  status: 'passed',
  failureCount: 0,
  attribution: null,
  ...fields,
});
const input = (expected: ReturnType<typeof identity>[], checks: unknown[], complete = true) => ({
  scope,
  finding,
  complete,
  datasetId: 'orders',
  schemaRevision: 'v3',
  expected,
  checks,
});

describe('DataSteward Pandera check inventory', () => {
  it('reconciles identical check IDs by column and reports absent and unexpected identities', () => {
    const amount = identity('nonnegative', 'amount');
    const quantity = identity('nonnegative', 'quantity');
    const other = identity('unique', 'order_id');
    const result = assessDataStewardPanderaInventory(
      input([amount, quantity], [observation(amount), observation(other)]),
      scope,
    );
    expect(result).toMatchObject({
      complete: false,
      missing: [quantity],
      unexpected: [other],
      assessment: { evidenceLevel: 'model_inferred' },
    });
  });

  it('treats schema revision drift as missing expected and unexpected observed identity', () => {
    const expected = identity('row_count');
    const drifted = identity('row_count', undefined, 'v2');
    expect(
      assessDataStewardPanderaInventory(input([expected], [observation(drifted)]), scope),
    ).toMatchObject({ complete: false, missing: [expected], unexpected: [drifted] });
  });

  it('accepts exact replay and rejects conflicting duplicates', () => {
    const expected = identity('row_count');
    const row = observation(expected);
    expect(assessDataStewardPanderaInventory(input([expected], [row, row]), scope)).toMatchObject({
      complete: true,
      assessment: { evidenceLevel: 'model_inferred' },
    });
    expect(() =>
      assessDataStewardPanderaInventory(
        input([expected], [row, observation(expected, { status: 'unknown' })]),
        scope,
      ),
    ).toThrow('Conflicting Pandera validation observations');
  });

  it('distinguishes a delivered loading error from a missing check', () => {
    const expected = identity('row_count');
    const error = observation(expected, { status: 'schema_loading_error' });
    expect(assessDataStewardPanderaInventory(input([expected], [error]), scope)).toMatchObject({
      complete: true,
      missing: [],
      unexpected: [],
    });
    expect(assessDataStewardPanderaInventory(input([expected], []), scope)).toMatchObject({
      complete: false,
      missing: [expected],
    });
  });

  it('promotes a matching attributed failure only when the expected identity was delivered', () => {
    const expected = identity('nonnegative', 'amount');
    const failed = observation(expected, {
      status: 'failed',
      failureCount: 2,
      attribution: { findingId: finding.id, ...expected },
    });
    const result = assessDataStewardPanderaInventory(input([expected], [failed]), scope);
    expect(result).toMatchObject({
      complete: true,
      assessment: { evidenceLevel: 'test_reproduced' },
    });
    expect(JSON.stringify(result)).not.toContain('failureValues');
    expect(
      assessDataStewardPanderaInventory(input([expected], [failed], false), scope),
    ).toMatchObject({ complete: false, assessment: { evidenceLevel: 'test_reproduced' } });
  });
});
