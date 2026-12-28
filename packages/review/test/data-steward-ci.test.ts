import { describe, expect, it } from 'vitest';
import { assessDataStewardCi } from '../src/data-steward-ci.js';

const scope = { installationId: 1, repositoryId: 2, headSha: 'a'.repeat(40) };
const finding = { id: 'f', headSha: scope.headSha, evidenceLevel: 'model_inferred' as const };
const item = {
  ...scope,
  findingId: 'f',
  tool: 'pandera' as const,
  tier: 1 as const,
  source: 'test' as const,
  outcome: 'reproduced' as const,
  evidenceRef: 'report-1',
};
const assess = (evidence: unknown[], complete = true) =>
  assessDataStewardCi({ scope, finding, complete, evidence }, scope);

describe('DataSteward CI evidence', () => {
  it('accepts each declared tool and promotes only matching reproduced results', () => {
    for (const tool of ['great-expectations', 'pandera', 'dbt-tests', 'retention-harness']) {
      expect(assess([{ ...item, tool }])).toMatchObject({
        evidenceLevel: 'test_reproduced',
        evidenceRefs: ['report-1'],
      });
    }
    for (const change of [
      { findingId: 'other' },
      { outcome: 'passed' },
      { outcome: 'inconclusive' },
    ]) {
      expect(assess([{ ...item, ...change }]).evidenceLevel).toBe('model_inferred');
    }
    expect(assess([{ ...item, tier: 2, source: 'runtime' }]).evidenceLevel).toBe(
      'runtime_verified',
    );
  });
  it('rejects scope mismatches and invalid or untrusted shapes', () => {
    for (const change of [
      { installationId: 9 },
      { repositoryId: 9 },
      { headSha: 'b'.repeat(40) },
      { tier: 0 },
      { tool: 'other' },
      { source: 'model' },
      { evidenceRef: '' },
      { evidenceLevel: 'runtime_verified' },
    ]) {
      expect(() => assess([{ ...item, ...change }])).toThrow();
    }
    expect(() =>
      assessDataStewardCi(
        { scope, finding, complete: true, evidence: [] },
        { ...scope, repositoryId: 3 },
      ),
    ).toThrow();
    expect(() =>
      assessDataStewardCi(
        { scope, finding: { ...finding, headSha: 'b'.repeat(40) }, complete: true, evidence: [] },
        scope,
      ),
    ).toThrow();
    expect(() =>
      assessDataStewardCi(
        {
          scope,
          finding: { ...finding, evidenceLevel: 'runtime_verified' },
          complete: true,
          evidence: [],
        },
        scope,
      ),
    ).toThrow();
  });
  it('rejects a static tool baseline without CI evidence', () => {
    expect(() =>
      assessDataStewardCi(
        {
          scope,
          finding: { ...finding, evidenceLevel: 'static_tool' },
          complete: true,
          evidence: [],
        },
        scope,
      ),
    ).toThrow();
  });
  it('reports empty, incomplete and nonmatching snapshots in card and summary', () => {
    for (const [evidence, complete, text] of [
      [[], true, 'No CI evidence'],
      [[], false, 'unknown'],
      [[{ ...item, findingId: 'other' }], true, 'none reproduces'],
      [[item], false, 'snapshot is incomplete'],
    ] as const) {
      const result = assess([...evidence], complete);
      expect(result.card).toContain(text);
      expect(result.summary).toContain(text);
    }
  });
});

describe('opaque finding identity validation', () => {
  const evaluate = (id: string, findingId: string) =>
    assessDataStewardCi(
      { scope, finding: { ...finding, id }, evidence: [{ ...item, findingId }], complete: true },
      scope,
    );

  it('rejects matching and one-sided blank identifiers', () => {
    for (const blank of ['', ' ', '\t\n', '\u00a0']) {
      expect(() => evaluate(blank, blank)).toThrow();
      expect(() => evaluate(blank, 'valid')).toThrow();
      expect(() => evaluate('valid', blank)).toThrow();
    }
  });

  it('compares valid padded identities exactly and accepts a current-head match', () => {
    for (const [id, findingId] of [
      ['id', ' id'],
      ['id ', 'id'],
      [' id', 'id '],
    ] as const) {
      expect(evaluate(id, findingId)).toMatchObject({
        evidenceLevel: 'model_inferred',
        evidenceRefs: [],
      });
    }
    expect(evaluate(' id ', ' id ')).toMatchObject({
      evidenceLevel: 'test_reproduced',
      evidenceRefs: ['report-1'],
    });
  });
});
