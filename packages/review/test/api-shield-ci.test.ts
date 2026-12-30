import { describe, expect, it } from 'vitest';
import { evaluateApiShieldCi } from '../src/api-shield-ci.js';

const scope = { installationId: 1, repositoryId: 2, headSha: 'a'.repeat(40) };
const finding = { id: 'finding-1', evidenceLevel: 'static_tool' as const };
const evidence = {
  ...scope,
  id: 'evidence-1',
  tool: 'schemathesis' as const,
  tier: 1 as const,
  source: 'test' as const,
  outcome: 'failed' as const,
  matchedFindingId: 'finding-1',
};

describe('APIShield CI evidence evaluation', () => {
  it('promotes only explicit matches with failed test or runtime evidence', () => {
    for (const tool of ['schemathesis', 'pact', 'newman'] as const) {
      expect(
        evaluateApiShieldCi({
          scope,
          complete: true,
          findings: [finding],
          evidence: [{ ...evidence, tool }],
        }).findings[0]?.evidenceLevel,
      ).toBe('test_reproduced');
    }
    expect(
      evaluateApiShieldCi({
        scope,
        complete: true,
        findings: [finding],
        evidence: [{ ...evidence, source: 'runtime', tier: 2 }],
      }).findings[0]?.evidenceLevel,
    ).toBe('runtime_verified');
    for (const item of [
      { ...evidence, matchedFindingId: 'other' },
      { ...evidence, outcome: 'passed' as const },
      { ...evidence, outcome: 'skipped' as const },
    ]) {
      expect(
        evaluateApiShieldCi({ scope, complete: true, findings: [finding], evidence: [item] })
          .findings[0]?.evidenceLevel,
      ).toBe('static_tool');
    }
  });
  it('reports absence in the card and summary, but does not claim absence for incomplete snapshots', () => {
    const result = evaluateApiShieldCi({
      scope,
      complete: true,
      findings: [finding],
      evidence: [],
    });
    expect(result.summary).toContain('No CI evidence');
    expect(result.findings[0]?.card).toContain('No CI evidence');
    expect(() =>
      evaluateApiShieldCi({ scope, complete: false, findings: [finding], evidence: [] } as never),
    ).toThrow();
  });
  it('reports matches independently of the outcome while promoting only failures', () => {
    for (const outcome of ['passed', 'skipped'] as const) {
      const result = evaluateApiShieldCi({
        scope,
        complete: true,
        findings: [finding],
        evidence: [{ ...evidence, outcome }],
      });
      expect(result.summary).toContain('CI evidence matches at least one supplied finding.');
      expect(result.findings[0]).toEqual({
        id: finding.id,
        evidenceLevel: 'static_tool',
        card: 'Matching CI evidence is available for this finding.',
      });
    }
    const unrelated = evaluateApiShieldCi({
      scope,
      complete: true,
      findings: [finding],
      evidence: [{ ...evidence, matchedFindingId: 'other' }],
    });
    expect(unrelated.summary).toContain(
      'CI evidence is available for this head but matches none of the supplied findings.',
    );
    expect(unrelated.findings[0]?.card).toBe('No matching CI evidence for this finding.');
    expect(unrelated.findings[0]?.evidenceLevel).toBe('static_tool');
  });
  it('rejects cross-scope records, invalid identifiers, tiers, and duplicate IDs', () => {
    for (const bad of [
      { ...evidence, headSha: 'b'.repeat(40) },
      { ...evidence, repositoryId: 3 },
      { ...evidence, installationId: 3 },
      { ...evidence, tier: 0 },
      { ...evidence, tool: 'other' },
      { ...evidence, source: 'model' },
    ])
      expect(() =>
        evaluateApiShieldCi({
          scope,
          complete: true,
          findings: [finding],
          evidence: [bad],
        } as never),
      ).toThrow();
    expect(() =>
      evaluateApiShieldCi({
        scope,
        complete: true,
        findings: [finding],
        evidence: [evidence, evidence],
      }),
    ).toThrow();
    expect(() =>
      evaluateApiShieldCi({
        scope: { ...scope, headSha: 'a' },
        complete: true,
        findings: [finding],
        evidence: [],
      }),
    ).toThrow();
  });
  it('keeps existing stronger levels and distinguishes unmatched evidence from no CI evidence', () => {
    const result = evaluateApiShieldCi({
      scope,
      complete: true,
      findings: [{ ...finding, evidenceLevel: 'runtime_verified' }],
      evidence: [{ ...evidence, matchedFindingId: 'other' }],
    });
    expect(result.findings[0]?.evidenceLevel).toBe('runtime_verified');
    expect(result.findings[0]?.card).toContain('No matching CI evidence');
    expect(result.summary).not.toContain('No CI evidence');
    expect(result.summary).toContain(
      'This evaluation raises a finding’s level only when matching CI evidence shows a failure.',
    );
  });

  it.each([' ', '   ', '\t', '\n', '\r\n', '\u00a0', '\u2003'])(
    'rejects whitespace-only IDs (%j) for finding, evidence, and non-null match links',
    (blank) => {
      expect(() =>
        evaluateApiShieldCi({
          scope,
          complete: true,
          findings: [{ id: blank, evidenceLevel: 'static_tool' }],
          evidence: [],
        }),
      ).toThrow();
      expect(() =>
        evaluateApiShieldCi({
          scope,
          complete: true,
          findings: [finding],
          evidence: [{ ...evidence, id: blank }],
        }),
      ).toThrow();
      expect(() =>
        evaluateApiShieldCi({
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
      evaluateApiShieldCi({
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
        evaluateApiShieldCi({
          scope,
          complete: true,
          findings: [{ id: invalid, evidenceLevel: 'static_tool' }],
          evidence: [],
        }),
      ).toThrow();
      expect(() =>
        evaluateApiShieldCi({
          scope,
          complete: true,
          findings: [finding],
          evidence: [{ ...evidence, id: invalid }],
        }),
      ).toThrow();
      expect(() =>
        evaluateApiShieldCi({
          scope,
          complete: true,
          findings: [finding],
          evidence: [{ ...evidence, matchedFindingId: invalid }],
        }),
      ).toThrow();
    }
  });

  it('preserves opaque padded IDs without trimming or normalizing', () => {
    const padded = '  finding-1  ';
    const matched = evaluateApiShieldCi({
      scope,
      complete: true,
      findings: [{ id: padded, evidenceLevel: 'static_tool' }],
      evidence: [{ ...evidence, id: '  evidence-1  ', matchedFindingId: padded }],
    });
    expect(matched.findings[0]).toEqual({
      id: padded,
      evidenceLevel: 'test_reproduced',
      card: 'Matching CI evidence is available for this finding.',
    });
  });

  it.each([
    [' finding-1 ', 'finding-1'],
    ['finding-1 ', 'finding-1'],
    [' finding-1', ' finding-1 '],
  ])('does not match differently padded opaque IDs (%j vs %j)', (findingId, matchedFindingId) => {
    const result = evaluateApiShieldCi({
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
      evaluateApiShieldCi({
        scope,
        complete: true,
        findings: [finding],
        evidence: [
          { ...evidence, id: 'unlinked', matchedFindingId: null },
          { ...evidence, id: 'invalid-link', matchedFindingId: '   ' },
        ],
      }),
    ).toThrow();
    const unlinkedOnly = evaluateApiShieldCi({
      scope,
      complete: true,
      findings: [finding],
      evidence: [{ ...evidence, id: 'unlinked', matchedFindingId: null }],
    });
    expect(unlinkedOnly.findings[0]?.evidenceLevel).toBe('static_tool');
    expect(unlinkedOnly.findings[0]?.card).toBe('No matching CI evidence for this finding.');
    expect(unlinkedOnly.summary).toContain('matches none of the supplied findings');
  });

  it('promotes only the intended finding for a failed contract test', () => {
    const other = { id: 'finding-2', evidenceLevel: 'static_tool' as const };
    const result = evaluateApiShieldCi({
      scope,
      complete: true,
      findings: [finding, other],
      evidence: [
        { ...evidence, id: 'pact-fail', tool: 'pact', source: 'test', outcome: 'failed' },
        { ...evidence, id: 'unlinked', matchedFindingId: null },
      ],
    });
    expect(result.findings).toEqual([
      {
        id: 'finding-1',
        evidenceLevel: 'test_reproduced',
        card: 'Matching CI evidence is available for this finding.',
      },
      {
        id: 'finding-2',
        evidenceLevel: 'static_tool',
        card: 'No matching CI evidence for this finding.',
      },
    ]);
  });
});
