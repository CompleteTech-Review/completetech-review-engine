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
  SEVERITY_RANK,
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
export {
  CapturedFeedbackKindSchema,
  CapturedFeedbackSignalSchema,
  FeedbackActorTypeSchema,
  FeedbackSourceSchema,
  FEEDBACK_POLARITY,
  lifecycleFeedbackFor,
  type CapturedFeedbackKind,
  type CapturedFeedbackSignal,
  type FeedbackActorType,
  type FeedbackPolarity,
  type FeedbackSource,
} from './feedback-signals.js';
export { ReviewRunStateSchema, type ReviewRunState, isTerminalReviewState } from './review-run.js';
export { transitionReviewRun, type ReviewRunLifecycle } from './review-run-lifecycle.js';
export { compareCodepoints } from './ordering.js';
export {
  DEFAULT_BLOCKING_POLICY,
  MINIMUM_BLOCKING_EVIDENCE_LEVEL,
  BlockingPolicySchema,
  evaluateBlocking,
  type BlockingPolicy,
  type BlockingDecision,
} from './policy.js';
export {
  AGENT_COUNT,
  AgentManifestSchema,
  AgentManifestV1Schema,
  AGENT_MANIFEST_V1_JSON_SCHEMA,
  type AgentManifest,
  type AgentManifestV1,
} from './agent.js';
export { AGENT_CATALOG, type AgentCatalogEntry } from './agent-catalog.js';
export {
  POLICY_SETTING_REFERENCE,
  POLICY_SCOPE_REFERENCE,
  type PolicyDefaultValue,
  type PolicySettingReference,
  type PolicyScopeReference,
} from './policy-reference.js';
export {
  buildFindingFingerprint,
  buildFindingFingerprintV2,
  type FingerprintInputV2,
  type FindingIdentityV2,
} from './fingerprint.js';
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
  CHANGED_AREA_TAXONOMY_VERSION,
  CHANGED_AREAS,
  CHANGED_AREA_RULES,
  FALLBACK_CHANGED_AREA,
  ChangedAreaSchema,
  ChangedFileAreasSchema,
  ChangedAreaSummarySchema,
  ChangedAreaClassificationSchema,
  classifyChangedPath,
  classifyChangedAreas,
  type ChangedArea,
  type ChangedAreaRule,
  type ChangedFileAreas,
  type ChangedAreaSummary,
  type ChangedAreaClassification,
} from './routing-areas.js';
export { scoreDiffRisk, type DiffRiskInput, type DiffRiskRubric } from './diff-risk.js';
export { evaluateRoutingFloor, type RoutingFloorInput } from './routing-floor.js';
export {
  ROUTING_FLOOR_TABLE_V1,
  ROUTING_FLOOR_TABLE_VERSION,
  RoutingFloorTableSchema,
} from './routing-floor-table.js';
export {
  EnterprisePolicyRequestSchema,
  EnterprisePolicyBaseSchema,
  EnterpriseRuleDecisionSchema,
  EnterprisePolicyEvaluationSchema,
  EnterprisePolicyDecisionSchema,
  evaluateEnterprisePolicy,
  type EnterprisePolicyRequestInput,
  type EnterprisePolicyRequest,
  type EnterprisePolicyBaseInput,
  type EnterprisePolicyBase,
  type EnterpriseRuleDecision,
  type EnterprisePolicyEvaluation,
  type EnterprisePolicyDecision,
  type EnterprisePolicyEvaluator,
} from './enterprise-policy.js';
export {
  SpendReservationStatusSchema,
  SpendReservationSchema,
  SpendUsageEventSchema,
  SpendSettlementSchema,
  SpendLedgerInputSchema,
  SpendAttributionSchema,
  SpendSnapshotSchema,
  SpendAnomalyCodeSchema,
  SpendAnomalySchema,
  SpendAnomalyPolicySchema,
  computeSpendSnapshot,
  detectSpendAnomalies,
  type SpendReservationStatus,
  type SpendReservation,
  type SpendUsageEvent,
  type SpendSettlement,
  type SpendLedgerInput,
  type SpendAttribution,
  type SpendSnapshot,
  type SpendAnomalyCode,
  type SpendAnomaly,
  type SpendAnomalyPolicyInput,
  type SpendAnomalyPolicy,
} from './spend-telemetry.js';
export {
  SpendHeadroomSchema,
  SpendStopReasonSchema,
  SpendGateDecisionSchema,
  BudgetStateSchema,
  evaluateSpendGate,
  budgetStateFromGate,
  type SpendHeadroom,
  type SpendStopReason,
  type SpendGateDecision,
  type BudgetState,
  type BudgetStateInput,
} from './spend-caps.js';
export {
  CostPerPullRequestEntrySchema,
  CostPerPullRequestPresetSummarySchema,
  CostPerPullRequestWeekSchema,
  CostPerPullRequestReportSchema,
  isoWeekOf,
  buildCostPerPullRequestReport,
  renderCostPerPullRequestReport,
  type CostPerPullRequestEntryInput,
  type CostPerPullRequestEntry,
  type CostPerPullRequestPresetSummary,
  type CostPerPullRequestWeek,
  type CostPerPullRequestReport,
} from './cost-per-pr.js';
export {
  ROLE_KEYS,
  RoleKeySchema,
  ROLE_CATALOG,
  ROLE_BY_KEY,
  type RoleKey,
  type RoleDefinition,
} from './roles.js';
export {
  PROVIDER_ERROR_KINDS,
  ProviderErrorKindSchema,
  ProviderError,
  ProviderFinishReasonSchema,
  ProviderMessageSchema,
  ProviderRequestBaseSchema,
  ProviderUsageSchema,
  checkProviderRequest,
  normalizeProviderError,
  parseStructuredOutput,
  validateProviderRequest,
  type CheckedStructuredOutput,
  type ProviderAdapter,
  type ProviderCallOptions,
  type ProviderCapabilities,
  type ProviderErrorInit,
  type ProviderErrorKind,
  type ProviderFinishReason,
  type ProviderMessage,
  type ProviderOperation,
  type ProviderRequest,
  type ProviderRequestBase,
  type ProviderResponse,
  type ProviderStreamEvent,
  type ProviderStreamRequest,
  type ProviderUsage,
  type StructuredOutputRequest,
} from './provider.js';
export {
  WORKFLOW_NODE_TYPES,
  WorkflowNodeSchema,
  WorkflowDocumentShapeSchema,
  WorkflowDocumentSchema,
  WorkflowDocumentJsonSchema,
  type WorkflowNode,
  type WorkflowDocument,
} from './workflow-document.js';

export {
  RepositoryPolicySchema,
  RepositoryPolicyThresholdsSchema,
  REPOSITORY_POLICY_JSON_SCHEMA,
  resolveRepositoryPolicy,
  type RepositoryPolicy,
} from './repository-policy.js';

export {
  assessCustomInstructions,
  MAX_CUSTOM_INSTRUCTION_CODE_UNITS,
} from './custom-instructions.js';

export {
  REVIEW_FILE_SELECTION_VERSION,
  REVIEW_FILE_ATTRIBUTE_NAMES,
  MAX_REVIEW_FILE_ATTRIBUTE_BYTES,
  REVIEW_LOCKFILE_NAMES,
  REVIEW_LOCKFILE_SUFFIXES,
  ReviewFileSelectionError,
  selectReviewFiles,
  type ReviewFileSelectionInput,
  type ReviewFileSelection,
} from './review-file-selection.js';

export {
  parseReviewCommand,
  REVIEW_COMMAND_HELP,
  REVIEW_COMMAND_LIMITS,
  type ReviewCommand,
} from './review-command.js';

export {
  validateFusionIsolation,
  type FusionIsolationRejectionReason,
  type FusionIsolationResult,
} from './fusion-isolation.js';

export {
  PermissionSnapshotSchema,
  permissionSnapshotRepositories,
  type PermissionSnapshot,
  type PermissionSnapshotRepository,
  type PermissionSnapshotScope,
} from './permission-snapshot.js';

export { selectEntitlementAt, type EntitlementInterval } from './entitlement-interval.js';
export {
  proposeEnterpriseGrant,
  type EnterpriseGrantProposal,
  type EnterpriseGrantRequest,
} from './enterprise-grant-proposal.js';
export {
  decidePurchaseConfirmation,
  type PurchaseReferences,
  type PurchaseObservation,
  type PurchaseConfirmationInput,
  type PurchaseConfirmationDecision,
} from './purchase-confirmation-decision.js';

export {
  assessSubscriptionOwnership,
  type BillingClaim,
  type SubscriptionScope,
  type OwnershipDecision,
} from './subscription-ambiguity.js';

export {
  isOperationalArchiveCandidate,
  type HistoryRetentionRow,
  type HistoryRetentionSnapshot,
} from './history-retention.js';

export { evaluateSpecialistFusion, type SpecialistFusionResult } from './specialist-eligibility.js';

export {
  allocateFusionCalls,
  type AllocationManifest,
  type FusionCallAllocation,
} from './fusion-call-allocation.js';
export { splitFusionResults, type FusionMemberRecord } from './split-fusion-results.js';

export { selectSpecialistCandidates } from './specialist-applicability.js';

export { evaluateAdditiveRouter, type AdditiveRouterInput } from './additive-router.js';

export {
  PassiveRoutingRecordSchema,
  CompleteRoutingRecordSchema,
  recordRoutingDecision,
  type PassiveRoutingRecord,
  type CompleteRoutingRecord,
} from './passive-routing-record.js';
export {
  SPEC_TRACE_MAX_EVIDENCE,
  SpecTraceFindingSchema,
  buildSpecTracePrompt,
} from './spec-trace-review.js';

export {
  replayWorkflowGraph,
  type WorkflowCompletionLedger,
  type WorkflowGraphReplay,
} from './workflow-graph.js';

export {
  ACCESS_FIRST_MAX_EVIDENCE,
  AccessFirstFindingSchema,
  accessFirstPrompt,
} from './access-first.js';
export {
  evaluateAccessFirstCi,
  type AccessFirstCiScope,
  type AccessFirstCiFinding,
  type AccessFirstCiEvidence,
} from './access-first-ci.js';

export {
  createLearnedSuppression,
  matchLearnedSuppression,
  type LearnedSuppression,
} from './learned-suppression.js';
export {
  createLedgerPosting,
  compareLedgerReplay,
  reconcileLedgerPostings,
  type LedgerMovement,
  type LedgerLeg,
} from './ledger-postings.js';
export {
  assessLedgerMismatch,
  type LedgerSnapshot,
  type LedgerMismatchInput,
  type LedgerMismatchDecision,
} from './ledger-mismatch-hold.js';

export type {
  DashboardSessionResponse,
  DashboardSnapshotResponse,
  DashboardReview,
  DashboardReviewsResponse,
} from './dashboard-api.js';
export {
  INFRA_SENTRY_EVIDENCE_CEILINGS,
  INFRA_SENTRY_PROMPT,
  InfraSentryFindingTypeSchema,
  InfraSentryFindingSchema,
  type InfraSentryFinding,
} from './infra-sentry-review.js';
export {
  SUPPLY_SHIELD_MAX_EVIDENCE,
  SUPPLY_SHIELD_INSTRUCTIONS,
  SupplyShieldFindingSchema,
  supplyShieldPrompt,
  type SupplyShieldFinding,
} from './supply-shield-review.js';
export {
  POLICY_AUDIT_MAX_EVIDENCE,
  PolicyAuditFindingSchema,
  buildPolicyAuditPrompt,
  buildSharedSpecialistPrefix,
  type PolicyAuditFinding,
} from './policy-audit.js';

export {
  ARCH_GUARD_FINDING_MAX_EVIDENCE,
  ArchGuardFindingSchema,
  type ArchGuardFinding,
} from './arch-guard-review.js';

export {
  PIPELINE_GUARD_EVIDENCE_CEILINGS,
  PipelineGuardFindingSchema,
  type PipelineGuardFinding,
} from './pipeline-guard.js';

export {
  CLEAN_CODE_MAX_EVIDENCE,
  CleanCodeFindingSchema,
  buildCleanCodePrompt,
  type CleanCodeFinding,
} from './clean-code-review.js';

export {
  TEST_PILOT_MAX_EVIDENCE,
  TestPilotFindingSchema,
  testPilotPrompt,
  type TestPilotFinding,
} from './test-pilot-review.js';

export {
  API_SHIELD_MAX_EVIDENCE,
  ApiShieldFindingSchema,
  buildApiShieldPrompt,
} from './api-shield-review.js';
export {
  FRONTEND_FORGE_MAX_EVIDENCE,
  FrontendForgeFindingSchema,
  FrontendForgeResponseSchema,
  buildFrontendForgePrompt,
} from './frontend-forge-review.js';

export {
  DATA_GUARD_MAX_EVIDENCE,
  DataGuardFindingSchema,
  buildDataGuardPrompt,
} from './data-guard-review.js';
export { SELECTION_MODES, authorizeSelection, type SelectionMode } from './selection-mode.js';
export {
  createShipReadySummary,
  ShipReadySummarySchema,
  type ShipReadySummary,
} from './ship-ready-summary.js';
export { ThreatSentinelOutputSchema, type ThreatSentinelOutput } from './threat-sentinel.js';
export { calculateSnapshotReviewUnitsV1, type ReviewQuoteDiffFile } from './review-quote.js';
export { presentReviewQuote } from './review-quote-presentation.js';
export type { ReviewUnitCalculationV1 } from './review-unit-formula.js';

export {
  SIGNAL_WATCH_MAX_EVIDENCE,
  SignalWatchFindingSchema,
  buildSignalWatchPrompt,
} from './signal-watch-review.js';

export {
  RESILIENCE_GUARD_MAX_EVIDENCE,
  ResilienceGuardFindingSchema,
  buildResilienceGuardPrompt,
} from './resilience-guard-review.js';
export {
  RACE_WATCH_MAX_EVIDENCE,
  RaceWatchFindingSchema,
  buildRaceWatchPrompt,
} from './race-watch-review.js';

export {
  DOC_SMITH_MAX_EVIDENCE,
  DocSmithFindingSchema,
  buildDocSmithPrompt,
  type DocSmithFinding,
} from './doc-smith-review.js';

export {
  RELEASE_GUARD_MAX_EVIDENCE,
  ReleaseGuardFindingSchema,
  buildReleaseGuardPrompt,
} from './release-guard-review.js';

export {
  DATA_STEWARD_MAX_EVIDENCE,
  DataStewardFindingSchema,
  buildDataStewardPrompt,
} from './data-steward-review.js';

export { previewRepositoryPolicyChange } from './repository-policy-change-preview.js';
export type { RepositoryPolicyChangePreview } from './repository-policy-change-preview.js';

export {
  MODEL_GUARD_MAX_EVIDENCE,
  ModelGuardFindingSchema,
  buildModelGuardPrompt,
  type ModelGuardFinding,
} from './model-guard.js';

export { prepareRepositoryPolicyEdit } from './repository-policy-edit.js';
export {
  resolveRepositoryPolicyOverride,
  type RepositoryPolicyOverrideConflict,
} from './repository-policy-override.js';

export {
  RECOVERY_GUARD_MAX_EVIDENCE,
  RecoveryGuardFindingSchema,
  buildRecoveryGuardPrompt,
} from './recovery-guard-review.js';

export {
  COST_WISE_MAX_EVIDENCE,
  CostWiseFindingSchema,
  buildCostWisePrompt,
} from './cost-wise-review.js';

export { selectLargePrReviewMode, type LargePrPolicyInput } from './large-pr-policy.js';

export { evaluateWorkflowConsensus } from './workflow-consensus.js';
export type {
  WorkflowConsensusInput,
  WorkflowConsensusResult,
  WorkflowConsensusRosterEntry,
  WorkflowConsensusVote,
} from './workflow-consensus.js';
