/**
 * Core domain model for CompleteTech Review.
 *
 * This package is intentionally infrastructure-free: it holds the vocabulary and
 * invariants shared by the API, worker, publisher and dashboard. Anything that
 * needs a database, network or model provider belongs in another package.
 */
export {
  IDEMPOTENCY_KEY_VERSION,
  IdempotencyKeyInputSchema,
  IdempotencyKeySchema,
  PersistedIdempotencyKeySchema,
  deriveIdempotencyKey,
  parseIdempotencyKey,
  type IdempotencyKeyInput,
  type ParsedIdempotencyKey,
} from './idempotency.js';
export {
  DEFAULT_PUBLISHED_TEXT_LIMIT,
  MAX_PUBLISHED_TEXT_LIMIT,
  sanitizePublishedText,
  type SanitizePublishedTextOptions,
} from './sanitize.js';
export {
  EvidenceLevelSchema,
  EvidenceSourceSchema,
  assignEvidenceLevel,
  SeveritySchema,
  FindingSchema,
  FindingStatusSchema,
  type EvidenceLevel,
  type EvidenceSource,
  type Severity,
  type Finding,
  type FindingStatus,
} from './findings.js';
export {
  EvidenceTierSchema,
  EvidenceRecordSchema,
  EVIDENCE_ASSIGNMENT_RULES,
  EVIDENCE_RANK,
  evidenceSourceRule,
  evidenceLevelMayBlockByDefault,
  type EvidenceTier,
  type EvidenceRecord,
  type EvidenceAssignmentRule,
} from './evidence.js';
export {
  MandatoryToolStatusSchema,
  MandatoryToolSchema,
  ModelVoteSchema,
  AgentDecisionInputSchema,
  FindingDecisionSchema,
  MandatoryToolDecisionSchema,
  VoteSummarySchema,
  FindingVoteSummarySchema,
  AgentDecisionSchema,
  computeAgentDecision,
  type MandatoryToolStatus,
  type MandatoryTool,
  type MandatoryToolInput,
  type ModelVote,
  type AgentDecisionInput,
  type FindingDecision,
  type MandatoryToolDecision,
  type VoteSummary,
  type FindingVoteSummary,
  type AgentDecision,
} from './decision.js';
export {
  WorkflowStateSchema,
  SpecialistResultStatusSchema,
  SpecialistResultSchema,
  WorkflowStateInputSchema,
  SpecialistResultDecisionSchema,
  WorkflowStateDecisionSchema,
  deriveWorkflowState,
  type WorkflowState,
  type SpecialistResultStatus,
  type SpecialistResult,
  type SpecialistResultInput,
  type WorkflowStateInput,
  type SpecialistResultDecision,
  type WorkflowStateDecision,
} from './workflow-state.js';
export {
  ReviewFailureModeSchema,
  EffectiveFailureModeSchema,
  ReviewEventSchema,
  CheckConclusionSchema,
  ReviewEventPolicySchema,
  WorkflowStateMappingInputSchema,
  WorkflowStateMappingSchema,
  mapWorkflowStateToCheck,
  type ReviewFailureMode,
  type EffectiveFailureMode,
  type ReviewEvent,
  type CheckConclusion,
  type ReviewEventPolicy,
  type WorkflowStateMappingInput,
  type WorkflowStateMapping,
} from './state-mapping.js';
export {
  FindingLifecycleStateSchema,
  ResolutionEventTypeSchema,
  ResolutionActorTypeSchema,
  ResolutionEventSchema,
  FindingLifecycleSchema,
  InvalidFindingLifecycleTransitionError,
  canTransitionFindingLifecycle,
  startFindingLifecycle,
  transitionFindingLifecycle,
  reopenFindingLifecycle,
  type FindingLifecycleState,
  type ResolutionEventType,
  type ResolutionActorType,
  type ResolutionEvent,
  type FindingLifecycle,
} from './lifecycle.js';
export {
  PersistedLifecycleEventSchema,
  PersistedLifecycleRowSchema,
  toResolutionEvent,
  fromResolutionEvent,
  fromPersistedLifecycleRow,
  toPersistedLifecycleRow,
  reconstructFindingLifecycle,
  type PersistedLifecycleEvent,
  type PersistedLifecycleRow,
} from './lifecycle-mapping.js';
export {
  PublicationSignalSchema,
  ConsensusSignalSchema,
  FeedbackSignalSchema,
  applyPublicationSignal,
  applyConsensusSignal,
  applyFeedbackSignal,
  type PublicationSignal,
  type ConsensusSignal,
  type FeedbackSignal,
} from './lifecycle-signals.js';
export { ReviewRunStateSchema, type ReviewRunState, isTerminalReviewState } from './review-run.js';
export { compareCodepoints } from './ordering.js';
export {
  DEFAULT_BLOCKING_POLICY,
  MINIMUM_BLOCKING_EVIDENCE_LEVEL,
  BlockingPolicySchema,
  evaluateBlocking,
  type BlockingPolicy,
  type BlockingDecision,
} from './policy.js';
export { AGENT_COUNT, AgentManifestSchema, type AgentManifest } from './agent.js';
export { buildFindingFingerprint } from './fingerprint.js';
export {
  DEFAULT_POLICY,
  POLICY_SCOPE_ORDER,
  PolicyDocumentSchema,
  PolicyLayerSchema,
  PolicyScopeSchema,
  PolicyTighteningError,
  resolvePolicy,
  type PolicyDocument,
  type PolicyLayer,
  type PolicyLayerSummary,
  type PolicyScope,
  type ResolvedPolicy,
} from './policy-resolution.js';
export {
  RISK_LEVELS,
  RiskLevelSchema,
  MandatoryWhenSchema,
  RoutingContextSchema,
  MandatoryEvaluationSchema,
  RoutingDecisionSchema,
  DEFAULT_SECURITY_REVIEWER_AGENT,
  DOCS_ONLY_PATTERNS,
  matchesRepositoryPath,
  isDocsOnlyChange,
  evaluateMandatoryWhen,
  applyDocsOnlySecuritySkip,
  buildRoutingDecision,
  type RiskLevel,
  type MandatoryWhen,
  type MandatoryWhenInput,
  type RoutingContext,
  type RoutingContextInput,
  type MandatoryEvaluation,
  type RoutingDecision,
  type DocsOnlySecurityPolicy,
  type MandatoryWhenDecision,
} from './routing.js';
export {
  ROLE_KEYS,
  RoleKeySchema,
  ROLE_CATALOG,
  ROLE_BY_KEY,
  type RoleKey,
  type RoleDefinition,
} from './roles.js';
