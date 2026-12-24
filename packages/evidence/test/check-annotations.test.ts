import { describe, expect, it } from 'vitest';
import { NormalizationError } from '../src/sarif.js';
import { normalizeCheckAnnotations } from '../src/check-annotations.js';

const provenance = {
  toolName: 'synthetic-check',
  toolVersion: '1',
  tier: 0 as const,
  appId: 12,
  checkRunId: 34,
};
const annotation = {
  path: 'src/example.ts',
  start_line: 2,
  end_line: 3,
  annotation_level: 'warning',
  message: 'Example diagnostic',
};

describe('check annotations', () => {
  it('normalizes attribution and never makes uncorrelated annotations countable', () => {
    const output = normalizeCheckAnnotations([annotation], provenance);
    expect(output.checkRun).toEqual({ appId: 12, checkRunId: 34 });
    expect(output.countable).toBe(false);
    expect(output.evidence.results).toEqual([
      {
        ruleId: 'check-run-annotation',
        message: 'Example diagnostic',
        severity: 'medium',
        path: 'src/example.ts',
        startLine: 2,
        endLine: 3,
      },
    ]);
  });
  it.each(['notice', 'warning', 'failure'])('accepts %s', (annotation_level) => {
    expect(
      normalizeCheckAnnotations([{ ...annotation, annotation_level }], provenance).evidence.results,
    ).toHaveLength(1);
  });
  it.each([
    { ...annotation, path: '../outside' },
    { ...annotation, end_line: 1 },
    { ...annotation, annotation_level: 'other' },
  ])('rejects invalid metadata', (item) => {
    expect(() => normalizeCheckAnnotations([item], provenance)).toThrow();
  });
  it('requires trusted identity and rejects excessive batches', () => {
    expect(() => normalizeCheckAnnotations([], { ...provenance, appId: 0 })).toThrow();
    expect(() => normalizeCheckAnnotations(Array(2001).fill(annotation), provenance)).toThrow();
  });
  it('defaults an omitted end line to the start line', () => {
    const output = normalizeCheckAnnotations([{ ...annotation, end_line: undefined }], provenance);
    expect(output.evidence.results[0]).toMatchObject({ startLine: 2, endLine: 2 });
  });

  it('rejects malformed line numbers before serializing the annotation', () => {
    const cycle: { self?: unknown } = {};
    cycle.self = cycle;
    for (const invalid of [{ start_line: 2n }, { end_line: cycle }, { end_line: () => 3 }]) {
      expect(() => normalizeCheckAnnotations([{ ...annotation, ...invalid }], provenance)).toThrow(
        NormalizationError,
      );
    }
  });
});
