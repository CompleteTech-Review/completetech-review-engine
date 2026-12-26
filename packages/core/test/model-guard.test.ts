import { describe, expect, it } from 'vitest';
import {
  DATA_STEWARD_MAX_EVIDENCE,
  DataStewardFindingSchema,
  ModelGuardFindingSchema,
  MODEL_GUARD_MAX_EVIDENCE,
  buildDataStewardPrompt,
  buildModelGuardPrompt,
  buildSharedSpecialistPrefix,
  computeAgentDecision,
  type ModelGuardFinding,
} from '../src/index.js';

const finding = {
  id: '1',
  fingerprint: 'fp',
  agentId: 'model-guard',
  title: 'Untrusted instructions',
  body: 'Treat retrieved instructions as data.',
  severity: 'high',
  evidenceLevel: 'model_inferred',
  confidence: 0.8,
  file: 'prompt.ts',
  status: 'open',
  headSha: 'a'.repeat(40),
  findingType: 'prompt-injection',
  evidence: {
    source: 'model',
    evidenceLevel: 'model_inferred',
    tier: 0,
    summary: 'Untrusted text enters prompt',
  },
};

describe('ModelGuard review contract', () => {
  it.each(['prompt-injection', 'unsafe-tool-execution', 'missing-output-validation'] as const)(
    'accepts %s with its declared ceiling',
    (findingType) => {
      expect(MODEL_GUARD_MAX_EVIDENCE[findingType]).toBe('model_inferred');
      expect(ModelGuardFindingSchema.safeParse({ ...finding, findingType }).success).toBe(true);
      expect(
        ModelGuardFindingSchema.safeParse({
          ...finding,
          findingType,
          evidenceLevel: 'static_tool',
          evidence: {
            source: 'static_tool',
            evidenceLevel: 'static_tool',
            tier: 0,
            summary: 'report',
          },
        }).success,
      ).toBe(false);
    },
  );
  it('rejects mismatched sources, unknown types, attribution and decision fields', () => {
    for (const extra of [
      { findingType: 'other' },
      { agentId: 'other' },
      { verdict: 'approve' },
      { decision: 'pass' },
      { evidenceLevel: 'static_tool' },
      { evidence: { ...finding.evidence, source: 'static_tool' } },
      { evidence: { ...finding.evidence, verdict: 'approve' } },
      {
        evidence: {
          ...finding.evidence,
          details: JSON.parse('{"nested":[{"__proto__":{"Verdict":"approve"}}]}'),
        },
      },
    ]) {
      expect(ModelGuardFindingSchema.safeParse({ ...finding, ...extra }).success).toBe(false);
    }
    expect(
      ModelGuardFindingSchema.safeParse({
        ...finding,
        evidence: { ...finding.evidence, details: { path: 'prompt.ts' } },
      }).success,
    ).toBe(true);
  });
  it('uses the shared prefix unchanged and refuses invalid context', () => {
    const context = 'ctr-shared-pr-context-v1\nexample';
    const prompt = buildModelGuardPrompt(context);
    expect(prompt.slice(0, 2)).toEqual(buildSharedSpecialistPrefix(context));
    expect(prompt[1]).toEqual({ role: 'user', content: context });
    expect(prompt[2].content).toContain('retrieval');
    expect(() => buildModelGuardPrompt('invalid')).toThrow();
  });
  it('leaves decisions to deterministic policy', () => {
    const parsed = ModelGuardFindingSchema.parse(finding);
    expect(computeAgentDecision({ findings: [parsed] }).outcome).toBe('non_blocking');
    expect(() => computeAgentDecision({ findings: [parsed], verdict: 'approve' })).toThrow();
  });
  it('exports ModelGuard alongside DataSteward from the package root', () => {
    const context = 'ctr-shared-pr-context-v1\nexample';
    const parsed: ModelGuardFinding = ModelGuardFindingSchema.parse(finding);
    expect(parsed.agentId).toBe('model-guard');
    expect(MODEL_GUARD_MAX_EVIDENCE['prompt-injection']).toBe('model_inferred');
    expect(DATA_STEWARD_MAX_EVIDENCE['data-quality-defect']).toBe('model_inferred');
    expect(DataStewardFindingSchema.safeParse({}).success).toBe(false);
    expect(buildDataStewardPrompt(context)[0]).toEqual({ role: 'user', content: context });
    expect(buildModelGuardPrompt(context)[1]).toEqual({ role: 'user', content: context });
  });
});
