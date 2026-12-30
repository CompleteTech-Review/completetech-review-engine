import { describe, expect, it } from 'vitest';
import { assessJourneyWiseCi, evaluateJourneyWiseCi } from '../src/journey-wise-ci.js';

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

describe('head-bound JourneyWise CI assessment', () => {
  const previousHead = 'a'.repeat(40);
  const nextHead = 'b'.repeat(40);
  const headBoundInput = {
    scope: { ...scope, headSha: nextHead },
    finding: { ...finding, headSha: nextHead },
    complete: true,
    evidence: [{ ...evidence, headSha: nextHead }],
  };

  it('requires an independently supplied finding head and rejects retained findings across successive heads', () => {
    expect(() => assessJourneyWiseCi({ ...headBoundInput, finding })).toThrow();
    expect(() =>
      assessJourneyWiseCi({
        ...headBoundInput,
        finding: { ...finding, headSha: 'bad' },
      }),
    ).toThrow();

    // Same finding ID on successive heads: a retained finding from the previous head is rejected.
    expect(() =>
      assessJourneyWiseCi({
        ...headBoundInput,
        finding: { ...finding, headSha: previousHead },
      }),
    ).toThrow('JourneyWise CI finding head mismatch.');

    // A finding from the new head cannot reuse evidence from the previous head.
    expect(() =>
      assessJourneyWiseCi({
        ...headBoundInput,
        evidence: [{ ...evidence, headSha: previousHead }],
      }),
    ).toThrow('JourneyWise CI evidence scope mismatch.');

    // A finding and matching evidence both bound to the new head succeed.
    expect(assessJourneyWiseCi(headBoundInput)).toEqual({
      evidenceLevel: 'test_reproduced',
      evidenceRefs: ['evidence-1'],
      notice: 'Matching CI evidence was available.',
      card: 'Matching CI evidence was available.',
      summary: 'Matching CI evidence was available.',
    });
  });

  it('keeps an observed screenshot alone at model_inferred with consistent card and summary notices', () => {
    expect(
      assessJourneyWiseCi({
        ...headBoundInput,
        evidence: [
          {
            ...evidence,
            headSha: nextHead,
            kind: 'screenshot',
            outcome: 'observed',
            evidenceRef: 'screenshot-1',
          },
        ],
      }),
    ).toEqual({
      evidenceLevel: 'model_inferred',
      evidenceRefs: ['screenshot-1'],
      notice: 'Matching CI evidence was available.',
      card: 'Matching CI evidence was available.',
      summary: 'Matching CI evidence was available.',
    });
  });

  it('raises to runtime_verified for a verified matching trace', () => {
    expect(
      assessJourneyWiseCi({
        ...headBoundInput,
        evidence: [
          {
            ...evidence,
            headSha: nextHead,
            kind: 'trace',
            outcome: 'runtime_verified',
            evidenceRef: 'trace-1',
          },
        ],
      }),
    ).toEqual({
      evidenceLevel: 'runtime_verified',
      evidenceRefs: ['trace-1'],
      notice: 'Matching CI evidence was available.',
      card: 'Matching CI evidence was available.',
      summary: 'Matching CI evidence was available.',
    });
  });

  it('distinguishes empty complete from incomplete snapshots in card and summary notices', () => {
    expect(assessJourneyWiseCi({ ...headBoundInput, complete: true, evidence: [] })).toEqual({
      evidenceLevel: 'model_inferred',
      evidenceRefs: [],
      notice: 'No CI evidence was available.',
      card: 'No CI evidence was available.',
      summary: 'No CI evidence was available.',
    });
    expect(assessJourneyWiseCi({ ...headBoundInput, complete: false, evidence: [] })).toEqual({
      evidenceLevel: 'model_inferred',
      evidenceRefs: [],
      notice: 'CI evidence availability is unknown.',
      card: 'CI evidence availability is unknown.',
      summary: 'CI evidence availability is unknown.',
    });
  });

  it('preserves caller input when rejecting invalid or mismatched head-bound input', () => {
    const retained = {
      ...headBoundInput,
      finding: { ...finding, headSha: previousHead },
    };
    const before = structuredClone(retained);
    expect(() => assessJourneyWiseCi(retained)).toThrow();
    expect(retained).toEqual(before);
    expect(() =>
      assessJourneyWiseCi({
        ...headBoundInput,
        finding: { ...finding, headSha: nextHead, evidenceLevel: 'static_tool' },
      }),
    ).toThrow();
  });
});
