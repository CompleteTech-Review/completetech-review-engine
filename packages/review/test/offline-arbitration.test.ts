import { describe, expect, it } from 'vitest';
import { arbitrateOfflineFinding } from '../src/offline-arbitration.js';

const finding = {
  id: 'invoice-rounding',
  headSha: 'a'.repeat(40),
  agentId: 'invoice-reviewer',
  severity: 'blocker',
  evidenceLevel: 'test_reproduced',
  status: 'open',
} as const;

const verifier = {
  findingId: finding.id,
  headSha: finding.headSha,
  agentId: 'rounding-verifier',
  vendor: 'synthetic-verifier-vendor',
  tier: 'verifier',
  verdict: 'confirmed',
  evidenceLevel: 'test_reproduced',
  evidenceRef: 'fixture:invoice-rounding-half-cent',
} as const;

function dissent(agentId: string) {
  return { findingId: finding.id, agentId, vote: 'disagree' as const };
}

const dissentingReviewerId = 'invoice-second-reviewer';
const input = {
  finding,
  producerVendor: 'synthetic-primary-vendor',
  votes: [dissent(dissentingReviewerId)],
  verifier,
};

describe('offline finding arbitration', () => {
  it('retains a reproduced blocker with independent evidence despite majority dissent', () => {
    const votes = [
      dissent('reviewer-z'),
      dissent('reviewer-b'),
      dissent('reviewer-a'),
      dissent('reviewer-b'),
      { findingId: finding.id, agentId: 'reviewer-c', vote: 'agree' },
    ];
    const decision = arbitrateOfflineFinding({ ...input, votes });

    expect(decision).toEqual({
      outcome: 'veto',
      reason: 'reproduced_blocker',
      consensusOutcome: 'accepted',
      findingId: finding.id,
      headSha: finding.headSha,
      severity: 'blocker',
      evidenceLevel: 'test_reproduced',
      dissentingAgentIds: ['reviewer-a', 'reviewer-b', 'reviewer-z'],
      verifier,
    });
    expect(arbitrateOfflineFinding({ ...input, votes: [...votes].reverse() })).toEqual(decision);
  });

  it('considers a regressed blocker with stronger reproduced evidence', () => {
    expect(
      arbitrateOfflineFinding({
        ...input,
        finding: { ...finding, status: 'regressed', evidenceLevel: 'runtime_verified' },
        verifier: { ...verifier, evidenceLevel: 'runtime_verified' },
      }),
    ).toMatchObject({ outcome: 'veto', consensusOutcome: 'accepted' });
  });

  it.each(['resolved', 'dismissed', 'superseded'])('does not arbitrate a %s finding', (status) => {
    const decision = arbitrateOfflineFinding({ ...input, finding: { ...finding, status } });
    expect(decision).toMatchObject({ outcome: 'not_disputed', reason: 'inactive_finding' });
    expect(decision).not.toHaveProperty('consensusOutcome');
    expect(decision).not.toHaveProperty('verifier');
  });

  it('leaves a finding with agreement and abstention outside arbitration', () => {
    const votes = [
      { findingId: finding.id, agentId: 'reviewer-a', vote: 'agree' },
      { findingId: finding.id, agentId: 'reviewer-b', vote: 'abstain' },
    ];
    const decision = arbitrateOfflineFinding({ ...input, votes });
    expect(decision).toMatchObject({
      outcome: 'not_disputed',
      reason: 'no_dissent',
      dissentingAgentIds: [],
    });
    expect(decision).not.toHaveProperty('consensusOutcome');
  });

  it.each([
    { severity: 'medium', evidenceLevel: 'test_reproduced' },
    { severity: 'blocker', evidenceLevel: 'static_tool' },
    { severity: 'blocker', evidenceLevel: 'model_inferred' },
  ])('refers $severity with $evidenceLevel evidence to human review', (findingPatch) => {
    const decision = arbitrateOfflineFinding({
      ...input,
      finding: { ...finding, ...findingPatch },
    });
    expect(decision).toMatchObject({
      outcome: 'human_review',
      reason: 'finding_below_veto_threshold',
      consensusOutcome: 'inconclusive',
    });
    expect(decision).not.toHaveProperty('verifier');
  });

  it.each([
    { scenario: 'missing verifier', verifier: undefined, reason: 'verifier_evidence_missing' },
    {
      scenario: 'different finding',
      verifier: { ...verifier, findingId: 'subtotal-display' },
      reason: 'verifier_scope_mismatch',
    },
    {
      scenario: 'stale head',
      verifier: { ...verifier, headSha: 'b'.repeat(40) },
      reason: 'verifier_scope_mismatch',
    },
    {
      scenario: 'same canonical vendor',
      verifier: { ...verifier, vendor: '  Synthetic-Primary-Vendor  ' },
      reason: 'verifier_ineligible',
    },
    {
      scenario: 'producer acting as verifier',
      verifier: { ...verifier, agentId: finding.agentId },
      reason: 'verifier_ineligible',
    },
    {
      scenario: 'different evaluation tier',
      verifier: { ...verifier, tier: 'deep' },
      reason: 'verifier_ineligible',
    },
    {
      scenario: 'verifier among dissenting reviewers',
      verifier: { ...verifier, agentId: dissentingReviewerId },
      reason: 'verifier_ineligible',
    },
    {
      scenario: 'refutation',
      verifier: { ...verifier, verdict: 'refuted' },
      reason: 'verifier_evidence_insufficient',
    },
    {
      scenario: 'inconclusive verifier',
      verifier: { ...verifier, verdict: 'inconclusive' },
      reason: 'verifier_evidence_insufficient',
    },
    {
      scenario: 'insufficient corroboration',
      verifier: { ...verifier, evidenceLevel: 'static_tool' },
      reason: 'verifier_evidence_insufficient',
    },
  ])('refers a disputed blocker to human review for $scenario', (scenario) => {
    const decision = arbitrateOfflineFinding({ ...input, verifier: scenario.verifier });
    expect(decision).toMatchObject({
      outcome: 'human_review',
      reason: scenario.reason,
      consensusOutcome: 'inconclusive',
    });
    expect(decision).not.toHaveProperty('verifier');
  });

  it('rejects votes for a different finding', () => {
    const votes = [{ ...dissent('reviewer-a'), findingId: 'subtotal-display' }];
    expect(() => arbitrateOfflineFinding({ ...input, votes })).toThrow();
  });

  it.each([
    {
      scenario: 'whitespace-only verifier ID',
      invalidInput: { ...input, verifier: { ...verifier, agentId: '   ' } },
    },
    {
      scenario: 'verifier ID padded to differ from the producer',
      invalidInput: { ...input, verifier: { ...verifier, agentId: ` ${finding.agentId} ` } },
    },
    {
      scenario: 'whitespace-only producer ID',
      invalidInput: { ...input, finding: { ...finding, agentId: '   ' } },
    },
    {
      scenario: 'producer ID padded to differ from the verifier',
      invalidInput: { ...input, finding: { ...finding, agentId: `\t${verifier.agentId}` } },
    },
    {
      scenario: 'whitespace-only voting agent ID',
      invalidInput: { ...input, votes: [dissent('   ')] },
    },
    {
      scenario: 'dissenting agent ID padded to differ from the verifier',
      invalidInput: { ...input, votes: [dissent(`${verifier.agentId}\n`)] },
    },
  ])('rejects arbitration input with a $scenario', ({ invalidInput }) => {
    expect(() => arbitrateOfflineFinding(invalidInput)).toThrow();
  });

  it.each([
    { ...input, finding: { ...finding, headSha: 'unbound' } },
    { ...input, verifier: { ...verifier, evidenceRef: '' } },
    { ...input, votes: [{ ...dissent('reviewer-a'), vote: 'uncertain' }] },
  ])('rejects invalid arbitration evidence or votes', (invalidInput) => {
    expect(() => arbitrateOfflineFinding(invalidInput)).toThrow();
  });
});
