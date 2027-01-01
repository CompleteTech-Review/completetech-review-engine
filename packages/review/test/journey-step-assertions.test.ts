import { describe, expect, it } from 'vitest';
import { assessJourneyStepAssertions } from '../src/journey-step-assertions.js';

const scope = { installationId: 4, repositoryId: 9, headSha: 'a'.repeat(40) };
const base = {
  scope,
  finding: { id: 'finding-1', headSha: scope.headSha, evidenceLevel: 'model_inferred' as const },
  complete: true,
  evidence: [],
  reviewedFlow: {
    id: 'checkout',
    steps: [
      {
        id: 'shipping-confirm',
        expected: { kind: 'state' as const, value: 'shipping-address-confirmed' },
      },
      { id: 'payment-confirm', expected: { kind: 'state' as const, value: 'payment-confirmed' } },
    ],
  },
  attempts: [{ id: 'attempt-1', flowId: 'checkout', executed: true, status: 'completed' as const }],
  assertions: [
    {
      flowId: 'checkout',
      stepId: 'payment-confirm',
      expected: { kind: 'state' as const, value: 'payment-confirmed' },
      attemptId: 'attempt-1',
      outcome: 'failed' as const,
      findingLink: { ...scope, findingId: 'finding-1', evidenceRef: 'opaque-result-1' },
    },
  ],
};

describe('normalized JourneyWise Playwright step assertions', () => {
  it('credits only a matching reviewed flow, step identity, expectation, executed attempt and trusted finding link', () => {
    expect(assessJourneyStepAssertions(base)).toMatchObject({
      evidenceLevel: 'test_reproduced',
      evidenceRefs: ['opaque-result-1'],
    });
  });

  it('uses step identity when labels or expected states repeat in different steps', () => {
    const repeated = {
      ...base,
      reviewedFlow: {
        ...base.reviewedFlow,
        steps: [
          { id: 'one', expected: { kind: 'state' as const, value: 'confirmed' } },
          { id: 'two', expected: { kind: 'state' as const, value: 'confirmed' } },
        ],
      },
      assertions: [
        {
          ...base.assertions[0]!,
          stepId: 'missing-step',
          expected: { kind: 'state' as const, value: 'confirmed' },
        },
      ],
    };
    expect(assessJourneyStepAssertions(repeated).evidenceLevel).toBe('model_inferred');
  });

  it('ignores failures in another flow, expectation mismatches and unexecuted or interrupted attempts', () => {
    const cases = [
      { assertions: [{ ...base.assertions[0], flowId: 'other-flow' }] },
      {
        assertions: [
          { ...base.assertions[0], expected: { kind: 'destination' as const, value: '/done' } },
        ],
      },
      { attempts: [{ ...base.attempts[0], executed: false }] },
      { attempts: [{ ...base.attempts[0], status: 'interrupted' as const }] },
    ];
    for (const change of cases) {
      expect(assessJourneyStepAssertions({ ...base, ...change }).evidenceLevel).toBe(
        'model_inferred',
      );
    }
  });

  it('binds retries to their own attempts and outcomes', () => {
    const retry = {
      ...base,
      attempts: [
        { id: 'failed-attempt', flowId: 'checkout', executed: true, status: 'completed' as const },
        { id: 'passed-attempt', flowId: 'checkout', executed: true, status: 'completed' as const },
      ],
      assertions: [
        {
          ...base.assertions[0],
          attemptId: 'failed-attempt',
          findingLink: { ...base.assertions[0]!.findingLink, evidenceRef: 'failed-run' },
        },
        {
          ...base.assertions[0]!,
          attemptId: 'passed-attempt',
          outcome: 'passed' as const,
          findingLink: { ...base.assertions[0]!.findingLink, evidenceRef: 'passed-run' },
        },
      ],
    };
    expect(assessJourneyStepAssertions(retry).evidenceRefs).toEqual(['failed-run']);
  });

  it('rejects stale findings and wrong-repository evidence scopes', () => {
    expect(() =>
      assessJourneyStepAssertions({
        ...base,
        finding: { ...base.finding, headSha: 'b'.repeat(40) },
      }),
    ).toThrow('JourneyWise CI finding head mismatch.');
    expect(() =>
      assessJourneyStepAssertions({
        ...base,
        evidence: [
          {
            ...scope,
            repositoryId: 10,
            findingId: 'finding-1',
            kind: 'playwright-journey',
            tier: 1,
            outcome: 'observed',
            evidenceRef: 'other-repo',
          },
        ],
      }),
    ).toThrow('JourneyWise CI evidence scope mismatch.');
  });

  it('keeps empty evidence notices on both card and summary', () => {
    const result = assessJourneyStepAssertions({ ...base, assertions: [] });
    expect(result).toMatchObject({
      evidenceLevel: 'model_inferred',
      notice: 'No CI evidence was available.',
      card: 'No CI evidence was available.',
      summary: 'No CI evidence was available.',
    });
  });

  it('does not treat a screenshot or mismatched finding link as reproduced steps', () => {
    const screenshot = {
      ...scope,
      findingId: 'finding-1',
      kind: 'screenshot' as const,
      tier: 1 as const,
      outcome: 'observed' as const,
      evidenceRef: 'opaque-screenshot',
    };
    expect(
      assessJourneyStepAssertions({ ...base, evidence: [screenshot], assertions: [] })
        .evidenceLevel,
    ).toBe('model_inferred');
    expect(
      assessJourneyStepAssertions({
        ...base,
        assertions: [
          {
            ...base.assertions[0]!,
            findingLink: { ...base.assertions[0]!.findingLink, repositoryId: 10 },
          },
        ],
      }).evidenceLevel,
    ).toBe('model_inferred');
  });

  it('returns only opaque evidence references and never assertion payloads', () => {
    expect(assessJourneyStepAssertions(base)).toEqual({
      evidenceLevel: 'test_reproduced',
      evidenceRefs: ['opaque-result-1'],
      notice: 'Matching CI evidence was available.',
      card: 'Matching CI evidence was available.',
      summary: 'Matching CI evidence was available.',
    });
  });
});
