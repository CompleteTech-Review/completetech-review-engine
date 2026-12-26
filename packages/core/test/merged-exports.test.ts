import { expect, expectTypeOf, it } from 'vitest';
import {
  ACCESS_FIRST_MAX_EVIDENCE,
  ApiShieldFindingSchema,
  PolicyAuditFindingSchema,
  buildApiShieldPrompt,
  buildPolicyAuditPrompt,
  AccessFirstFindingSchema,
  accessFirstPrompt,
  createLearnedSuppression,
  evaluateAccessFirstCi,
  calculateSnapshotReviewUnitsV1,
  matchLearnedSuppression,
  replayWorkflowGraph,
  RACE_WATCH_MAX_EVIDENCE,
  RaceWatchFindingSchema,
  buildRaceWatchPrompt,
  SPEC_TRACE_MAX_EVIDENCE,
  SpecTraceFindingSchema,
  buildSpecTracePrompt,
  SIGNAL_WATCH_MAX_EVIDENCE,
  SignalWatchFindingSchema,
  buildSignalWatchPrompt,
  RACE_WATCH_MAX_EVIDENCE,
  RaceWatchFindingSchema,
  buildRaceWatchPrompt,
  type WorkflowCompletionLedger,
  type WorkflowGraphReplay,
  type LearnedSuppression,
  type DashboardReview,
  type DashboardReviewsResponse,
  type DashboardSessionResponse,
  type DashboardSnapshotResponse,
} from '../src/index.js';

it('exports both watch contracts and workflow replay together', () => {
  const context = 'ctr-shared-pr-context-v1\ncontext';
  expect(SIGNAL_WATCH_MAX_EVIDENCE['missing-telemetry']).toBe('runtime_verified');
  expect(RACE_WATCH_MAX_EVIDENCE).toBeDefined();
  expect(SignalWatchFindingSchema.safeParse({}).success).toBe(false);
  expect(RaceWatchFindingSchema.safeParse({}).success).toBe(false);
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
