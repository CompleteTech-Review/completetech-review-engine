import { describe, expect, it } from 'vitest';
import { assessDataStewardRetentionHarness } from '../src/datasteward-retention-harness.js';

const scope = { installationId: 1, repositoryId: 2, headSha: 'a'.repeat(40) };
const finding = {
  id: 'finding-a',
  headSha: scope.headSha,
  evidenceLevel: 'model_inferred' as const,
};
const assertion = {
  assetId: 'store-a',
  ruleRevision: 'rule-7',
  windowStart: '2026-01-01T00:00:00.000Z',
  windowEnd: '2026-01-31T23:59:59.999Z',
  assertionId: 'delete-assertion-a',
  findingId: finding.id,
};
const observation = {
  attemptId: 'attempt-a',
  ...assertion,
  applicable: true,
  observedAt: '2026-01-15T12:00:00.000Z',
  outcome: 'failed' as const,
  verification: 'complete' as const,
};
const assess = (observations: unknown[], overrides: Record<string, unknown> = {}) =>
  assessDataStewardRetentionHarness(
    { scope, finding, complete: true, assertions: [assertion], observations, ...overrides },
    scope,
  );

describe('DataSteward retention harness projection', () => {
  it('promotes only a bound, applicable, in-window, verified deletion failure', () => {
    expect(assess([observation])).toMatchObject({
      evidenceLevel: 'test_reproduced',
      evidenceRefs: ['retention-harness'],
    });
  });

  it('binds stores independently when they share a rule revision', () => {
    const second = {
      ...assertion,
      assetId: 'store-b',
      assertionId: 'delete-assertion-b',
      findingId: 'finding-b',
    };
    const result = assess([observation, { ...observation, attemptId: 'attempt-b', ...second }], {
      assertions: [assertion, second],
    });
    expect(result.evidenceLevel).toBe('test_reproduced');
    expect(result.evidenceRefs).toEqual(['retention-harness']);
  });

  it('keeps passing and failing assertions independently associated with findings', () => {
    const other = { ...assertion, assertionId: 'assertion-b', findingId: 'finding-b' };
    const result = assess(
      [observation, { ...observation, attemptId: 'attempt-b', ...other, outcome: 'passed' }],
      { assertions: [assertion, other] },
    );
    expect(result.evidenceLevel).toBe('test_reproduced');
    expect(result.evidenceRefs).toEqual(['retention-harness']);
    expect(result.card).toContain('Matching CI evidence');
  });

  it('does not promote out-of-window or caller-classified non-failure states', () => {
    for (const change of [
      { observedAt: '2026-02-01T00:00:00.000Z' },
      { outcome: 'pending-deadline' },
      { outcome: 'excluded' },
      { outcome: 'verification-incomplete' },
      { outcome: 'fixture-unavailable' },
      { applicable: false },
      { verification: 'incomplete' },
    ]) {
      expect(assess([{ ...observation, ...change }])).toMatchObject({
        evidenceLevel: 'model_inferred',
        evidenceRefs: [],
      });
    }
  });

  it('rejects missing or mismatched scope and association fields generically', () => {
    for (const change of [
      { assetId: 'store-other' },
      { ruleRevision: 'other' },
      { windowEnd: '2026-02-01T00:00:00.000Z' },
      { assertionId: 'other' },
      { findingId: 'other' },
    ]) {
      expect(assess([{ ...observation, ...change }])).toMatchObject({
        evidenceLevel: 'model_inferred',
        evidenceRefs: [],
      });
    }
    expect(() => assess([{ ...observation, assetId: '' }])).toThrow(
      'Invalid DataSteward retention harness summary',
    );
    expect(() => assess([{ ...observation, installationId: undefined }])).toThrow(
      'Invalid DataSteward retention harness summary',
    );
    expect(() =>
      assessDataStewardRetentionHarness(
        { scope, finding, complete: true, assertions: [assertion], observations: [observation] },
        { ...scope, repositoryId: 9 },
      ),
    ).toThrow('DataSteward CI evidence scope mismatch');
    expect(() =>
      assessDataStewardRetentionHarness(
        {
          scope,
          finding: { ...finding, headSha: 'b'.repeat(40) },
          complete: true,
          assertions: [assertion],
          observations: [observation],
        },
        scope,
      ),
    ).toThrow('DataSteward CI evidence scope mismatch');
  });

  it('rejects duplicate attempt identities without exposing private record values', () => {
    const privateValue = 'synthetic-private-customer-record-791';
    let message = '';
    try {
      assess([
        { ...observation, attemptId: privateValue },
        { ...observation, attemptId: privateValue, outcome: 'passed' },
      ]);
    } catch (error) {
      message = String(error);
    }
    expect(message).toContain('Invalid DataSteward retention harness summary');
    expect(message).not.toContain(privateValue);
  });

  it('uses the shared empty evidence messaging in card and summary', () => {
    const result = assess([], { complete: true });
    expect(result.evidenceLevel).toBe('model_inferred');
    expect(result.card).toContain('No CI evidence is available');
    expect(result.summary).toContain('No CI evidence is available');
  });
});
