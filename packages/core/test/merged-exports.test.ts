import { expect, expectTypeOf, it } from 'vitest';
import { evaluateAccessFirstCi as evaluateCi } from '../src/access-first-ci.js';
import { buildCostWisePrompt as costWisePrompt } from '../src/cost-wise-review.js';
import { buildDocSmithPrompt as docSmithPrompt } from '../src/doc-smith-review.js';
import { selectLargePrReviewMode as largePrReviewMode } from '../src/large-pr-policy.js';
import { buildRecoveryGuardPrompt as recoveryGuardPrompt } from '../src/recovery-guard-review.js';
import { previewRepositoryPolicyChange as policyChangePreview } from '../src/repository-policy-change-preview.js';
import { resolveRepositoryPolicyOverride as policyOverrideResolver } from '../src/repository-policy-override.js';
import {
  createShipReadySummary,
  previewRepositoryPolicyChange,
  prepareRepositoryPolicyEdit,
  MODEL_GUARD_MAX_EVIDENCE,
  ModelGuardFindingSchema,
  buildModelGuardPrompt,
  type RepositoryPolicyChangePreview,
  type ModelGuardFinding,
  RELEASE_GUARD_MAX_EVIDENCE,
  ReleaseGuardFindingSchema,
  buildReleaseGuardPrompt,
  ACCESS_FIRST_MAX_EVIDENCE,
  ApiShieldFindingSchema,
  SUPPLY_SHIELD_MAX_EVIDENCE,
  POLICY_AUDIT_MAX_EVIDENCE,
  SupplyShieldFindingSchema,
  PolicyAuditFindingSchema,
  buildApiShieldPrompt,
  supplyShieldPrompt,
  buildPolicyAuditPrompt,
  AccessFirstFindingSchema,
  accessFirstPrompt,
  createLearnedSuppression,
  evaluateAccessFirstCi,
  calculateSnapshotReviewUnitsV1,
  matchLearnedSuppression,
  replayWorkflowGraph,
  SPEC_TRACE_MAX_EVIDENCE,
  SpecTraceFindingSchema,
  buildSpecTracePrompt,
  RESILIENCE_GUARD_MAX_EVIDENCE,
  ResilienceGuardFindingSchema,
  buildResilienceGuardPrompt,
  SIGNAL_WATCH_MAX_EVIDENCE,
  SignalWatchFindingSchema,
  buildSignalWatchPrompt,
  RACE_WATCH_MAX_EVIDENCE,
  RaceWatchFindingSchema,
  buildRaceWatchPrompt,
  DOC_SMITH_MAX_EVIDENCE,
  DocSmithFindingSchema,
  buildDocSmithPrompt,
  DATA_STEWARD_MAX_EVIDENCE,
  DataStewardFindingSchema,
  buildDataStewardPrompt,
  COST_WISE_MAX_EVIDENCE,
  CostWiseFindingSchema,
  buildCostWisePrompt,
  RECOVERY_GUARD_MAX_EVIDENCE,
  RecoveryGuardFindingSchema,
  buildRecoveryGuardPrompt,
  buildSharedSpecialistPrefix,
  resolveRepositoryPolicyOverride,
  CompleteRoutingRecordSchema,
  selectLargePrReviewMode,
  type RepositoryPolicyOverrideConflict,
  type DocSmithFinding,
  type CompleteRoutingRecord,
  type LargePrPolicyInput,
  type WorkflowCompletionLedger,
  type WorkflowGraphReplay,
  type LearnedSuppression,
  type DashboardReview,
  type DashboardReviewsResponse,
  type DashboardSessionResponse,
  type DashboardSnapshotResponse,
} from '../src/index.js';

it('exports policy overrides and RecoveryGuard together', () => {
  const result = resolveRepositoryPolicyOverride(
    { schemaVersion: 1, thresholds: { minimumConfidence: 0.8 } },
    'base',
    [],
    { thresholds: { minimumConfidence: 0.7 } },
    'server',
  );
  const conflict: RepositoryPolicyOverrideConflict | undefined = result.conflicts[0];
  expect(conflict?.field).toBe('minimumConfidence');
  expect(result.values.minimumConfidence).toBe(0.8);
  expect(RECOVERY_GUARD_MAX_EVIDENCE['unrecoverable-backup']).toBe('runtime_verified');
  expect(RecoveryGuardFindingSchema.safeParse({}).success).toBe(false);
  expect(buildRecoveryGuardPrompt('ctr-shared-pr-context-v1\nexample')[2].content).toContain(
    'RecoveryGuard',
  );
});

it('exports policy overrides alongside policy preview and CostWise contracts', () => {
  const inherited = [
    { scope: 'organization' as const, version: 'org-1', values: { mandatoryAgents: ['security'] } },
  ];
  const preview: RepositoryPolicyChangePreview = previewRepositoryPolicyChange(
    { schemaVersion: 1, agents: ['security', 'reliability'] },
    { schemaVersion: 1, agents: ['security', 'performance'] },
    'base-1',
    inherited,
  );
  const override = resolveRepositoryPolicyOverride(
    { schemaVersion: 1, agents: ['security'], thresholds: { minimumConfidence: 0.85 } },
    'base-1',
    inherited,
    { agents: ['performance'], thresholds: { minimumConfidence: 0.75 } },
    'server-1',
  );
  const conflict: RepositoryPolicyOverrideConflict | undefined = override.conflicts[0];
  expect(preview).toEqual({
    allowed: true,
    addedAgents: ['performance'],
    removedAgents: ['reliability'],
  });
  expect(conflict).toEqual({
    field: 'minimumConfidence',
    baseValue: 0.85,
    serverValue: 0.75,
    effectiveValue: 0.85,
  });
  expect(override.values.mandatoryAgents).toEqual(['security', 'performance']);
  expect(COST_WISE_MAX_EVIDENCE['cost-regression']).toBe('runtime_verified');
  expect(CostWiseFindingSchema.safeParse({}).success).toBe(false);
  expect(buildCostWisePrompt('ctr-shared-pr-context-v1\nexample')[2].content).toContain('CostWise');
});

it('exports the policy preview alongside the ModelGuard contract', () => {
  const result: RepositoryPolicyChangePreview = previewRepositoryPolicyChange(
    { schemaVersion: 1, agents: ['old'] },
    { schemaVersion: 1, agents: ['new'] },
    '1',
    [],
  );
  expect(result).toEqual({ allowed: true, addedAgents: ['new'], removedAgents: ['old'] });
  expect(MODEL_GUARD_MAX_EVIDENCE).toBeDefined();
  expect(ModelGuardFindingSchema.safeParse({}).success).toBe(false);
  expect(buildModelGuardPrompt('ctr-shared-pr-context-v1\nexample')[1].content).toContain(
    'example',
  );
  expectTypeOf<ModelGuardFinding>().toEqualTypeOf<
    ReturnType<typeof ModelGuardFindingSchema.parse>
  >();
});

it('exports the policy preview alongside policy edit preparation', () => {
  const inherited = [
    { scope: 'organization' as const, version: 'org-1', values: { mandatoryAgents: ['security'] } },
  ];
  const proposed = { schemaVersion: 1, agents: ['security', 'performance'] };
  const preview: RepositoryPolicyChangePreview = previewRepositoryPolicyChange(
    { schemaVersion: 1, agents: ['security', 'reliability'] },
    proposed,
    'base-1',
    inherited,
  );
  const prepared = prepareRepositoryPolicyEdit(
    'pull-request',
    ['pull-request'],
    proposed,
    'base-1',
    inherited,
  );
  expect(preview).toEqual({
    allowed: true,
    addedAgents: ['performance'],
    removedAgents: ['reliability'],
  });
  expect(prepared.choice).toBe('pull-request');
  expect(prepared.policy.values.mandatoryAgents).toEqual(['security', 'performance']);
});

it('exports DocSmith and DataSteward contracts together', () => {
  const context = 'ctr-shared-pr-context-v1\nexample';
  expect(DOC_SMITH_MAX_EVIDENCE['missing-documentation']).toBe('model_inferred');
  expect(DATA_STEWARD_MAX_EVIDENCE['data-quality-defect']).toBe('model_inferred');
  expect(DocSmithFindingSchema.safeParse({}).success).toBe(false);
  expect(DataStewardFindingSchema.safeParse({}).success).toBe(false);
  expect(buildDocSmithPrompt(context)[0].content).toBe(context);
  expect(buildDataStewardPrompt(context)[0].content).toBe(context);
  expectTypeOf<DocSmithFinding['agentId']>().toEqualTypeOf<'doc-smith'>();
});

it('exports resilience, signal, and race review contracts alongside workflow replay', () => {
  const context = 'ctr-shared-pr-context-v1\nexample';
  expect(RESILIENCE_GUARD_MAX_EVIDENCE['missing-timeout']).toBe('model_inferred');
  expect(SIGNAL_WATCH_MAX_EVIDENCE['missing-telemetry']).toBe('runtime_verified');
  expect(RACE_WATCH_MAX_EVIDENCE['race-condition']).toBe('model_inferred');
  expect(ResilienceGuardFindingSchema.safeParse({}).success).toBe(false);
  expect(SignalWatchFindingSchema.safeParse({}).success).toBe(false);
  expect(RaceWatchFindingSchema.safeParse({}).success).toBe(false);
  expect(buildResilienceGuardPrompt(context)[0].content).toBe(context);
  expect(buildSignalWatchPrompt(context)[0].content).toBe(context);
  expect(buildRaceWatchPrompt(context)[0].content).toBe(context);
  expect(replayWorkflowGraph).toBeTypeOf('function');
});

it('preserves the AccessFirst and dashboard contracts at the package root', () => {
  expect(ACCESS_FIRST_MAX_EVIDENCE.keyboard).toBe('test_reproduced');
  expect(AccessFirstFindingSchema.safeParse({}).success).toBe(false);
  expect(accessFirstPrompt('ctr-shared-pr-context-v1\nexample')).toHaveLength(2);
  expectTypeOf<DashboardSessionResponse['csrf']>().toEqualTypeOf<string>();
  expectTypeOf<DashboardSnapshotResponse['state']>().toEqualTypeOf<'ready' | 'unavailable'>();
  expectTypeOf<DashboardReviewsResponse['reviews']>().toEqualTypeOf<readonly DashboardReview[]>();
});

it('keeps learned suppression available alongside AccessFirst at the package root', () => {
  expect(createLearnedSuppression).toBeTypeOf('function');
  expect(matchLearnedSuppression).toBeTypeOf('function');
  expectTypeOf(createLearnedSuppression).returns.toEqualTypeOf<LearnedSuppression>();
});

it('exports both AccessFirst CI evaluation and snapshot review quotes', () => {
  expect(evaluateAccessFirstCi).toBeTypeOf('function');
  expect(calculateSnapshotReviewUnitsV1).toBeTypeOf('function');
});

it('exports APIShield and PolicyAudit alongside AccessFirst CI', () => {
  expect(evaluateAccessFirstCi).toBeTypeOf('function');
  expect(buildApiShieldPrompt).toBeTypeOf('function');
  expect(buildPolicyAuditPrompt).toBeTypeOf('function');
  expect(ApiShieldFindingSchema.safeParse({}).success).toBe(false);
  expect(PolicyAuditFindingSchema.safeParse({}).success).toBe(false);
});

it('exports SupplyShield and PolicyAudit contracts together', () => {
  const context = 'ctr-shared-pr-context-v1\nexample';
  expect(SUPPLY_SHIELD_MAX_EVIDENCE['vulnerable-dependency']).toBe('static_tool');
  expect(POLICY_AUDIT_MAX_EVIDENCE['policy-violation']).toBe('static_tool');
  expect(SupplyShieldFindingSchema.safeParse({}).success).toBe(false);
  expect(PolicyAuditFindingSchema.safeParse({}).success).toBe(false);
  expect(supplyShieldPrompt(context)[1].content).toBe(context);
  expect(buildPolicyAuditPrompt(context)[1].content).toBe(context);
});

it('exposes workflow replay and dashboard contracts together', () => {
  const session: DashboardSessionResponse = {
    tenantId: 'tenant',
    user: { id: 'user', login: 'reviewer' },
    csrf: 'token',
  };
  const snapshot: DashboardSnapshotResponse = { state: 'unavailable', repositories: [] };
  const review: DashboardReview = {
    id: 'review',
    headSha: 'abc',
    status: 'pending',
    decision: null,
  };
  const reviews: DashboardReviewsResponse = { reviews: [review] };
  const ledger: WorkflowCompletionLedger = {
    key: 'review',
    version: 1,
    contentDigest: 'a'.repeat(64),
    records: [],
  };
  const result: WorkflowGraphReplay = replayWorkflowGraph(
    {
      schemaVersion: 1,
      key: 'review',
      version: 1,
      nodes: [
        { id: 'start', type: 'trigger', dependsOn: [], config: { event: 'pull_request' } },
        { id: 'end', type: 'finish', dependsOn: ['start'], config: {} },
      ],
    },
    ledger.contentDigest,
    ledger,
  );
  expect([session.tenantId, snapshot.state, reviews.reviews[0]?.id, result.ready[0]]).toEqual([
    'tenant',
    'unavailable',
    'review',
    'start',
  ]);
  const create: (input: unknown) => LearnedSuppression = createLearnedSuppression;
  expect(create).toBeTypeOf('function');
  expect(matchLearnedSuppression).toBeTypeOf('function');
  expect(SpecTraceFindingSchema.safeParse({}).success).toBe(false);
  expect(SPEC_TRACE_MAX_EVIDENCE['broken-workflow']).toBe('model_inferred');
  expect(buildSpecTracePrompt('ctr-shared-pr-context-v1\ncontext')[0].content).toContain('context');
});

it('exports workflow replay alongside AccessFirst with the public ledger and result types', () => {
  expect(replayWorkflowGraph).toBeTypeOf('function');
  expect(accessFirstPrompt).toBeTypeOf('function');
  expectTypeOf(replayWorkflowGraph).parameter(2).toEqualTypeOf<WorkflowCompletionLedger>();
  expectTypeOf(replayWorkflowGraph).returns.toEqualTypeOf<WorkflowGraphReplay>();
});

it('exports AccessFirst CI alongside RaceWatch and workflow replay', () => {
  expect(evaluateAccessFirstCi).toBeTypeOf('function');
  expect(RACE_WATCH_MAX_EVIDENCE.deadlock).toBe('model_inferred');
  expect(RaceWatchFindingSchema.safeParse({}).success).toBe(false);
  expect(buildRaceWatchPrompt).toBeTypeOf('function');
  expect(replayWorkflowGraph).toBeTypeOf('function');
});

it('exports SupplyShield and RaceWatch prompts that preserve the same shared context', () => {
  const context = 'ctr-shared-pr-context-v1\nexample';
  expect(supplyShieldPrompt(context)[1]).toEqual(buildRaceWatchPrompt(context)[0]);
  expect(buildRaceWatchPrompt(context)[0].content).toBe(context);
});

it('exports compatible shared message types for SupplyShield and both watch prompts', () => {
  type SharedMessage = ReturnType<typeof supplyShieldPrompt>[1];
  expectTypeOf<ReturnType<typeof buildRaceWatchPrompt>[0]>().toEqualTypeOf<SharedMessage>();
  expectTypeOf<ReturnType<typeof buildSignalWatchPrompt>[0]>().toEqualTypeOf<SharedMessage>();
});

it('exports AccessFirst CI alongside SupplyShield, ResilienceGuard, and SignalWatch contracts', () => {
  const context = 'ctr-shared-pr-context-v1\nexample';
  expect(evaluateAccessFirstCi).toBeTypeOf('function');
  expect(SUPPLY_SHIELD_MAX_EVIDENCE['vulnerable-dependency']).toBe('static_tool');
  expect(RESILIENCE_GUARD_MAX_EVIDENCE['missing-timeout']).toBe('model_inferred');
  expect(SIGNAL_WATCH_MAX_EVIDENCE['missing-telemetry']).toBe('runtime_verified');
  expect(SupplyShieldFindingSchema.safeParse({}).success).toBe(false);
  expect(ResilienceGuardFindingSchema.safeParse({}).success).toBe(false);
  expect(SignalWatchFindingSchema.safeParse({}).success).toBe(false);
  expect(supplyShieldPrompt(context)[1].content).toBe(context);
  expect(buildResilienceGuardPrompt(context)[0].content).toBe(context);
  expect(buildSignalWatchPrompt(context)[0].content).toBe(context);
});

it('exports DataSteward and RecoveryGuard review contracts together at the package root', () => {
  const context = 'ctr-shared-pr-context-v1\nexample';
  expect(DATA_STEWARD_MAX_EVIDENCE['incomplete-deletion']).toBe('model_inferred');
  expect(RECOVERY_GUARD_MAX_EVIDENCE['unrecoverable-backup']).toBe('runtime_verified');
  expect(DataStewardFindingSchema.safeParse({}).success).toBe(false);
  expect(RecoveryGuardFindingSchema.safeParse({}).success).toBe(false);
  expect(buildDataStewardPrompt(context)[0]).toEqual({ role: 'user', content: context });
  const messages = buildRecoveryGuardPrompt(context);
  expect(messages.slice(0, 2)).toEqual(buildSharedSpecialistPrefix(context));
  expect(messages[2].content).toContain('unrecoverable-backup');
});

it('exports ReleaseGuard and DataSteward contracts together', () => {
  const context = 'ctr-shared-pr-context-v1\nexample';
  expect(RELEASE_GUARD_MAX_EVIDENCE['breaking-change']).toBe('runtime_verified');
  expect(DATA_STEWARD_MAX_EVIDENCE).toBeDefined();
  expect(ReleaseGuardFindingSchema.safeParse({}).success).toBe(false);
  expect(DataStewardFindingSchema.safeParse({}).success).toBe(false);
  expect(buildReleaseGuardPrompt(context)[0].content).toBe(context);
  expect(buildDataStewardPrompt(context)[0].content).toBe(context);
});

it('exports AccessFirst CI alongside ShipReady, ReleaseGuard and ModelGuard', () => {
  expect(evaluateAccessFirstCi).toBeTypeOf('function');
  expect(createShipReadySummary).toBeTypeOf('function');
  expect(buildReleaseGuardPrompt).toBeTypeOf('function');
  expect(buildModelGuardPrompt).toBeTypeOf('function');
});

it('exports ModelGuard contracts alongside the large PR review mode selector', () => {
  const context = 'ctr-shared-pr-context-v1\nexample';
  const input: LargePrPolicyInput = {
    changedLines: 11,
    maxChangedLinesAuto: 10,
    explicitFullReview: false,
  };
  expect(MODEL_GUARD_MAX_EVIDENCE['prompt-injection']).toBe('model_inferred');
  expect(ModelGuardFindingSchema.safeParse({}).success).toBe(false);
  expect(buildModelGuardPrompt(context)[1].content).toBe(context);
  expectTypeOf<ModelGuardFinding['agentId']>().toEqualTypeOf<'model-guard'>();
  expect(selectLargePrReviewMode(input)).toBe('summary-only');
  expectTypeOf(selectLargePrReviewMode).parameter(0).toEqualTypeOf<LargePrPolicyInput>();
});

it('exports DocSmith, ReleaseGuard and ModelGuard contracts together', () => {
  const context = 'ctr-shared-pr-context-v1\nexample';
  expect(DOC_SMITH_MAX_EVIDENCE['broken-example']).toBe('model_inferred');
  expect(RELEASE_GUARD_MAX_EVIDENCE['breaking-change']).toBe('runtime_verified');
  expect(Object.keys(MODEL_GUARD_MAX_EVIDENCE).length).toBeGreaterThan(0);
  for (const schema of [DocSmithFindingSchema, ReleaseGuardFindingSchema, ModelGuardFindingSchema])
    expect(schema.safeParse({}).success).toBe(false);
  expect(buildDocSmithPrompt(context)[0].content).toBe(context);
  expect(buildReleaseGuardPrompt(context)[0].content).toBe(context);
  expect(buildModelGuardPrompt(context).map((message) => message.content)).toContain(context);
});

it('exports AccessFirst CI and DocSmith with their original implementations', () => {
  expect(evaluateAccessFirstCi).toBe(evaluateCi);
  expect(buildDocSmithPrompt).toBe(docSmithPrompt);
});

it('exports repository policy edit preparation alongside the large PR review mode selector', () => {
  const prepared = prepareRepositoryPolicyEdit(
    'pull-request',
    ['pull-request'],
    { schemaVersion: 1 },
    'base-1',
    [],
  );
  expect(prepared.choice).toBe('pull-request');
  expect(
    selectLargePrReviewMode({
      changedLines: 11,
      maxChangedLinesAuto: 10,
      explicitFullReview: false,
    }),
  ).toBe('summary-only');
});

it('exports ModelGuard and RecoveryGuard with the same shared prompt prefix', () => {
  const context = 'ctr-shared-pr-context-v1\nexample';
  const model = buildModelGuardPrompt(context);
  const recovery = buildRecoveryGuardPrompt(context);
  expect(model.slice(0, 2)).toEqual(recovery.slice(0, 2));
  expect(model[2].content).toContain('ModelGuard');
  expect(recovery[2].content).toContain('RecoveryGuard');
});

it('exports prepareRepositoryPolicyEdit alongside DocSmith and RecoveryGuard contracts', () => {
  const context = 'ctr-shared-pr-context-v1\nexample';
  const prepared = prepareRepositoryPolicyEdit(
    'pull-request',
    ['pull-request'],
    { schemaVersion: 1 },
    'base-1',
    [],
  );
  expect(prepared.choice).toBe('pull-request');
  expect(DOC_SMITH_MAX_EVIDENCE['missing-documentation']).toBe('model_inferred');
  expect(RECOVERY_GUARD_MAX_EVIDENCE['unrecoverable-backup']).toBe('runtime_verified');
  expect(DocSmithFindingSchema.safeParse({}).success).toBe(false);
  expect(RecoveryGuardFindingSchema.safeParse({}).success).toBe(false);
  expect(buildDocSmithPrompt(context)[0].content).toBe(context);
  const recovery = buildRecoveryGuardPrompt(context);
  expect(recovery.slice(0, 2)).toEqual(buildSharedSpecialistPrefix(context));
  expect(recovery[2].content).toContain('RecoveryGuard');
});

it('exports the AccessFirst CI evaluator and RecoveryGuard prompt together', () => {
  expect(evaluateAccessFirstCi).toBe(evaluateCi);
  expect(buildRecoveryGuardPrompt).toBe(recoveryGuardPrompt);
});

it('exports DataSteward and CostWise review contracts together at the package root', () => {
  const context = 'ctr-shared-pr-context-v1\nexample';
  expect(DATA_STEWARD_MAX_EVIDENCE['data-quality-defect']).toBe('model_inferred');
  expect(COST_WISE_MAX_EVIDENCE['cost-regression']).toBe('runtime_verified');
  expect(DataStewardFindingSchema.safeParse({}).success).toBe(false);
  expect(CostWiseFindingSchema.safeParse({}).success).toBe(false);
  expect(buildDataStewardPrompt(context)[0]).toEqual({ role: 'user', content: context });
  const messages = buildCostWisePrompt(context);
  expect(messages.slice(0, 2)).toEqual(buildSharedSpecialistPrefix(context));
  expect(messages[2].content).toContain('cost-regression');
});

it('exports ModelGuard and CostWise review contracts together at the package root', () => {
  const context = 'ctr-shared-pr-context-v1\nexample';
  expect(MODEL_GUARD_MAX_EVIDENCE['prompt-injection']).toBe('model_inferred');
  expect(COST_WISE_MAX_EVIDENCE['cost-regression']).toBe('runtime_verified');
  expect(ModelGuardFindingSchema.safeParse({}).success).toBe(false);
  expect(CostWiseFindingSchema.safeParse({}).success).toBe(false);
  expect(buildModelGuardPrompt(context)[1]).toEqual({ role: 'user', content: context });
  const messages = buildCostWisePrompt(context);
  expect(messages.slice(0, 2)).toEqual(buildSharedSpecialistPrefix(context));
  expect(messages[2].content).toContain('cost-regression');
  expectTypeOf<ModelGuardFinding['agentId']>().toEqualTypeOf<'model-guard'>();
});

it('exports CostWise and repository policy editing together', () => {
  expect(buildCostWisePrompt).toBeTypeOf('function');
  expect(prepareRepositoryPolicyEdit).toBeTypeOf('function');
});

it('exports CostWise and RecoveryGuard with a shared prefix and distinct instructions', () => {
  const context = 'ctr-shared-pr-context-v1\nexample';
  const cost = buildCostWisePrompt(context);
  const recovery = buildRecoveryGuardPrompt(context);
  expect(cost.slice(0, 2)).toEqual(recovery.slice(0, 2));
  expect(cost[2].content).toContain('CostWise');
  expect(recovery[2].content).toContain('RecoveryGuard');
});

it('exports AccessFirst CI alongside CostWise and repository policy change preview', () => {
  expect(evaluateAccessFirstCi).toBe(evaluateCi);
  expect(buildCostWisePrompt).toBe(costWisePrompt);
  expect(previewRepositoryPolicyChange).toBe(policyChangePreview);
});

it('exports RecoveryGuard, CostWise, policy preview, routing records and large PR selector together', () => {
  const context = 'ctr-shared-pr-context-v1\nexample';
  const input: LargePrPolicyInput = {
    changedLines: 11,
    maxChangedLinesAuto: 10,
    explicitFullReview: false,
  };
  const preview: RepositoryPolicyChangePreview = previewRepositoryPolicyChange(
    { schemaVersion: 1, agents: ['security'] },
    { schemaVersion: 1, agents: ['security', 'cost-wise'] },
    'base-1',
    [],
  );
  const record: CompleteRoutingRecord = CompleteRoutingRecordSchema.parse({
    tableVersion: 'v1',
    mandatoryAgents: ['security'],
    selectedAgents: ['security'],
    depth: 1,
    justification: 'mandatory baseline',
    risk: 'low',
    tiers: { security: 't1' },
    fusionGroups: [],
  });
  expect(RECOVERY_GUARD_MAX_EVIDENCE['unrecoverable-backup']).toBe('runtime_verified');
  expect(COST_WISE_MAX_EVIDENCE['cost-regression']).toBe('runtime_verified');
  expect(RecoveryGuardFindingSchema.safeParse({}).success).toBe(false);
  expect(CostWiseFindingSchema.safeParse({}).success).toBe(false);
  expect(buildRecoveryGuardPrompt(context)[2].content).toContain('RecoveryGuard');
  expect(buildCostWisePrompt(context)[2].content).toContain('CostWise');
  expect(preview).toEqual({ allowed: true, addedAgents: ['cost-wise'], removedAgents: [] });
  expect(record.risk).toBe('low');
  expect(selectLargePrReviewMode(input)).toBe('summary-only');
  expectTypeOf(selectLargePrReviewMode).parameter(0).toEqualTypeOf<LargePrPolicyInput>();
});

it('exports policy overrides alongside the large PR review mode selector', () => {
  const input: LargePrPolicyInput = {
    changedLines: 11,
    maxChangedLinesAuto: 10,
    explicitFullReview: false,
  };
  const override = resolveRepositoryPolicyOverride(
    { schemaVersion: 1, agents: ['security'], thresholds: { minimumConfidence: 0.85 } },
    'base-1',
    [],
    { agents: ['reliability'], thresholds: { minimumConfidence: 0.7 } },
    'server-1',
  );
  const conflict: RepositoryPolicyOverrideConflict | undefined = override.conflicts[0];
  expect(conflict).toEqual({
    field: 'minimumConfidence',
    baseValue: 0.85,
    serverValue: 0.7,
    effectiveValue: 0.85,
  });
  expect(override.values.mandatoryAgents).toEqual(['security', 'reliability']);
  expect(selectLargePrReviewMode(input)).toBe('summary-only');
  expectTypeOf(selectLargePrReviewMode).parameter(0).toEqualTypeOf<LargePrPolicyInput>();
});

it('exports AccessFirst CI alongside the large PR review mode selector', () => {
  expect(evaluateAccessFirstCi).toBe(evaluateCi);
  expect(selectLargePrReviewMode).toBe(largePrReviewMode);
  expectTypeOf(selectLargePrReviewMode).parameter(0).toEqualTypeOf<LargePrPolicyInput>();
});

it('exports AccessFirst CI alongside repository policy override resolution', () => {
  expect(evaluateAccessFirstCi).toBe(evaluateCi);
  expect(resolveRepositoryPolicyOverride).toBe(policyOverrideResolver);
  const override = resolveRepositoryPolicyOverride(
    { schemaVersion: 1, thresholds: { minimumConfidence: 0.8 } },
    'base-1',
    [],
    { thresholds: { minimumConfidence: 0.7 } },
    'server-1',
  );
  const conflict: RepositoryPolicyOverrideConflict | undefined = override.conflicts[0];
  expect(conflict?.field).toBe('minimumConfidence');
});
