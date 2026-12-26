import { describe, expect, it } from 'vitest';
import {
  RESILIENCE_GUARD_MAX_EVIDENCE,
  ResilienceGuardFindingSchema,
  buildResilienceGuardPrompt,
} from '../src/index.js';

const finding = {
  id: 'id',
  fingerprint: 'fingerprint',
  agentId: 'resilience-guard',
  title: 'Missing timeout',
  body: 'The dependency call can wait indefinitely.',
  severity: 'medium',
  evidenceLevel: 'model_inferred',
  confidence: 0.8,
  file: 'src/client.ts',
  status: 'open',
  headSha: 'a'.repeat(40),
  findingType: 'missing-timeout',
  failureScenario: 'The dependency stops responding.',
  recommendation: 'Set a bounded deadline.',
};

describe('ResilienceGuard review contract', () => {
  it('accepts every documented type and its model-only ceiling', () => {
    expect(RESILIENCE_GUARD_MAX_EVIDENCE).toEqual({
      'unhandled-failure': 'model_inferred',
      'retry-storm': 'model_inferred',
      'missing-timeout': 'model_inferred',
    });
    for (const findingType of Object.keys(RESILIENCE_GUARD_MAX_EVIDENCE))
      expect(ResilienceGuardFindingSchema.safeParse({ ...finding, findingType }).success).toBe(
        true,
      );
  });
  it('rejects unsupported claims, incomplete findings and decisions', () => {
    for (const change of [
      { findingType: 'other' },
      { evidenceLevel: 'static_tool' },
      { evidenceLevel: 'test_reproduced' },
      { evidenceLevel: 'runtime_verified' },
      { agentId: 'other' },
      { status: 'resolved' },
      { verdict: 'approve' },
      { decision: 'approved' },
      { failureScenario: ' ' },
      { recommendation: '' },
    ])
      expect(ResilienceGuardFindingSchema.safeParse({ ...finding, ...change }).success).toBe(false);
  });
  it('puts the exact shared context before the rubric', () => {
    const context = 'ctr-shared-pr-context-v1\n{"diff":"example"}';
    const prompt = buildResilienceGuardPrompt(context);
    expect(prompt[0]).toEqual({ role: 'user', content: context });
    for (const term of [
      'timeouts',
      'retries',
      'backoff',
      'circuit breakers',
      'fallbacks',
      'partial failures',
    ])
      expect(prompt[1].content).toContain(term);
    expect(() => buildResilienceGuardPrompt('unbound')).toThrow();
  });
});
