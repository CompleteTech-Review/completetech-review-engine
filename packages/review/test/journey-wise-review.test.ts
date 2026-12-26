import { describe, expect, it } from 'vitest';
import {
  JOURNEY_WISE_FINDING_TYPES,
  JourneyWiseResponseSchema,
  buildJourneyWisePrompt,
} from '../src/journey-wise.js';

const finding = {
  type: 'workflow-friction',
  title: 'Lost progress',
  file: 'src/form.tsx',
  line: 2,
  explanation: 'Returning to the form clears the entered values.',
  recommendation: 'Preserve the values when navigating back.',
  evidenceLevel: 'model_inferred',
};

describe('JourneyWise review contract', () => {
  it('accepts each actionable type as model evidence', () => {
    expect(JOURNEY_WISE_FINDING_TYPES).toEqual({
      'workflow-friction': 'runtime_verified',
      'missing-feedback': 'runtime_verified',
      'confusing-workflow': 'runtime_verified',
    });
    for (const type of Object.keys(JOURNEY_WISE_FINDING_TYPES)) {
      expect(
        JourneyWiseResponseSchema.safeParse({ findings: [{ ...finding, type }] }).success,
      ).toBe(true);
    }
    expect(JourneyWiseResponseSchema.safeParse({ findings: [] }).success).toBe(true);
  });

  it('rejects unsupported evidence, decisions and malformed findings', () => {
    for (const invalid of [
      { findings: [{ ...finding, type: 'unknown' }] },
      ...['static_tool', 'test_reproduced', 'runtime_verified'].map((evidenceLevel) => ({
        findings: [{ ...finding, evidenceLevel }],
      })),
      { findings: [{ ...finding, recommendation: '' }] },
      { findings: [{ ...finding, file: '' }] },
      { findings: [{ ...finding, line: 0 }] },
      { findings: [{ ...finding, verdict: 'approve' }] },
      { findings: [], verdict: 'approve' },
      { findings: [], decision: 'approve' },
    ])
      expect(JourneyWiseResponseSchema.safeParse(invalid).success).toBe(false);
  });

  it('preserves shared context as the prefix and rejects a missing marker', () => {
    const context = 'ctr-shared-pr-context-v1\n{"diff":"example"}\n';
    const prompt = buildJourneyWisePrompt(context);
    expect(prompt.startsWith(context)).toBe(true);
    expect(prompt.slice(context.length)).toContain('JourneyWise');
    expect(() => buildJourneyWisePrompt('untrusted')).toThrow();
  });
});
