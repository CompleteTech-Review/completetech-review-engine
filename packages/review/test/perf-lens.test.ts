import { describe, expect, it } from 'vitest';
import {
  PerfLensResponseSchema,
  buildPerfLensPrompt,
  PERF_LENS_FINDING_TYPES,
} from '../src/perf-lens.js';

const finding = {
  type: 'performance-regression',
  title: 'Repeated work',
  file: 'src/example.ts',
  line: 2,
  explanation: 'The loop repeats a lookup.',
  recommendation: 'Reuse the lookup result.',
  evidenceLevel: 'model_inferred',
};

describe('PerfLens offline contract', () => {
  it('preserves whitespace in file paths and rejects an empty path', () => {
    for (const file of ['src/report.sql ', ' src/report.sql', ' ']) {
      const result = PerfLensResponseSchema.parse({ findings: [{ ...finding, file }] });
      expect(result.findings[0]?.file).toBe(file);
    }
    expect(PerfLensResponseSchema.safeParse({ findings: [{ ...finding, file: '' }] }).success).toBe(
      false,
    );
  });

  it('accepts each mapped output and rejects unsupported claims and verdicts', () => {
    for (const type of Object.keys(PERF_LENS_FINDING_TYPES)) {
      expect(PerfLensResponseSchema.safeParse({ findings: [{ ...finding, type }] }).success).toBe(
        true,
      );
    }
    for (const invalid of [
      { findings: [{ ...finding, type: 'unknown' }] },
      { findings: [{ ...finding, evidenceLevel: 'runtime_verified' }] },
      { findings: [{ ...finding, evidenceLevel: 'static_tool' }] },
      { findings: [{ ...finding, recommendation: '' }] },
      { findings: [{ ...finding, verdict: 'approve' }] },
      { findings: [], verdict: 'approve' },
    ])
      expect(PerfLensResponseSchema.safeParse(invalid).success).toBe(false);
  });

  it('places unchanged shared context before the specialist suffix', () => {
    const context = 'ctr-shared-pr-context-v1\n{"diff":"example"}';
    const prompt = buildPerfLensPrompt(context);
    expect(prompt.startsWith(context)).toBe(true);
    expect(prompt.slice(context.length)).toContain('PerfLens');
    expect(() => buildPerfLensPrompt('')).toThrow();
  });
});
