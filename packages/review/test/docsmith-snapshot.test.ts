import { describe, expect, it } from 'vitest';
import { evaluateDocSmithSnapshot } from '../src/docsmith-snapshot.js';

const scope = { installationId: 1, repositoryId: 2, headSha: 'a'.repeat(40) };
const reviewScope = { installationId: 1, repositoryId: 2 };
const finding = {
  reviewScope,
  headSha: scope.headSha,
  id: 'opaque / finding:one',
  evidenceLevel: 'static_tool' as const,
};
const observation = {
  ...scope,
  tool: 'example-tests' as const,
  tier: 1 as const,
  source: 'test' as const,
  outcome: 'failed' as const,
  findingId: finding.id,
};
const snapshot = {
  scope,
  complete: true,
  findings: [finding],
  evidence: [observation],
};

describe('DocSmith scoped CI snapshot', () => {
  it('delegates complete matching failed example tests to the existing evaluator', () => {
    const result = evaluateDocSmithSnapshot(snapshot);
    expect(result.cards).toEqual([
      {
        id: finding.id,
        evidenceLevel: 'test_reproduced',
        ciEvidence: 'Matching CI evidence available.',
      },
    ]);
  });

  it('rejects stale finding scope even when its opaque ID matches current evidence', () => {
    expect(() =>
      evaluateDocSmithSnapshot({
        ...snapshot,
        findings: [{ ...finding, headSha: 'b'.repeat(40) }],
      }),
    ).toThrow(/scope mismatch/);
  });

  it('validates evidence scope in an empty snapshot', () => {
    expect(() =>
      evaluateDocSmithSnapshot({
        ...snapshot,
        findings: [],
        evidence: [{ ...observation, repositoryId: 3 }],
      }),
    ).toThrow(/scope mismatch/);
  });

  it('preserves levels and reports unknown availability for incomplete observations', () => {
    const result = evaluateDocSmithSnapshot({ ...snapshot, complete: false });
    expect(result.cards[0]?.evidenceLevel).toBe('static_tool');
    expect(result.cards[0]?.ciEvidence).toBe('CI evidence availability is unknown.');
    expect(result.summary).toBe('CI evidence availability is unknown.');
  });

  it('reports absence only for a complete empty snapshot', () => {
    const result = evaluateDocSmithSnapshot({
      ...snapshot,
      findings: [finding],
      evidence: [],
    });
    expect(result.cards[0]?.ciEvidence).toBe('No CI evidence available.');
    expect(result.summary).toBe('No CI evidence available.');
  });

  it('preserves exact opaque finding IDs during matching', () => {
    const result = evaluateDocSmithSnapshot({
      ...snapshot,
      evidence: [{ ...observation, findingId: ` ${finding.id}` }],
    });
    expect(result.cards[0]?.id).toBe(finding.id);
    expect(result.cards[0]?.evidenceLevel).toBe('static_tool');
    expect(result.cards[0]?.ciEvidence).toBe('No matching CI evidence for this finding.');
  });
});
