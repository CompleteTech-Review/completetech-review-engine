import type {
  AgentDecision,
  Finding,
  FindingLifecycle,
  MandatoryToolInput,
  ModelVote,
  PolicyLayer,
  ResolvedPolicy,
  ReviewEventPolicy,
  ReviewFailureMode,
  SpecialistResultInput,
  WorkflowStateDecision,
} from '@ctr/core';

export interface ReviewFile {
  readonly path: string;
  readonly content: string;
}

export interface ReviewFeedbackSignal {
  readonly findingId: string;
  readonly signal: 'resolve' | 'dismiss' | 'reopen';
  readonly actorType: 'agent' | 'user' | 'system' | 'github_app';
  readonly actorId: string;
  readonly reason?: string;
  readonly occurredAt?: string;
}

export interface ReviewConsensusSignal {
  readonly findingId: string;
  readonly outcome: 'accepted' | 'rejected' | 'inconclusive';
  readonly actorType: 'agent' | 'user' | 'system' | 'github_app';
  readonly actorId: string;
  readonly reason?: string;
  readonly occurredAt?: string;
}

export interface ReviewInput {
  readonly tenantId: string;
  readonly repository: string;
  readonly pullRequestNumber: number;
  readonly headSha: string;
  readonly files: readonly ReviewFile[];
  readonly customInstructions?: string;
  readonly policyLayers?: readonly PolicyLayer[];
  readonly mandatoryTools?: readonly MandatoryToolInput[];
  readonly votes?: readonly ModelVote[];
  readonly specialists?: readonly SpecialistResultInput[];
  readonly humanReviewRequested?: boolean;
  readonly failureMode?: ReviewFailureMode;
  readonly reviewEventPolicy?: ReviewEventPolicy;
  readonly consensusSignals?: readonly ReviewConsensusSignal[];
  readonly feedbackSignals?: readonly ReviewFeedbackSignal[];
}

export interface FindingEvaluation {
  readonly findingId: string;
  readonly blocking: boolean;
  readonly reason: string;
}

export interface MockReviewResult {
  readonly fingerprintIdentity?: {
    readonly algorithm: string;
    readonly anchorCodec: string;
  } | null;
  readonly instructionAssessment?: {
    readonly sourceKind: 'mock_input';
    readonly file: 'custom-instructions';
    readonly headSha: string;
    readonly producer: 'custom-instruction-assessment';
    readonly version: 'ctr-custom-instruction/v1';
    readonly findingIds: readonly string[];
  };
  readonly runId: string;
  readonly tenantId: string;
  readonly repository: string;
  readonly pullRequestNumber: number;
  readonly headSha: string;
  readonly execution: {
    readonly status: 'completed';
    readonly agent: {
      readonly key: string;
      readonly version: string;
    };
    readonly usage: {
      readonly inputTokens: number;
      readonly outputTokens: number;
    };
  };
  readonly findings: readonly Finding[];
  readonly policy: ResolvedPolicy;
  readonly decision: {
    readonly outcome: AgentDecision['outcome'];
    readonly blocking: boolean;
    readonly reasons: readonly string[];
    readonly evaluations: readonly FindingEvaluation[];
    readonly mandatoryTools: AgentDecision['mandatoryTools'];
    readonly voteSummary: AgentDecision['voteSummary'];
    readonly voteSummaries: AgentDecision['voteSummaries'];
  };
  readonly lifecycles: readonly FindingLifecycle[];
  readonly workflowState: WorkflowStateDecision;
  readonly failureMode: ReviewFailureMode;
  readonly reviewEventPolicy: ReviewEventPolicy;
}

/** Detached, caller-asserted offline history; it is not authenticated repository state. */
export interface ReconciliationPrior {
  readonly tenantId: string;
  readonly repository: string;
  readonly pullRequestNumber: number;
  readonly headSha: string;
  readonly path: string;
  readonly content: string;
  readonly fingerprint: string;
  readonly state: 'open' | 'resolved';
  readonly agentKey: 'mock-reviewer';
  readonly rule: 'security/no-eval';
  readonly algorithm: 'ctr-finding/v2';
  readonly anchorCodec: 'typescript-5.9.3/ast-v1';
}
export interface ReconciliationAnnotation {
  readonly basis: 'supplied-snapshots-and-caller-asserted-history';
  readonly priorHeadSha: string;
  readonly currentHeadSha: string;
  readonly fingerprint: string;
  readonly path: string;
  readonly classification: 'unchanged' | 'resolved_in_observed_scope' | 'regressed' | 'unknown';
  readonly reason:
    | 'matched'
    | 'absent'
    | 'target_unverified'
    | 'current_unavailable'
    | 'observation_failed'
    | 'resource_limit';
  readonly currentLine?: number;
}
export type ReconciledMockReviewResult = MockReviewResult & {
  readonly reconciliation: ReconciliationAnnotation;
};
