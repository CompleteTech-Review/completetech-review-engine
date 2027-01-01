import { checkProviderRequest } from '@ctr/core';
import { z } from 'zod';
import { describe, expect, it } from 'vitest';
import { runtimeCapacityContracts } from '../src/rubrics/runtime-capacity.js';

const context = 'ctr-shared-pr-context-v1\nΔ🚀 exact shared bytes\n';

const rows = {
  'perf-lens': {
    type: 'bottleneck-analysis',
    title: 'Repeated query on the request path',
    file: 'src/query.ts',
    explanation: 'The changed loop repeats the query for every record.',
    recommendation: 'Load the records in one query.',
    evidenceLevel: 'model_inferred',
  },
  'scale-architect': {
    type: 'capacity-bottleneck',
    title: 'Queue consumers cannot keep up',
    file: 'src/worker.ts',
    explanation: 'The configured concurrency caps throughput under load.',
    recommendation: 'Make consumer capacity configurable and measure it.',
    evidenceLevel: 'model_inferred',
  },
  'platform-scout': {
    type: 'unsupported-api',
    title: 'API is unavailable in older runtimes',
    file: 'src/platform.ts',
    environment: 'Supported runtime versions',
    explanation: 'The API is used without checking the supported runtime.',
    recommendation: 'Add a guard or documented fallback.',
    evidenceLevel: 'model_inferred',
  },
} as const;

describe('runtime capacity contracts', () => {
  it('keeps each Unicode context prefix unchanged and returns only its prompt suffix', () => {
    expect(runtimeCapacityContracts['perf-lens'].suffix(context)).toMatch(/^\n\nPerfLens/);
    expect(runtimeCapacityContracts['scale-architect'].suffix(context)).toMatch(
      /^\n\nScaleArchitect/,
    );
    expect(runtimeCapacityContracts['platform-scout'].suffix(context)).toMatch(
      /^\n\nPlatformScout/,
    );
    expect(() => runtimeCapacityContracts['perf-lens'].suffix('untrusted context')).toThrow();
  });

  it('uses the rubric references declared by the specialists', () => {
    expect(runtimeCapacityContracts['perf-lens'].rubricRef).toEqual({
      key: 'perf-lens-review-rubric',
      version: '0.1.0',
    });
    expect(runtimeCapacityContracts['scale-architect'].rubricRef.key).toBe(
      'scale-architect-review-rubric',
    );
    expect(runtimeCapacityContracts['platform-scout'].rubricRef.key).toBe(
      'platform-scout-review-rubric',
    );
  });

  it('compiles each declarative wire shape through the provider request checker', () => {
    for (const [agent, contract] of Object.entries(runtimeCapacityContracts)) {
      const schema = z.object({
        findings: z.array(
          z.object({
            ...contract.fields,
            title: z.string(),
            file: z.string(),
            line: z.number().optional(),
            evidenceLevel: z.literal('model_inferred'),
          }),
        ),
      });
      expect(() =>
        checkProviderRequest(
          'mock',
          { streaming: true, structuredOutput: true },
          {
            model: 'mock',
            messages: [{ role: 'user', content: context + contract.suffix(context) }],
            maxOutputTokens: 100,
            structuredOutput: { name: `${agent}_findings_v1`, schema },
          },
          'invoke',
        ),
      ).not.toThrow();
    }
  });

  it('parses complete specialist arrays and requires PlatformScout environment context', () => {
    expect(runtimeCapacityContracts['perf-lens'].parse([rows['perf-lens']])).toEqual([
      rows['perf-lens'],
    ]);
    expect(runtimeCapacityContracts['scale-architect'].parse([rows['scale-architect']])).toEqual([
      rows['scale-architect'],
    ]);
    expect(runtimeCapacityContracts['platform-scout'].parse([rows['platform-scout']])).toEqual([
      rows['platform-scout'],
    ]);
    const { environment: _environment, ...withoutEnvironment } = rows['platform-scout'];
    expect(() => runtimeCapacityContracts['platform-scout'].parse([withoutEnvironment])).toThrow();
  });

  it('rejects unsupported finding types, false benchmark claims, verdicts and oversized arrays', () => {
    const perf = runtimeCapacityContracts['perf-lens'];
    expect(() => perf.parse([{ ...rows['perf-lens'], type: 'capacity-concern' }])).toThrow();
    expect(() =>
      perf.parse([{ ...rows['perf-lens'], evidenceLevel: 'runtime_verified' }]),
    ).toThrow();
    expect(() => perf.parse([{ ...rows['perf-lens'], verdict: 'approve' }])).toThrow();
    expect(() => perf.parse(Array.from({ length: 101 }, () => rows['perf-lens']))).toThrow();

    const scale = runtimeCapacityContracts['scale-architect'];
    expect(() =>
      scale.parse([{ ...rows['scale-architect'], type: 'bottleneck-analysis' }]),
    ).toThrow();
    expect(() =>
      scale.parse([{ ...rows['scale-architect'], evidenceLevel: 'runtime_verified' }]),
    ).toThrow();
    expect(() => scale.parse(Array.from({ length: 101 }, () => rows['scale-architect']))).toThrow();

    const platform = runtimeCapacityContracts['platform-scout'];
    expect(() =>
      platform.parse([{ ...rows['platform-scout'], type: 'capacity-concern' }]),
    ).toThrow();
    expect(() =>
      platform.parse([{ ...rows['platform-scout'], evidenceLevel: 'runtime_verified' }]),
    ).toThrow();
    expect(() =>
      platform.parse(Array.from({ length: 101 }, () => rows['platform-scout'])),
    ).toThrow();
  });
});
