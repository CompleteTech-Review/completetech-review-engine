import { describe, expect, it } from 'vitest';
import * as core from '@ctr/core';
import {
  AccessFirstFindingSchema,
  ApiShieldFindingSchema,
  ArchGuardFindingSchema,
  CleanCodeFindingSchema,
  CostWiseFindingSchema,
  DataGuardFindingSchema,
  DataStewardFindingSchema,
  DocSmithFindingSchema,
  FrontendForgeFindingSchema,
  InfraSentryFindingSchema,
  ModelGuardFindingSchema,
  PipelineGuardFindingSchema,
  PolicyAuditFindingSchema,
  RaceWatchFindingSchema,
  RecoveryGuardFindingSchema,
  ReleaseGuardFindingSchema,
  ResilienceGuardFindingSchema,
  SignalWatchFindingSchema,
  SpecTraceFindingSchema,
  SupplyShieldFindingSchema,
  TestPilotFindingSchema,
  evaluateSpendGate,
} from '@ctr/core';
import { decideWorkflowBudgetStop } from '../src/workflow-budget-stop.js';

const finding = {
  id: 'finding-1',
  fingerprint: 'fingerprint-1',
  agentId: 'reviewer',
  title: 'Finding',
  body: 'Evidence remains available.',
  severity: 'high',
  evidenceLevel: 'static_tool',
  confidence: 1,
  file: 'src/example.ts',
  status: 'open',
  headSha: 'a'.repeat(40),
} as const;
const stages = [
  { id: 'review', required: true, status: 'completed', findings: [finding] },
  { id: 'required-turn', required: true, status: 'pending', findings: [] },
  { id: 'optional-turn', required: false, status: 'pending', findings: [] },
] as const;
const headroom = {
  status: 'reserved',
  reservationRemainingMicros: 10,
  runRemainingMicros: 10,
  dailyRemainingMicros: null,
  monthlyRemainingMicros: null,
} as const;

describe('workflow budget stop', () => {
  it('preserves and validates each supported specialist finding', () => {
    const base = { ...finding, evidenceLevel: 'model_inferred' };
    const evidence = {
      source: 'model',
      evidenceLevel: 'model_inferred',
      tier: 0,
      summary: 'Evidence',
    };
    const examples = [
      [
        ApiShieldFindingSchema,
        { agentId: 'api-shield', findingType: 'contract-defect', endpoint: 'GET /items' },
      ],
      [
        ArchGuardFindingSchema,
        {
          agentId: 'arch-guard',
          architecture: {
            type: 'dependency-violation',
            affectedComponents: ['packages/core', 'apps/worker'],
            recommendation: 'Route calls through the public interface',
          },
        },
      ],
      [
        SignalWatchFindingSchema,
        { agentId: 'signal-watch', findingType: 'missing-telemetry', signal: 'errors' },
      ],
      [
        RaceWatchFindingSchema,
        {
          agentId: 'race-watch',
          findingType: 'race-condition',
          concurrencyEvidence: 'interleaving',
        },
      ],
      [
        SpecTraceFindingSchema,
        { agentId: 'spec-trace', findingType: 'missing-requirement', requirement: 'requirement' },
      ],
      [
        TestPilotFindingSchema,
        {
          agentId: 'test-pilot',
          kind: 'coverage-gap',
          scenario: 'scenario',
          recommendation: 'test it',
        },
      ],
      [
        DataGuardFindingSchema,
        { agentId: 'data-guard', findingType: 'unsafe-migration', recommendation: 'Fix migration' },
      ],
      [
        DataStewardFindingSchema,
        { agentId: 'data-steward', findingType: 'retention-gap', dataEvidence: 'Retention policy' },
      ],
      [
        DocSmithFindingSchema,
        {
          agentId: 'doc-smith',
          findingType: 'missing-documentation',
          affectedAudience: 'contributors',
          recommendation: 'Document the workflow budget stop contract',
        },
      ],
      [
        FrontendForgeFindingSchema,
        {
          agentId: 'frontend-forge',
          findingType: 'state-management',
          recommendation: 'Synchronize local state updates with effect cleanup',
        },
      ],
      [PipelineGuardFindingSchema, { agentId: 'pipeline-guard', findingType: 'broken-workflow' }],
      [
        ResilienceGuardFindingSchema,
        {
          agentId: 'resilience-guard',
          findingType: 'missing-timeout',
          failureScenario: 'Request hangs',
          recommendation: 'Set timeout',
        },
      ],
      [
        SupplyShieldFindingSchema,
        {
          agentId: 'supply-shield',
          kind: 'vulnerable-dependency',
          subject: 'dependency',
          recommendation: 'Upgrade',
        },
      ],
      [CleanCodeFindingSchema, { agentId: 'clean-code', findingType: 'simplification', evidence }],
      [
        PolicyAuditFindingSchema,
        { agentId: 'policy-audit', findingType: 'missing-notice', evidence },
      ],
      [
        AccessFirstFindingSchema,
        {
          agentId: 'access-first',
          findingType: 'aria',
          wcag: ['1.1.1'],
          remediation: 'Fix it',
          evidence: { source: 'model', tier: 0 },
        },
      ],
      [
        InfraSentryFindingSchema,
        { agentId: 'infra-sentry', findingType: 'misconfiguration', evidence },
      ],
      [
        ModelGuardFindingSchema,
        { agentId: 'model-guard', findingType: 'prompt-injection', evidence },
      ],
      [
        ReleaseGuardFindingSchema,
        {
          agentId: 'release-guard',
          findingType: 'breaking-change',
          affectedSurface: 'packages/core public export',
        },
      ],
      [
        CostWiseFindingSchema,
        {
          agentId: 'cost-wise',
          findingType: 'cost-regression',
          resource: 'aws_rds_cluster.primary',
        },
      ],
      [
        RecoveryGuardFindingSchema,
        {
          agentId: 'recovery-guard',
          findingType: 'unrecoverable-backup',
          recoveryTarget: 'postgres primary cluster',
        },
      ],
    ] as const;
    const exportedSpecialistSchemas = Object.entries(core)
      .filter(([name]) => name.endsWith('FindingSchema') && name !== 'FindingSchema')
      .map(([, schema]) => schema);
    expect(new Set(examples.map(([schema]) => schema))).toEqual(new Set(exportedSpecialistSchemas));
    const specialistFindings = examples.map(([schema, fields]) =>
      schema.parse({ ...base, ...fields }),
    );
    const gate = evaluateSpendGate(headroom, 11);
    const result = decideWorkflowBudgetStop({
      gate,
      stages: [{ ...stages[0], findings: specialistFindings }],
    });
    expect(result.findings).toEqual(specialistFindings);
    examples.forEach(([schema], index) =>
      expect(schema.safeParse(result.findings[index]).success).toBe(true),
    );
    for (const [agentId, invalidFields] of [
      ['api-shield', { endpoint: '' }],
      ['arch-guard', { evidenceLevel: 'runtime_verified' }],
      [
        'arch-guard',
        {
          evidenceLevel: 'test_reproduced',
          architecture: {
            type: 'unnecessary-coupling',
            affectedComponents: ['packages/core'],
            recommendation: 'Decouple modules',
          },
        },
      ],
      [
        'arch-guard',
        {
          evidenceLevel: 'static_tool',
          architecture: {
            type: 'refactoring-recommendation',
            affectedComponents: ['packages/core'],
            recommendation: 'Extract helper',
          },
        },
      ],
      [
        'arch-guard',
        {
          architecture: {
            type: 'boundary-violation',
            affectedComponents: ['packages/core'],
            recommendation: 'Fix boundary',
          },
        },
      ],
      [
        'arch-guard',
        {
          architecture: {
            type: 'dependency-violation',
            affectedComponents: [],
            recommendation: 'Fix boundary',
          },
        },
      ],
      [
        'arch-guard',
        {
          architecture: {
            type: 'dependency-violation',
            affectedComponents: ['   '],
            recommendation: 'Fix boundary',
          },
        },
      ],
      [
        'arch-guard',
        {
          architecture: {
            type: 'dependency-violation',
            affectedComponents: ['packages/core'],
            recommendation: '   ',
          },
        },
      ],
      [
        'arch-guard',
        {
          architecture: {
            type: 'dependency-violation',
            affectedComponents: ['packages/core'],
            recommendation: 'Fix boundary',
            unexpected: true,
          },
        },
      ],
      ['arch-guard', { architecture: undefined }],
      ['arch-guard', { verdict: 'approve' }],
      ['cost-wise', { resource: '   ' }],
      ['cost-wise', { resource: '' }],
      ['cost-wise', { findingType: 'unknown-cost' }],
      ['cost-wise', { evidenceLevel: 'static_tool' }],
      ['cost-wise', { status: 'resolved' }],
      ['cost-wise', { unexpected: true }],
      ['data-guard', { recommendation: '' }],
      ['data-steward', { dataEvidence: '' }],
      ['doc-smith', { affectedAudience: '   ' }],
      ['doc-smith', { recommendation: '' }],
      ['doc-smith', { evidenceLevel: 'static_tool' }],
      ['doc-smith', { status: 'resolved' }],
      ['doc-smith', { unexpected: true }],
      ['frontend-forge', { recommendation: '   ' }],
      ['frontend-forge', { evidenceLevel: 'static_tool' }],
      ['frontend-forge', { status: 'resolved' }],
      ['frontend-forge', { unexpected: true }],
      [
        'infra-sentry',
        {
          evidenceLevel: 'runtime_verified',
          evidence: { ...evidence, evidenceLevel: 'runtime_verified' },
        },
      ],
      [
        'model-guard',
        {
          evidenceLevel: 'runtime_verified',
          evidence: {
            ...evidence,
            evidenceLevel: 'runtime_verified',
            details: { verdict: 'approve' },
          },
        },
      ],
      ['model-guard', { evidence: { ...evidence, details: { verdict: 'approve' } } }],
      ['pipeline-guard', { evidenceLevel: 'runtime_verified' }],
      ['recovery-guard', { recoveryTarget: '   ' }],
      ['recovery-guard', { recoveryTarget: '' }],
      ['recovery-guard', { findingType: 'unknown-recovery' }],
      ['recovery-guard', { evidenceLevel: 'static_tool' }],
      ['recovery-guard', { status: 'resolved' }],
      ['recovery-guard', { unexpected: true }],
      ['release-guard', { evidenceLevel: 'static_tool', affectedSurface: '' }],
      ['release-guard', { affectedSurface: '' }],
      ['release-guard', { evidenceLevel: 'static_tool' }],
      ['resilience-guard', { failureScenario: '' }],
      ['supply-shield', { evidenceLevel: 'runtime_verified' }],
    ] as const) {
      const original = specialistFindings.find((item) => item.agentId === agentId);
      expect(original).toBeDefined();
      expect(() =>
        decideWorkflowBudgetStop({
          gate,
          stages: [{ ...stages[0], findings: [{ ...original, ...invalidFields }] }],
        }),
      ).toThrow();
    }
  });

  it('preserves completed findings and marks remaining required and optional work', () => {
    const gate = evaluateSpendGate(headroom, 11);
    const input = { gate, stages };
    const snapshot = structuredClone(input);
    const result = decideWorkflowBudgetStop(input);
    expect(result).toEqual({
      outcome: 'budget_stopped',
      completeness: 'incomplete',
      budget: { exhausted: true, reasons: ['reservation_exhausted', 'run_cap'] },
      findings: [finding],
      stages: [
        { id: 'review', required: true, status: 'completed' },
        { id: 'required-turn', required: true, status: 'waiting' },
        { id: 'optional-turn', required: false, status: 'stopped_budget' },
      ],
    });
    expect(input).toEqual(snapshot);
    expect(decideWorkflowBudgetStop(input)).toEqual(result);
  });

  it('never presents an optional-only stop as approval', () => {
    const result = decideWorkflowBudgetStop({
      gate: evaluateSpendGate(headroom, 11),
      stages: [stages[0], stages[2]],
    });
    expect(result.outcome).toBe('budget_stopped');
    expect(result.completeness).toBe('complete');
    expect(result.budget.exhausted).toBe(true);
    expect(result.stages[1]?.status).toBe('stopped_budget');
  });

  it('leaves pending work waiting for a healthy gate and does not claim approval', () => {
    const result = decideWorkflowBudgetStop({ gate: evaluateSpendGate(headroom, 10), stages });
    expect(result.outcome).toBe('continue');
    expect(result.completeness).toBe('incomplete');
    expect(result.stages.map((s) => s.status)).toEqual(['completed', 'waiting', 'waiting']);
    expect(result.findings).toEqual([finding]);
    expect(result.budget).toEqual({ exhausted: false, reasons: [] });
  });

  it('rejects inconsistent gates, stage records and findings without changing input', () => {
    const gate = evaluateSpendGate(headroom, 11);
    const badInputs: unknown[] = [
      { gate: { ...gate, reasons: [] }, stages },
      { gate, stages: [stages[0], stages[0]] },
      { gate, stages: [{ ...stages[1], findings: [finding] }] },
      { gate, stages: [{ ...stages[1], required: undefined }] },
      { gate, stages: [{ ...stages[1], status: 'unknown' }] },
    ];
    for (const input of badInputs) {
      const snapshot = structuredClone(input);
      expect(() => decideWorkflowBudgetStop(input)).toThrow();
      expect(input).toEqual(snapshot);
    }
  });
});
