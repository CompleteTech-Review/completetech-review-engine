import { describe, expect, it } from 'vitest';
import {
  compareRetentionPathRegressions,
  type RetentionPathRegressionProjection,
} from '../src/retention-path-regressions.js';

const result = (
  patch: Partial<RetentionPathRegressionProjection['results'][number]> = {},
): RetentionPathRegressionProjection['results'][number] => ({
  repository: 'acme/data',
  revision: 'base1',
  asset: 'model.customer',
  retentionDeclaration: { status: 'observed', declarationIds: ['policy.keep'] },
  deletionPath: { status: 'observed', pathIds: ['job.erase'] },
  source: { path: 'models/customer.yml', line: 12 },
  evidenceLevel: 'model_inferred',
  ...patch,
});
const snapshot = (revision: string, results: ReturnType<typeof result>[], complete = true) => ({
  repository: 'acme/data',
  revision,
  inventoryComplete: complete,
  results: results.map((row) => ({ ...row, revision })),
});
const compare = (base: ReturnType<typeof snapshot>, head: ReturnType<typeof snapshot>) =>
  compareRetentionPathRegressions({
    baseRepository: 'acme/data',
    baseRevision: 'base1',
    headRepository: 'acme/data',
    headRevision: 'head1',
    base,
    head,
  });

describe('retention path regressions', () => {
  it('reports definitive loss of either or both controls and retains the base source', () => {
    const output = compare(
      snapshot('base1', [result()]),
      snapshot('head1', [
        result({
          retentionDeclaration: { status: 'missing', declarationIds: [] },
          deletionPath: { status: 'missing', pathIds: [] },
          source: { path: 'models/new.yml', line: 3 },
        }),
      ]),
    );
    expect(output.regressions).toEqual([
      expect.objectContaining({
        repository: 'acme/data',
        asset: 'model.customer',
        lost: ['deletionPath', 'retentionDeclaration'],
        baseSource: { path: 'models/customer.yml', line: 12 },
        evidenceLevel: 'model_inferred',
      }),
    ]);
  });

  it('treats replacement IDs as continued coverage and unknown or incomplete coverage as indeterminate', () => {
    const base = snapshot('base1', [result()]);
    expect(
      compare(
        base,
        snapshot('head1', [
          result({
            retentionDeclaration: { status: 'observed', declarationIds: ['policy.new'] },
            deletionPath: { status: 'observed', pathIds: ['job.new'] },
          }),
        ]),
      ).regressions,
    ).toEqual([]);
    expect(
      compare(
        base,
        snapshot('head1', [
          result({
            retentionDeclaration: { status: 'unknown', declarationIds: [] },
            deletionPath: { status: 'missing', pathIds: [] },
          }),
        ]),
      ).regressions[0],
    ).toMatchObject({ lost: ['deletionPath'], indeterminate: ['retentionDeclaration'] });
    expect(compare(base, snapshot('head1', [result()], false)).regressions).toEqual([]);
  });

  it('does not infer deletion when a base asset is absent from the head roster', () => {
    expect(compare(snapshot('base1', [result()]), snapshot('head1', [])).regressions).toEqual([]);
  });

  it('requires exact repository and revision pins and rejects ambiguous identities', () => {
    expect(() => compare(snapshot('wrong', [result()]), snapshot('head1', []))).toThrow(
      'invalid normalized input',
    );
    expect(() =>
      compare(snapshot('base1', [result()]), snapshot('head1', [result(), result()])),
    ).toThrow('invalid normalized input');
    expect(() =>
      compare({ ...snapshot('base1', []), repository: 'acme/other' }, snapshot('head1', [])),
    ).toThrow('invalid normalized input');
  });

  it('is deterministic and ignores observations from unrelated repositories', () => {
    const base = snapshot('base1', [result()]);
    const head = snapshot('head1', [
      result({ deletionPath: { status: 'missing', pathIds: [] } }),
      result({ repository: 'acme/other', asset: 'model.customer' }),
    ]);
    const output = compare(base, head);
    expect(compare(base, head)).toEqual(output);
    expect(output.regressions).toHaveLength(1);
  });
});
