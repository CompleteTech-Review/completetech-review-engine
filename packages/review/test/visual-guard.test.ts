import { describe, expect, it } from 'vitest';
import {
  VisualGuardResponseSchema,
  VISUAL_GUARD_FINDING_TYPES,
  buildVisualGuardPrompt,
} from '../src/visual-guard.js';

const finding = {
  type: 'visual-inconsistency',
  title: 'Inconsistent button style',
  file: 'src/button.css',
  line: 3,
  explanation: 'The changed button differs from the documented component style.',
  recommendation: 'Use the documented component style.',
  evidenceLevel: 'model_inferred',
};

describe('VisualGuard review contract', () => {
  it('accepts each mapped finding and an empty response', () => {
    expect(VISUAL_GUARD_FINDING_TYPES).toEqual({
      'visual-inconsistency': 'model_inferred',
      'layout-defect': 'model_inferred',
      'design-token-violation': 'model_inferred',
    });
    for (const type of Object.keys(VISUAL_GUARD_FINDING_TYPES)) {
      expect(
        VisualGuardResponseSchema.safeParse({ findings: [{ ...finding, type }] }).success,
      ).toBe(true);
    }
    expect(VisualGuardResponseSchema.safeParse({ findings: [] }).success).toBe(true);
  });

  it('rejects unsupported evidence, malformed findings and decisions at either level', () => {
    for (const invalid of [
      { findings: [{ ...finding, type: 'unknown' }] },
      ...['static_tool', 'test_reproduced', 'runtime_verified'].map((evidenceLevel) => ({
        findings: [{ ...finding, evidenceLevel }],
      })),
      { findings: [{ ...finding, file: '' }] },
      { findings: [{ ...finding, recommendation: ' ' }] },
      { findings: [{ ...finding, verdict: 'approve' }] },
      { findings: [{ ...finding, decision: 'pass' }] },
      { findings: [], verdict: 'approve' },
      { findings: [], decision: 'pass' },
    ])
      expect(VisualGuardResponseSchema.safeParse(invalid).success).toBe(false);
  });

  it('keeps shared context intact before instructions and rejects a missing marker', () => {
    const context = 'ctr-shared-pr-context-v1\n{"diff":"example"}';
    const prompt = buildVisualGuardPrompt(context);
    expect(prompt.slice(0, context.length)).toBe(context);
    for (const term of [
      'components',
      'styling',
      'layouts',
      'themes',
      'typography',
      'colors',
      'spacing',
    ]) {
      expect(prompt.slice(context.length)).toContain(term);
    }
    expect(() => buildVisualGuardPrompt('unbound')).toThrow();
  });
});
