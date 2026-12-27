import { z } from 'zod';
import {
  EVIDENCE_RANK,
  EvidenceLevelSchema,
  FindingSchema,
  FindingStatusSchema,
  ModelVoteSchema,
  compareCodepoints,
  type Finding,
  type ModelVote,
} from '@ctr/core';

export const VendorSchema = z.string().trim().min(1).toLowerCase();
const ArbitrationAgentIdSchema = ModelVoteSchema.shape.agentId.refine(
  (agentId) => agentId === agentId.trim(),
  'Agent ID must not have leading or trailing whitespace.',
);

export const VerifierEvidenceSchema = z.strictObject({
  findingId: ModelVoteSchema.shape.findingId,
  headSha: FindingSchema.shape.headSha,
  agentId: ArbitrationAgentIdSchema,
  vendor: VendorSchema,
  tier: z.string().min(1),
  verdict: z.enum(['confirmed', 'refuted', 'inconclusive']),
  evidenceLevel: EvidenceLevelSchema,
  evidenceRef: z.string().trim().min(1),
});
type VerifierEvidence = z.infer<typeof VerifierEvidenceSchema>;

type ArbitrationFinding = Pick<
  Finding,
  'id' | 'agentId' | 'headSha' | 'severity' | 'evidenceLevel' | 'status'
>;

const OfflineArbitrationInputSchema = z.strictObject({
  finding: FindingSchema.pick({
    id: true,
    headSha: true,
    severity: true,
    evidenceLevel: true,
  }).extend({ agentId: ArbitrationAgentIdSchema, status: FindingStatusSchema }),
  producerVendor: VendorSchema,
  votes: z.array(ModelVoteSchema.extend({ agentId: ArbitrationAgentIdSchema })),
  verifier: VerifierEvidenceSchema.optional(),
});

export interface OfflineArbitrationInput {
  readonly finding: Readonly<ArbitrationFinding>;
  readonly producerVendor: string;
  readonly votes: readonly ModelVote[];
  readonly verifier?: Readonly<VerifierEvidence>;
}

interface ArbitrationDecisionBase {
  readonly findingId: string;
  readonly headSha: string;
  readonly severity: Finding['severity'];
  readonly evidenceLevel: Finding['evidenceLevel'];
  readonly dissentingAgentIds: readonly string[];
}

type HumanReviewReason =
  | 'finding_below_veto_threshold'
  | 'verifier_evidence_missing'
  | 'verifier_scope_mismatch'
  | 'verifier_ineligible'
  | 'verifier_evidence_insufficient';

export type OfflineArbitrationDecision = ArbitrationDecisionBase &
  (
    | {
        readonly outcome: 'not_disputed';
        readonly reason: 'inactive_finding' | 'no_dissent';
      }
    | {
        readonly outcome: 'human_review';
        readonly reason: HumanReviewReason;
        readonly consensusOutcome: 'inconclusive';
      }
    | {
        readonly outcome: 'veto';
        readonly reason: 'reproduced_blocker';
        readonly consensusOutcome: 'accepted';
        readonly verifier: Readonly<VerifierEvidence>;
      }
  );

/** Evaluate a single offline finding using provenance asserted by the caller. */
export function arbitrateOfflineFinding(input: unknown): OfflineArbitrationDecision {
  const { finding, producerVendor, votes, verifier } = OfflineArbitrationInputSchema.parse(input);
  const dissenters = new Set<string>();
  for (const vote of votes) {
    if (vote.findingId !== finding.id) {
      throw new Error('Arbitration votes must reference the supplied finding.');
    }
    if (vote.vote === 'disagree') {
      dissenters.add(vote.agentId);
    }
  }

  const decision = {
    findingId: finding.id,
    headSha: finding.headSha,
    severity: finding.severity,
    evidenceLevel: finding.evidenceLevel,
    dissentingAgentIds: [...dissenters].sort(compareCodepoints),
  };

  if (finding.status !== 'open' && finding.status !== 'regressed') {
    return { ...decision, outcome: 'not_disputed', reason: 'inactive_finding' };
  }
  if (dissenters.size === 0) {
    return { ...decision, outcome: 'not_disputed', reason: 'no_dissent' };
  }

  const humanReview = (reason: HumanReviewReason): OfflineArbitrationDecision => ({
    ...decision,
    outcome: 'human_review',
    reason,
    consensusOutcome: 'inconclusive',
  });

  const reproducedEvidenceRank = EVIDENCE_RANK.test_reproduced;
  if (
    finding.severity !== 'blocker' ||
    EVIDENCE_RANK[finding.evidenceLevel] < reproducedEvidenceRank
  ) {
    return humanReview('finding_below_veto_threshold');
  }
  if (verifier === undefined) {
    return humanReview('verifier_evidence_missing');
  }
  if (verifier.findingId !== finding.id || verifier.headSha !== finding.headSha) {
    return humanReview('verifier_scope_mismatch');
  }
  if (
    verifier.tier !== 'verifier' ||
    verifier.agentId === finding.agentId ||
    verifier.vendor === producerVendor ||
    dissenters.has(verifier.agentId)
  ) {
    return humanReview('verifier_ineligible');
  }
  if (
    verifier.verdict !== 'confirmed' ||
    EVIDENCE_RANK[verifier.evidenceLevel] < reproducedEvidenceRank
  ) {
    return humanReview('verifier_evidence_insufficient');
  }

  return {
    ...decision,
    outcome: 'veto',
    reason: 'reproduced_blocker',
    consensusOutcome: 'accepted',
    verifier,
  };
}
