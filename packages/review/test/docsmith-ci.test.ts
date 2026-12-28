import { describe, expect, it } from 'vitest';
import { evaluateDocSmithCi } from '../src/docsmith-ci.js';

const scope = { installationId: 1, repositoryId: 2, headSha: 'a'.repeat(40) };
const findings = [
  { id: 'one', evidenceLevel: 'static_tool' as const },
  { id: 'two', evidenceLevel: 'model_inferred' as const },
];
const input = { scope, complete: true as const, findings, evidence: [] };
const evidence = {
  ...scope,
  tool: 'example-tests' as const,
  tier: 1 as const,
  source: 'test' as const,
  outcome: 'failed' as const,
  findingId: 'one',
};

describe('DocSmith CI evidence projection', () => {
  it('rejects blank links and keeps opaque IDs exact', () => {
    const assess = (id: string, findingId: string) =>
      evaluateDocSmithCi({
        ...input,
        findings: [{ ...findings[0]!, id }],
        evidence: [{ ...evidence, findingId }],
      }).cards[0]!;
    for (const blank of ['', ' ', '\t\n', '\u00a0']) {
      expect(() => assess(blank, blank)).toThrow();
      expect(() => assess(blank, 'valid')).toThrow();
      expect(() => assess('valid', blank)).toThrow();
    }
    expect(assess('valid', 'valid').evidenceLevel).toBe('test_reproduced');
    expect(assess(' valid', 'valid').evidenceLevel).toBe('static_tool');
    expect(assess('valid', 'valid ').evidenceLevel).toBe('static_tool');
    expect(assess(' valid ', ' valid ').evidenceLevel).toBe('test_reproduced');
    expect(assess('x'.repeat(200), 'x'.repeat(200)).evidenceLevel).toBe('test_reproduced');
    expect(() => assess('x'.repeat(201), 'valid')).toThrow();
    expect(() => assess('valid', 'x'.repeat(201))).toThrow();
  });
  it('states absence in both card and summary for a complete empty snapshot', () => {
    const result = evaluateDocSmithCi(input);
    expect(result.summary).toContain('No CI evidence');
    expect(result.cards.every((card) => card.ciEvidence.includes('No CI evidence'))).toBe(true);
    expect(result.cards.map((card) => card.evidenceLevel)).toEqual([
      'static_tool',
      'model_inferred',
    ]);
  });

  it('promotes only the explicitly linked finding for a failed test or runtime check', () => {
    expect(
      evaluateDocSmithCi({ ...input, evidence: [evidence] }).cards.map((x) => x.evidenceLevel),
    ).toEqual(['test_reproduced', 'model_inferred']);
    expect(
      evaluateDocSmithCi({ ...input, evidence: [{ ...evidence, source: 'runtime', tier: 2 }] })
        .cards[0]?.evidenceLevel,
    ).toBe('runtime_verified');
  });

  it('does not promote for passing, static, unrelated, or missing links', () => {
    const records = [
      { ...evidence, outcome: 'passed' as const },
      { ...evidence, source: 'static_tool' as const },
      { ...evidence, findingId: 'other' },
      { ...evidence, findingId: null },
    ];
    const result = evaluateDocSmithCi({ ...input, evidence: records });
    expect(result.cards.map((x) => x.evidenceLevel)).toEqual(['static_tool', 'model_inferred']);
    expect(result.summary).not.toContain('No CI evidence');
    expect(result.cards[1]?.ciEvidence).toContain('No matching CI evidence');
  });

  it('does not lower existing evidence and rejects incomplete or mismatched snapshots', () => {
    expect(
      evaluateDocSmithCi({
        ...input,
        findings: [{ id: 'one', evidenceLevel: 'runtime_verified' }],
        evidence: [evidence],
      }).cards[0]?.evidenceLevel,
    ).toBe('runtime_verified');
    expect(() => evaluateDocSmithCi({ ...input, complete: false as true })).toThrow();
    for (const mismatch of [
      { installationId: 3 },
      { repositoryId: 3 },
      { headSha: 'b'.repeat(40) },
      { tier: 0 },
      { tool: 'unknown' },
    ]) {
      expect(() =>
        evaluateDocSmithCi({ ...input, evidence: [{ ...evidence, ...mismatch }] as never }),
      ).toThrow();
    }
    expect(() =>
      evaluateDocSmithCi({ ...input, findings: [findings[0]!, findings[0]!] }),
    ).toThrow();
  });
});
