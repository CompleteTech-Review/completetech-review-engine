import { describe, expect, it } from 'vitest';
import {
  API_SHIELD_MAX_EVIDENCE,
  ApiShieldFindingSchema,
  CLEAN_CODE_MAX_EVIDENCE,
  CleanCodeFindingSchema,
  DATA_GUARD_MAX_EVIDENCE,
  DATA_STEWARD_MAX_EVIDENCE,
  DataGuardFindingSchema,
  DataStewardFindingSchema,
  FRONTEND_FORGE_MAX_EVIDENCE,
  FrontendForgeFindingSchema,
  FrontendForgeResponseSchema,
  PIPELINE_GUARD_EVIDENCE_CEILINGS,
  POLICY_AUDIT_MAX_EVIDENCE,
  PipelineGuardFindingSchema,
  RACE_WATCH_MAX_EVIDENCE,
  RESILIENCE_GUARD_MAX_EVIDENCE,
  ResilienceGuardFindingSchema,
  SELECTION_MODES,
  SIGNAL_WATCH_MAX_EVIDENCE,
  SUPPLY_SHIELD_INSTRUCTIONS,
  SUPPLY_SHIELD_MAX_EVIDENCE,
  SignalWatchFindingSchema,
  SupplyShieldFindingSchema,
  TEST_PILOT_MAX_EVIDENCE,
  ThreatSentinelOutputSchema,
  authorizeSelection,
  buildApiShieldPrompt,
  buildCleanCodePrompt,
  buildDataGuardPrompt,
  buildDataStewardPrompt,
  buildFrontendForgePrompt,
  buildRaceWatchPrompt,
  buildResilienceGuardPrompt,
  buildSharedSpecialistPrefix,
  buildSignalWatchPrompt,
  calculateSnapshotReviewUnitsV1,
  presentReviewQuote,
  supplyShieldPrompt,
  testPilotPrompt,
  type ReviewUnitCalculationV1,
  type SelectionMode,
} from '../src/index.js';

const finding = {
  id: 'id',
  fingerprint: 'fingerprint',
  agentId: 'frontend-forge',
  title: 'Stale state',
  body: 'The update uses stale state.',
  severity: 'medium',
  evidenceLevel: 'model_inferred',
  confidence: 0.8,
  file: 'src/view.tsx',
  status: 'open',
  headSha: 'a'.repeat(40),
  findingType: 'state-management',
  recommendation: 'Use a functional update.',
};

describe('FrontendForge review contract', () => {
  it('exports the review contract alongside merged core exports', () => {
    expect(FrontendForgeResponseSchema.safeParse({ findings: [] }).success).toBe(true);
    expect(API_SHIELD_MAX_EVIDENCE['validation-failure']).toBe('runtime_verified');
    expect(ApiShieldFindingSchema.safeParse({}).success).toBe(false);
    expect(buildApiShieldPrompt('ctr-shared-pr-context-v1\nexample')).toHaveLength(2);
    expect(CLEAN_CODE_MAX_EVIDENCE['dead-code']).toBe('static_tool');
    expect(CleanCodeFindingSchema.safeParse({}).success).toBe(false);
    expect(buildCleanCodePrompt('ctr-shared-pr-context-v1\nexample')).toContain(
      'CleanCode review rubric',
    );
    expect(DATA_GUARD_MAX_EVIDENCE['query-defect']).toBe('runtime_verified');
    expect(DataGuardFindingSchema.safeParse({}).success).toBe(false);
    expect(buildDataGuardPrompt('ctr-shared-pr-context-v1\nexample')).toHaveLength(3);
    expect(DATA_STEWARD_MAX_EVIDENCE['retention-gap']).toBe('model_inferred');
    expect(DataStewardFindingSchema.safeParse({}).success).toBe(false);
    expect(buildDataStewardPrompt('ctr-shared-pr-context-v1\nexample')).toHaveLength(2);
    expect(PIPELINE_GUARD_EVIDENCE_CEILINGS['broken-workflow']).toBe('static_tool');
    expect(PipelineGuardFindingSchema.safeParse({}).success).toBe(false);
    expect(POLICY_AUDIT_MAX_EVIDENCE['missing-notice']).toBe('static_tool');
    expect(buildSharedSpecialistPrefix('ctr-shared-pr-context-v1\nexample')).toHaveLength(2);
    expect(RACE_WATCH_MAX_EVIDENCE['race-condition']).toBe('model_inferred');
    expect(buildRaceWatchPrompt('ctr-shared-pr-context-v1\nexample')).toHaveLength(2);
    expect(RESILIENCE_GUARD_MAX_EVIDENCE['retry-storm']).toBe('model_inferred');
    expect(ResilienceGuardFindingSchema.safeParse({}).success).toBe(false);
    expect(buildResilienceGuardPrompt('ctr-shared-pr-context-v1\nexample')).toHaveLength(2);
    const mode: SelectionMode = 'locked';
    expect(SELECTION_MODES).toContain(mode);
    expect(authorizeSelection({ mode, action: 'choose_model', grants: {} })).toBe(false);
    expect(SIGNAL_WATCH_MAX_EVIDENCE['missing-telemetry']).toBe('runtime_verified');
    expect(SignalWatchFindingSchema.safeParse({}).success).toBe(false);
    expect(buildSignalWatchPrompt('ctr-shared-pr-context-v1\nexample')).toHaveLength(2);
    expect(SUPPLY_SHIELD_MAX_EVIDENCE['vulnerable-dependency']).toBe('static_tool');
    expect(SUPPLY_SHIELD_INSTRUCTIONS).toContain('manifests');
    expect(SupplyShieldFindingSchema.safeParse({}).success).toBe(false);
    expect(supplyShieldPrompt('ctr-shared-pr-context-v1\nexample')).toHaveLength(3);
    expect(TEST_PILOT_MAX_EVIDENCE).toBeDefined();
    expect(testPilotPrompt('ctr-shared-pr-context-v1\nexample')).toHaveLength(3);
    expect(ThreatSentinelOutputSchema.safeParse({}).success).toBe(false);
    const quote: ReviewUnitCalculationV1 = calculateSnapshotReviewUnitsV1(
      [{ additions: 3, deletions: 2 }],
      2,
    );
    expect(quote.reviewUnits).toBe(10);
    expect(presentReviewQuote(quote, 10).title).toBe('Review estimate');
  });

  it('accepts each mapped finding and an empty response', () => {
    expect(Object.keys(FRONTEND_FORGE_MAX_EVIDENCE)).toEqual([
      'state-management',
      'lifecycle-defect',
      'component-defect',
      'framework-specific-fix',
    ]);
    for (const findingType of Object.keys(FRONTEND_FORGE_MAX_EVIDENCE)) {
      expect(
        FRONTEND_FORGE_MAX_EVIDENCE[findingType as keyof typeof FRONTEND_FORGE_MAX_EVIDENCE],
      ).toBe('model_inferred');
      expect(FrontendForgeFindingSchema.safeParse({ ...finding, findingType }).success).toBe(true);
    }
    expect(FrontendForgeResponseSchema.safeParse({ findings: [] }).success).toBe(true);
    expect(FrontendForgeResponseSchema.safeParse({ findings: [finding] }).success).toBe(true);
  });
  it('rejects unsupported evidence, malformed findings and decisions at both boundaries', () => {
    for (const extra of [
      { findingType: 'other' },
      { evidenceLevel: 'static_tool' },
      { evidenceLevel: 'test_reproduced' },
      { evidenceLevel: 'runtime_verified' },
      { agentId: 'other' },
      { status: 'resolved' },
      { recommendation: ' ' },
      { verdict: 'approve' },
      { decision: 'approve' },
    ])
      expect(FrontendForgeFindingSchema.safeParse({ ...finding, ...extra }).success).toBe(false);
    for (const response of [
      { findings: [], verdict: 'approve' },
      { findings: [], decision: 'pass' },
      { findings: [{ ...finding, verdict: 'pass' }] },
      { findings: Array(101).fill(finding) },
    ])
      expect(FrontendForgeResponseSchema.safeParse(response).success).toBe(false);
  });
  it('uses the same unchanged context as the prefix for different reviews', () => {
    const context = 'ctr-shared-pr-context-v1\n{"diff":"example"}';
    const messages = buildFrontendForgePrompt(context);
    expect(messages[0]).toEqual({ role: 'user', content: context });
    for (const subject of [
      'components',
      'state management',
      'hooks',
      'rendering',
      'routing',
      'client-side data',
    ]) {
      expect(messages[1].content).toContain(subject);
    }
    expect(() => buildFrontendForgePrompt('unbound')).toThrow();
  });
});
