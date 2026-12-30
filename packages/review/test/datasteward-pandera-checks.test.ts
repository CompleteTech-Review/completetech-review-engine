import { describe, expect, it } from 'vitest';
import { assessDataStewardPanderaChecks } from '../src/datasteward-pandera-checks.js';

const scope = { installationId: 7, repositoryId: 19, headSha: 'a'.repeat(40) };
const finding = {
  id: 'finding-1',
  headSha: scope.headSha,
  evidenceLevel: 'model_inferred' as const,
};
const baseCheck = {
  datasetId: 'orders',
  schemaRevision: 'v3',
  scope: { kind: 'column' as const, name: 'amount' },
  checkId: 'greater_than_zero',
  status: 'failed' as const,
  failureCount: 2,
  attribution: {
    findingId: finding.id,
    datasetId: 'orders',
    schemaRevision: 'v3',
    scope: { kind: 'column' as const, name: 'amount' },
    checkId: 'greater_than_zero',
  },
};
const input = (checks: unknown[], complete = true) => ({
  scope,
  finding,
  complete,
  datasetId: 'orders',
  schemaRevision: 'v3',
  checks,
});
const assess = (checks: unknown[], reviewScope: unknown = scope, complete = true) =>
  assessDataStewardPanderaChecks(input(checks, complete), reviewScope);

describe('DataSteward Pandera validation summaries', () => {
  it('confirms lazy batches with several failures and distinguishes reused check names by column', () => {
    const secondColumn = {
      ...baseCheck,
      scope: { kind: 'column' as const, name: 'quantity' },
      failureCount: 3,
      attribution: {
        ...baseCheck.attribution,
        scope: { kind: 'column' as const, name: 'quantity' },
      },
    };
    expect(assess([baseCheck, secondColumn])).toMatchObject({
      evidenceLevel: 'test_reproduced',
      evidenceRefs: expect.arrayContaining(['pandera:041275b07489a99b64d973ea6c5dd607']),
    });
  });

  it('accepts long identities with bounded, stable and distinct evidence references', () => {
    const datasetId = 'customer_orders_fact_table_2026';
    const schemaRevision = 'a'.repeat(40);
    const scope = { kind: 'column' as const, name: 'order_total_amount_usd' };
    const checkId = 'expect_column_values_to_be_between';
    const check = {
      ...baseCheck,
      datasetId,
      schemaRevision,
      scope,
      checkId,
      attribution: { findingId: finding.id, datasetId, schemaRevision, scope, checkId },
    };
    const summary = { ...input([check]), datasetId, schemaRevision };
    const result = assessDataStewardPanderaChecks(summary, summary.scope);
    expect(result.evidenceLevel).toBe('test_reproduced');
    expect(result.evidenceRefs).toHaveLength(1);
    expect(result.evidenceRefs[0]).toMatch(/^pandera:[a-f0-9]{32}$/);
    expect(JSON.stringify(result)).not.toContain(datasetId);
    expect(JSON.stringify(result)).not.toContain(scope.name);
    expect(assessDataStewardPanderaChecks(summary, summary.scope).evidenceRefs).toEqual(
      result.evidenceRefs,
    );
    const other = {
      ...check,
      checkId: 'another_check',
      attribution: { ...check.attribution, checkId: 'another_check' },
    };
    const otherResult = assessDataStewardPanderaChecks(
      { ...summary, checks: [other] },
      summary.scope,
    );
    expect(otherResult.evidenceRefs[0]).not.toEqual(result.evidenceRefs[0]);
    expect(() =>
      assessDataStewardPanderaChecks(
        { ...summary, checks: [{ ...check, status: 'passed', failureCount: 0 }] },
        summary.scope,
      ),
    ).not.toThrow();
  });

  it('requires exact dataset and schema identity plus independent tuple attribution', () => {
    expect(
      assess([
        { ...baseCheck, schemaRevision: 'v2' },
        {
          ...baseCheck,
          checkId: 'other_dataset_check',
          attribution: {
            ...baseCheck.attribution,
            checkId: 'other_dataset_check',
            datasetId: 'other-dataset',
          },
        },
        {
          ...baseCheck,
          checkId: 'other_finding_check',
          attribution: {
            ...baseCheck.attribution,
            checkId: 'other_finding_check',
            findingId: 'another-finding',
          },
        },
      ]),
    ).toMatchObject({ evidenceLevel: 'model_inferred', evidenceRefs: [] });
  });

  it('does not promote loading errors, skipped checks, unknown coverage, or passing checks', () => {
    const checks = [
      { ...baseCheck, checkId: 'loading', status: 'schema_loading_error', failureCount: 0 },
      { ...baseCheck, checkId: 'skipped', status: 'skipped', failureCount: 0 },
      { ...baseCheck, checkId: 'unknown', status: 'unknown', failureCount: 0 },
      { ...baseCheck, checkId: 'passing', status: 'passed', failureCount: 0 },
    ];
    expect(assess(checks)).toMatchObject({ evidenceLevel: 'model_inferred', evidenceRefs: [] });
  });

  it('rejects malformed counts and conflicting observations atomically', () => {
    expect(() => assess([{ ...baseCheck, failureCount: -1 }])).toThrow(
      'Invalid Pandera validation summary',
    );
    expect(() => assess([{ ...baseCheck, failureCount: 1.5 }])).toThrow(
      'Invalid Pandera validation summary',
    );
    expect(() => assess([{ ...baseCheck, failureCount: 0 }])).toThrow(
      'Malformed Pandera failure count',
    );
    expect(() => assess([baseCheck, { ...baseCheck, failureCount: 4 }])).toThrow(
      'Conflicting Pandera validation observations',
    );
  });

  it('ignores individual failure values and rejects them even as extra fields', () => {
    const privateValue = 'synthetic-row-value-938';
    const result = assess([baseCheck]);
    expect(JSON.stringify(result)).not.toContain(privateValue);
    expect(() => assess([{ ...baseCheck, failureValues: [privateValue] }])).toThrow(
      'Invalid Pandera validation summary',
    );
  });

  it('rejects stale heads and wrong repositories through the existing assessment boundary', () => {
    expect(() => assess([baseCheck], { ...scope, headSha: 'b'.repeat(40) })).toThrow(
      'DataSteward CI evidence scope mismatch',
    );
    expect(() => assess([baseCheck], { ...scope, repositoryId: 20 })).toThrow(
      'DataSteward CI evidence scope mismatch',
    );
  });

  it('preserves empty evidence messaging on the card and summary', () => {
    const empty = assess([]);
    expect(empty.card).toContain('No CI evidence is available');
    expect(empty.summary).toContain('No CI evidence is available');
    const unknown = assess([], scope, false);
    expect(unknown.card).toContain('availability is unknown');
    expect(unknown.summary).toContain('availability is unknown');
  });
});
