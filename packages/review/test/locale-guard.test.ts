import { describe, expect, it } from 'vitest';
import { computeAgentDecision } from '@ctr/core';
import {
  LOCALE_GUARD_FINDING_TYPES,
  LocaleGuardResponseSchema,
  buildLocaleGuardPrompt,
} from '../src/locale-guard.js';

const finding = {
  type: 'missing-translation',
  title: 'Missing key',
  file: 'locales/fr.json',
  line: 2,
  locale: 'fr',
  explanation: 'The checkout key is missing.',
  recommendation: 'Add the checkout key.',
  evidenceLevel: 'model_inferred',
};

describe('LocaleGuard review contract', () => {
  it('preserves whitespace in file paths and rejects an empty path', () => {
    for (const file of [' locales/fr.json', 'locales/fr.json ', ' ']) {
      const result = LocaleGuardResponseSchema.parse({ findings: [{ ...finding, file }] });
      expect(result.findings[0]?.file).toBe(file);
    }
    expect(
      LocaleGuardResponseSchema.safeParse({ findings: [{ ...finding, file: '' }] }).success,
    ).toBe(false);
  });

  it('validates actionable findings and rejects verdicts and unsupported evidence', () => {
    expect(LOCALE_GUARD_FINDING_TYPES).toEqual({
      'missing-translation': 'runtime_verified',
      'broken-interpolation': 'runtime_verified',
      'rtl-layout-issue': 'runtime_verified',
      'locale-handling-issue': 'runtime_verified',
      'locale-format-issue': 'runtime_verified',
      'unicode-text-issue': 'runtime_verified',
    });
    expect(Object.isFrozen(LOCALE_GUARD_FINDING_TYPES)).toBe(true);
    for (const type of Object.keys(LOCALE_GUARD_FINDING_TYPES)) {
      expect(
        LocaleGuardResponseSchema.safeParse({ findings: [{ ...finding, type }] }).success,
      ).toBe(true);
    }
    expect(LocaleGuardResponseSchema.safeParse({ findings: [] }).success).toBe(true);
    for (const invalid of [
      { findings: [{ ...finding, type: 'unknown' }] },
      ...['static_tool', 'test_reproduced', 'runtime_verified'].map((evidenceLevel) => ({
        findings: [{ ...finding, evidenceLevel }],
      })),
      { findings: [{ ...finding, locale: ' ' }] },
      { findings: [{ ...finding, recommendation: '' }] },
      { findings: [{ ...finding, verdict: 'approve' }] },
      { findings: [], verdict: 'approve' },
      { findings: [], decision: 'approve' },
    ])
      expect(LocaleGuardResponseSchema.safeParse(invalid).success).toBe(false);
    expect(() => computeAgentDecision({ findings: [], verdict: 'approve' })).toThrow();
  });

  it('preserves the shared context as the prefix and rejects other inputs', () => {
    const context = 'ctr-shared-pr-context-v1\n{"diff":"example"}';
    const prompt = buildLocaleGuardPrompt(context);
    expect(prompt.startsWith(context)).toBe(true);
    expect(prompt.slice(context.length)).toContain('LocaleGuard');
    expect(() => buildLocaleGuardPrompt('invalid')).toThrow();
  });
});
