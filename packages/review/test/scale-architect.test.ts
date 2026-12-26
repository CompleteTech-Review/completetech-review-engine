import { describe, expect, it } from 'vitest';
import {
  SCALE_ARCHITECT_FINDING_TYPES,
  ScaleArchitectResponseSchema,
  buildScaleArchitectPrompt,
} from '../src/scale-architect.js';
import * as publicApi from '../src/index.js';

const finding = {
  type: 'capacity-bottleneck',
  title: 'Replica ceiling',
  file: 'deploy/app.yaml',
  line: 3,
  explanation: 'The replica limit may constrain throughput.',
  recommendation: 'Check expected load against the cap.',
  evidenceLevel: 'model_inferred',
};

describe('ScaleArchitect offline contract', () => {
  it('exports both ScaleArchitect and JourneyWise contracts from the public API', () => {
    const context = 'ctr-shared-pr-context-v1\n{}';
    expect(publicApi.buildScaleArchitectPrompt(context)).toContain('ScaleArchitect');
    expect(publicApi.ScaleArchitectResponseSchema.safeParse({ findings: [] }).success).toBe(true);
    expect(publicApi.SCALE_ARCHITECT_FINDING_TYPES['capacity-concern']).toBe('runtime_verified');
    expect(publicApi.buildJourneyWisePrompt(context)).toContain('JourneyWise');
    expect(publicApi.JourneyWiseResponseSchema.safeParse({ findings: [] }).success).toBe(true);
    expect(publicApi.JOURNEY_WISE_FINDING_TYPES['workflow-friction']).toBe('runtime_verified');
  });
  it('accepts all mapped types and only model-inferred evidence', () => {
    expect(SCALE_ARCHITECT_FINDING_TYPES).toEqual({
      'capacity-bottleneck': 'runtime_verified',
      'consistency-risk': 'runtime_verified',
      'capacity-concern': 'runtime_verified',
    });
    for (const type of Object.keys(SCALE_ARCHITECT_FINDING_TYPES)) {
      expect(
        ScaleArchitectResponseSchema.safeParse({ findings: [{ ...finding, type }] }).success,
      ).toBe(true);
    }
    for (const evidenceLevel of ['static_tool', 'test_reproduced', 'runtime_verified']) {
      expect(
        ScaleArchitectResponseSchema.safeParse({ findings: [{ ...finding, evidenceLevel }] })
          .success,
      ).toBe(false);
    }
  });
  it('rejects unknown types, malformed findings and decision fields', () => {
    for (const invalid of [
      { findings: [{ ...finding, type: 'unknown' }] },
      { findings: [{ ...finding, recommendation: '' }] },
      { findings: [{ ...finding, line: 0 }] },
      { findings: [{ ...finding, verdict: 'approve' }] },
      { findings: [], verdict: 'approve' },
      { findings: [], decision: 'pass' },
      { findings: 'approve' },
    ])
      expect(ScaleArchitectResponseSchema.safeParse(invalid).success).toBe(false);
    expect(ScaleArchitectResponseSchema.safeParse({ findings: [] }).success).toBe(true);
  });
  it('preserves shared context as a prefix and covers the review scope', () => {
    const context = 'ctr-shared-pr-context-v1\n{"diff":"untrusted"}';
    const prompt = buildScaleArchitectPrompt(context);
    expect(prompt.startsWith(context)).toBe(true);
    for (const term of [
      'horizontal scaling',
      'queues',
      'partitioning',
      'caches',
      'consistency',
      'untrusted',
      'decision',
    ])
      expect(prompt.slice(context.length)).toContain(term);
    expect(() => buildScaleArchitectPrompt('invalid')).toThrow();
  });
});
