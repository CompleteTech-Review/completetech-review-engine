import { describe, expect, it } from 'vitest';
import { evaluateCostWiseCi } from '../src/cost-wise-ci.js';

const scope = { installationId: 1, repositoryId: 2, headSha: 'a'.repeat(40) };
const finding = { id: 'f1', evidenceLevel: 'static_tool' as const };
const evidence = {
  ...scope,
  id: 'e1',
  tool: 'opencost' as const,
  tier: 1 as const,
  origin: 'action' as const,
  source: 'test' as const,
  outcome: 'confirmed' as const,
  matchedFindingId: 'f1',
};
const evaluate = (items: (typeof evidence)[]) =>
  evaluateCostWiseCi({ scope, complete: true, findings: [finding], evidence: items });

describe('CostWise CI evidence', () => {
  it('uses explicitly matched confirmations from each tool and origin at the appropriate level', () => {
    for (const tool of ['opencost', 'read-only-cloud-billing', 'resource-profiler'] as const)
      for (const origin of ['action', 'alert', 'check-run'] as const) {
        const result = evaluateCostWiseCi({
          scope,
          complete: true,
          findings: [finding],
          evidence: [{ ...evidence, tool, origin }],
        });
        expect(result.findings[0]?.evidenceLevel).toBe('test_reproduced');
      }
    expect(
      evaluateCostWiseCi({
        scope,
        complete: true,
        findings: [finding],
        evidence: [{ ...evidence, tier: 2, source: 'runtime' }],
      }).findings[0]?.evidenceLevel,
    ).toBe('runtime_verified');
  });
  it('does not promote unrelated, negative or inconclusive results or downgrade prior levels', () => {
    for (const item of [
      { ...evidence, matchedFindingId: null },
      { ...evidence, matchedFindingId: 'other' },
      { ...evidence, outcome: 'not-confirmed' as const },
      { ...evidence, outcome: 'inconclusive' as const },
    ])
      expect(
        evaluateCostWiseCi({ scope, complete: true, findings: [finding], evidence: [item] })
          .findings[0]?.evidenceLevel,
      ).toBe('static_tool');
    expect(
      evaluateCostWiseCi({
        scope,
        complete: true,
        findings: [{ ...finding, evidenceLevel: 'runtime_verified' }],
        evidence: [evidence],
      }).findings[0]?.evidenceLevel,
    ).toBe('runtime_verified');
  });
  it('reports absence only for a complete snapshot and distinguishes unrelated evidence', () => {
    const empty = evaluate([]);
    expect(empty.summary).toContain('No CI evidence');
    expect(empty.findings[0]?.card).toContain('No CI evidence');
    const unrelated = evaluate([{ ...evidence, matchedFindingId: 'other' }]);
    expect(unrelated.summary).toContain('matches none');
    expect(unrelated.findings[0]?.card).toContain('No matching CI evidence');
    expect(() =>
      evaluateCostWiseCi({ scope, complete: false, findings: [finding], evidence: [] } as never),
    ).toThrow();
  });
  it('rejects scope mismatches, malformed evidence and duplicate IDs without mutating inputs', () => {
    for (const bad of [
      { ...evidence, installationId: 3 },
      { ...evidence, repositoryId: 3 },
      { ...evidence, headSha: 'b'.repeat(40) },
      { ...evidence, tier: 0 },
      { ...evidence, tool: 'other' },
      { ...evidence, source: 'static' },
      { ...evidence, origin: 'other' },
    ])
      expect(() =>
        evaluateCostWiseCi({
          scope,
          complete: true,
          findings: [finding],
          evidence: [bad],
        } as never),
      ).toThrow();
    expect(() => evaluate([evidence, evidence])).toThrow();
    expect(() =>
      evaluateCostWiseCi({ scope, complete: true, findings: [finding, finding], evidence: [] }),
    ).toThrow();
    expect(evidence).toEqual({
      ...scope,
      id: 'e1',
      tool: 'opencost',
      tier: 1,
      origin: 'action',
      source: 'test',
      outcome: 'confirmed',
      matchedFindingId: 'f1',
    });
  });

  it.each([' ', '   ', '\t', '\n', '\r\n', '\u00a0', '\u2003'])(
    'rejects whitespace-only IDs (%j) for finding, evidence, and non-null match links',
    (blank) => {
      expect(() =>
        evaluateCostWiseCi({
          scope,
          complete: true,
          findings: [{ id: blank, evidenceLevel: 'static_tool' }],
          evidence: [],
        }),
      ).toThrow();
      expect(() =>
        evaluateCostWiseCi({
          scope,
          complete: true,
          findings: [finding],
          evidence: [{ ...evidence, id: blank }],
        }),
      ).toThrow();
      expect(() =>
        evaluateCostWiseCi({
          scope,
          complete: true,
          findings: [finding],
          evidence: [{ ...evidence, matchedFindingId: blank }],
        }),
      ).toThrow();
    },
  );

  it('preserves length bounds for IDs', () => {
    const maxId = 'x'.repeat(200);
    expect(
      evaluateCostWiseCi({
        scope,
        complete: true,
        findings: [{ id: maxId, evidenceLevel: 'static_tool' }],
        evidence: [{ ...evidence, id: maxId, matchedFindingId: maxId }],
      }).findings[0],
    ).toEqual({
      id: maxId,
      evidenceLevel: 'test_reproduced',
      card: 'Matching CI evidence is available for this finding.',
    });
    for (const invalid of ['', 'x'.repeat(201)]) {
      expect(() =>
        evaluateCostWiseCi({
          scope,
          complete: true,
          findings: [{ id: invalid, evidenceLevel: 'static_tool' }],
          evidence: [],
        }),
      ).toThrow();
      expect(() =>
        evaluateCostWiseCi({
          scope,
          complete: true,
          findings: [finding],
          evidence: [{ ...evidence, id: invalid }],
        }),
      ).toThrow();
      expect(() =>
        evaluateCostWiseCi({
          scope,
          complete: true,
          findings: [finding],
          evidence: [{ ...evidence, matchedFindingId: invalid }],
        }),
      ).toThrow();
    }
  });

  it('preserves opaque padded IDs without trimming or normalizing', () => {
    const padded = '  f1  ';
    const matched = evaluateCostWiseCi({
      scope,
      complete: true,
      findings: [{ id: padded, evidenceLevel: 'static_tool' }],
      evidence: [{ ...evidence, id: '  e1  ', matchedFindingId: padded }],
    });
    expect(matched.findings[0]).toEqual({
      id: padded,
      evidenceLevel: 'test_reproduced',
      card: 'Matching CI evidence is available for this finding.',
    });
  });

  it.each([
    [' f1 ', 'f1'],
    ['f1 ', 'f1'],
    [' f1', ' f1 '],
  ])('does not match differently padded opaque IDs (%j vs %j)', (findingId, matchedFindingId) => {
    const result = evaluateCostWiseCi({
      scope,
      complete: true,
      findings: [{ id: findingId, evidenceLevel: 'static_tool' }],
      evidence: [{ ...evidence, matchedFindingId }],
    });
    expect(result.findings[0]).toEqual({
      id: findingId,
      evidenceLevel: 'static_tool',
      card: 'No matching CI evidence for this finding.',
    });
    expect(result.summary).toContain('matches none of the supplied findings');
  });

  it('rejects a mixed snapshot with one invalid record and an unlinked record', () => {
    expect(() =>
      evaluateCostWiseCi({
        scope,
        complete: true,
        findings: [finding],
        evidence: [
          { ...evidence, id: 'unlinked', matchedFindingId: null },
          { ...evidence, id: 'invalid-link', matchedFindingId: '   ' },
        ],
      }),
    ).toThrow();
    const unlinkedOnly = evaluateCostWiseCi({
      scope,
      complete: true,
      findings: [finding],
      evidence: [{ ...evidence, id: 'unlinked', matchedFindingId: null }],
    });
    expect(unlinkedOnly.findings[0]?.evidenceLevel).toBe('static_tool');
    expect(unlinkedOnly.findings[0]?.card).toBe('No matching CI evidence for this finding.');
    expect(unlinkedOnly.summary).toContain('matches none of the supplied findings');
  });

  it('promotes only the intended finding for a confirmed profiler observation', () => {
    const other = { id: 'f2', evidenceLevel: 'static_tool' as const };
    const result = evaluateCostWiseCi({
      scope,
      complete: true,
      findings: [finding, other],
      evidence: [
        {
          ...evidence,
          id: 'profiler-confirmed',
          tool: 'resource-profiler',
          tier: 2,
          source: 'runtime',
          outcome: 'confirmed',
        },
        { ...evidence, id: 'unlinked', matchedFindingId: null },
      ],
    });
    expect(result.findings).toEqual([
      {
        id: 'f1',
        evidenceLevel: 'runtime_verified',
        card: 'Matching CI evidence is available for this finding.',
      },
      {
        id: 'f2',
        evidenceLevel: 'static_tool',
        card: 'No matching CI evidence for this finding.',
      },
    ]);
  });
});
