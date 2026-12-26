import { describe, expect, it } from 'vitest';
import { computeAgentDecision } from '@ctr/core';
import {
  PLATFORM_SCOUT_FINDING_TYPES,
  PlatformScoutResponseSchema,
  buildPlatformScoutPrompt,
} from '../src/platform-scout.js';

const finding = {
  type: 'platform-incompatibility',
  title: 'Unsupported environment',
  file: 'src/app.ts',
  line: 3,
  environment: 'Example browser 1',
  explanation: 'The feature is unavailable in the declared target.',
  recommendation: 'Use a supported alternative.',
  evidenceLevel: 'model_inferred',
};

describe('PlatformScout offline review contract', () => {
  it('accepts each finding type and rejects invalid output and evidence', () => {
    expect(PLATFORM_SCOUT_FINDING_TYPES).toEqual({
      'platform-incompatibility': 'runtime_verified',
      'unsupported-api': 'runtime_verified',
      'polyfill-recommendation': 'runtime_verified',
    });
    expect(Object.isFrozen(PLATFORM_SCOUT_FINDING_TYPES)).toBe(true);
    for (const type of Object.keys(PLATFORM_SCOUT_FINDING_TYPES)) {
      expect(
        PlatformScoutResponseSchema.safeParse({ findings: [{ ...finding, type }] }).success,
      ).toBe(true);
    }
    expect(PlatformScoutResponseSchema.safeParse({ findings: [] }).success).toBe(true);
    for (const invalid of [
      { findings: [{ ...finding, type: 'unknown' }] },
      ...['static_tool', 'test_reproduced', 'runtime_verified'].map((evidenceLevel) => ({
        findings: [{ ...finding, evidenceLevel }],
      })),
      { findings: [{ ...finding, environment: ' ' }] },
      { findings: [{ ...finding, recommendation: '' }] },
      { findings: [{ ...finding, verdict: 'approve' }] },
      { findings: [], verdict: 'approve' },
    ])
      expect(PlatformScoutResponseSchema.safeParse(invalid).success).toBe(false);
    expect(() => computeAgentDecision({ findings: [], verdict: 'approve' })).toThrow();
  });

  it('places the exact shared context before the rubric', () => {
    const context = 'ctr-shared-pr-context-v1\n{"diff":"example"}';
    const prompt = buildPlatformScoutPrompt(context);
    expect(prompt.startsWith(context)).toBe(true);
    expect(prompt.slice(context.length)).toContain('PlatformScout');
    expect(() => buildPlatformScoutPrompt('invalid')).toThrow();
  });
});
