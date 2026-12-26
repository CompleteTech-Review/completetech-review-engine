import { describe, expect, it } from 'vitest';
import {
  PipelineGuardFindingSchema,
  AgentDecisionInputSchema,
  computeAgentDecision,
} from '../src/index.js';

const base = {
  id: 'one',
  fingerprint: 'fp',
  agentId: 'pipeline-guard',
  title: 'Broken workflow',
  body: 'Correct the invalid workflow syntax.',
  severity: 'high',
  confidence: 0.9,
  file: '.github/workflows/check.yml',
  line: 1,
  headSha: 'a'.repeat(40),
};

describe('PipelineGuard finding contract', () => {
  it.each([
    ['broken-workflow', 'static_tool'],
    ['unsafe-ci-pattern', 'static_tool'],
    ['nonreproducible-build', 'test_reproduced'],
  ])('accepts %s through its evidence ceiling', (findingType, evidenceLevel) => {
    expect(
      PipelineGuardFindingSchema.safeParse({ ...base, findingType, evidenceLevel }).success,
    ).toBe(true);
    expect(
      PipelineGuardFindingSchema.safeParse({
        ...base,
        findingType,
        evidenceLevel: 'model_inferred',
      }).success,
    ).toBe(true);
    expect(
      PipelineGuardFindingSchema.safeParse({
        ...base,
        findingType,
        evidenceLevel: 'runtime_verified',
      }).success,
    ).toBe(false);
  });
  it('rejects invalid categories, identity, fields and unsupported levels', () => {
    for (const extra of [
      { findingType: 'other', evidenceLevel: 'model_inferred' },
      { findingType: 'broken-workflow', evidenceLevel: 'test_reproduced' },
      { findingType: 'broken-workflow', evidenceLevel: 'static_tool', agentId: 'other' },
      { findingType: 'broken-workflow', evidenceLevel: 'static_tool', verdict: 'approve' },
    ])
      expect(PipelineGuardFindingSchema.safeParse({ ...base, ...extra }).success).toBe(false);
  });
  it('does not accept prose as a decision and model findings do not block by default', () => {
    const finding = PipelineGuardFindingSchema.parse({
      ...base,
      findingType: 'broken-workflow',
      evidenceLevel: 'model_inferred',
    });
    expect(
      AgentDecisionInputSchema.safeParse({ findings: [finding], verdict: 'block' }).success,
    ).toBe(false);
    expect(
      computeAgentDecision({ findings: [finding], mandatoryTools: [], votes: [] }).outcome,
    ).toBe('non_blocking');
  });
});
