import { describe, expect, it } from 'vitest';
import { evaluateJourneyWiseCi } from '../src/journey-wise-ci.js';

const scope = { installationId: 1, repositoryId: 2, headSha: 'a'.repeat(40) };
const finding = { id: 'finding-1', evidenceLevel: 'model_inferred' as const };
const evidence = {
  ...scope,
  findingId: finding.id,
  evidenceRef: 'evidence-1',
  kind: 'playwright-journey' as const,
  tier: 1 as const,
  outcome: 'test_reproduced' as const,
};
const input = { scope, finding, complete: true, evidence: [evidence] };

describe('JourneyWise CI evidence evaluation', () => {
  it('raises only a matching finding with reproduced or runtime evidence', () => {
    expect(evaluateJourneyWiseCi(input).evidenceLevel).toBe('test_reproduced');
    expect(
      evaluateJourneyWiseCi({ ...input, evidence: [{ ...evidence, tier: 2 }] }).evidenceLevel,
    ).toBe('test_reproduced');
    expect(
      evaluateJourneyWiseCi({
        ...input,
        evidence: [{ ...evidence, outcome: 'observed' }],
      }).evidenceLevel,
    ).toBe('model_inferred');
    expect(
      evaluateJourneyWiseCi({
        ...input,
        evidence: [{ ...evidence, kind: 'trace', outcome: 'runtime_verified' }],
      }).evidenceLevel,
    ).toBe('runtime_verified');
    expect(
      evaluateJourneyWiseCi({ ...input, evidence: [{ ...evidence, findingId: 'other' }] })
        .evidenceLevel,
    ).toBe('model_inferred');
    expect(
      evaluateJourneyWiseCi({
        ...input,
        evidence: [{ ...evidence, kind: 'screenshot', outcome: 'observed' }],
      }).evidenceLevel,
    ).toBe('model_inferred');
  });

  it('rejects a static tool baseline even when a complete snapshot has no evidence', () => {
    expect(() =>
      evaluateJourneyWiseCi({
        ...input,
        finding: { ...finding, evidenceLevel: 'static_tool' },
        evidence: [],
      }),
    ).toThrow();
  });

  it('rejects any evidence from a different installation, repository or head', () => {
    for (const change of [
      { installationId: 9 },
      { repositoryId: 9 },
      { headSha: 'b'.repeat(40) },
    ]) {
      expect(() =>
        evaluateJourneyWiseCi({ ...input, evidence: [{ ...evidence, ...change }] }),
      ).toThrow();
    }
  });

  it('reports absence only from a complete snapshot and does not conflate unmatched evidence with absence', () => {
    expect(evaluateJourneyWiseCi({ ...input, evidence: [] }).notice).toBe(
      'No CI evidence was available.',
    );
    expect(evaluateJourneyWiseCi({ ...input, complete: false, evidence: [] }).notice).toBe(
      'CI evidence availability is unknown.',
    );
    expect(
      evaluateJourneyWiseCi({ ...input, evidence: [{ ...evidence, findingId: 'other' }] }).notice,
    ).toBe('CI evidence was available, but none matched this finding.');
    expect(
      evaluateJourneyWiseCi({
        ...input,
        complete: false,
        evidence: [{ ...evidence, findingId: 'other' }],
      }).notice,
    ).toBe('The CI evidence snapshot is incomplete; no match was found in the available records.');
  });

  it('rejects malformed records and preserves the caller input', () => {
    const before = structuredClone(input);
    expect(() =>
      evaluateJourneyWiseCi({ ...input, evidence: [{ ...evidence, tier: 0 }] }),
    ).toThrow();
    expect(input).toEqual(before);
    expect(() =>
      evaluateJourneyWiseCi({ ...input, evidence: [{ ...evidence, findingId: ' finding-1 ' }] }),
    ).toThrow();
    expect(() =>
      evaluateJourneyWiseCi({ ...input, scope: { ...scope, headSha: 'bad' } }),
    ).toThrow();
  });
});
