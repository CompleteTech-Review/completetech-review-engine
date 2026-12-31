import { describe, expect, it } from 'vitest';
import { checkProviderRequest } from '@ctr/core';
import type { z } from 'zod';
import { releaseOperationsContracts } from '../src/rubrics/release-operations.js';

const headSha = 'a'.repeat(40);
const context = 'ctr-shared-pr-context-v1\nΔ rollout notes — unchanged 🛰️';
const base = {
  id: 'finding-1',
  fingerprint: 'fingerprint-1',
  title: 'Synthetic issue',
  body: 'The changed behavior has an operational impact.',
  severity: 'medium' as const,
  evidenceLevel: 'model_inferred' as const,
  confidence: 0.8,
  file: 'src/service.ts',
  status: 'open' as const,
  headSha,
};

const cases = [
  {
    agent: 'signal-watch',
    findingTypes: ['missing-telemetry', 'untraceable-error', 'inadequate-alert'],
    field: 'signal',
    value: 'checkout failure correlation',
    sample: {
      ...base,
      agentId: 'signal-watch',
      findingType: 'untraceable-error',
      signal: 'checkout failure correlation',
    },
  },
  {
    agent: 'release-guard',
    findingTypes: ['breaking-change', 'versioning-error', 'rollout-risk'],
    field: 'affectedSurface',
    value: 'public response schema',
    sample: {
      ...base,
      agentId: 'release-guard',
      findingType: 'breaking-change',
      affectedSurface: 'public response schema',
    },
  },
  {
    agent: 'recovery-guard',
    findingTypes: ['unrecoverable-backup', 'rpo-rto-gap', 'missing-recovery-procedure'],
    field: 'recoveryTarget',
    value: 'orders database',
    sample: {
      ...base,
      agentId: 'recovery-guard',
      findingType: 'rpo-rto-gap',
      recoveryTarget: 'orders database',
    },
  },
] as const;

describe('release operations rubric contracts', () => {
  it.each(cases)('$agent retains its rubric, prompt prefix and extra field', (testCase) => {
    const contract = releaseOperationsContracts[testCase.agent];
    expect(contract.rubricRef).toEqual({
      key: `${testCase.agent}-review-rubric`,
      version: '0.1.0',
    });
    const suffix = contract.suffix(context);
    expect(suffix.length).toBeGreaterThan(0);
    expect(suffix).toContain(
      testCase.agent === 'signal-watch'
        ? 'untraceable errors'
        : testCase.agent === 'release-guard'
          ? 'breaking-change'
          : 'rpo-rto-gap',
    );

    const messages = [
      { role: 'user' as const, content: context },
      { role: 'user' as const, content: suffix },
    ];
    expect(messages[0]?.content).toBe(context);
    const compiled = checkProviderRequest(
      'mock',
      { streaming: true, structuredOutput: true },
      {
        model: 'mock-model',
        messages,
        structuredOutput: {
          name: `${testCase.agent}-findings`,
          schema: contract.wire as z.ZodType<unknown>,
        },
      },
      'invoke',
    );
    expect(
      compiled?.schema.parse([
        { findingType: testCase.sample.findingType, [testCase.field]: testCase.value },
      ]),
    ).toEqual([{ findingType: testCase.sample.findingType, [testCase.field]: testCase.value }]);
    expect(contract.parse([testCase.sample])).toEqual([testCase.sample]);
  });

  it.each(cases)('$agent covers each actionable finding kind', (testCase) => {
    const contract = releaseOperationsContracts[testCase.agent];
    for (const findingType of testCase.findingTypes) {
      const row = { ...testCase.sample, findingType };
      expect(contract.parse([row])).toEqual([row]);
    }
  });

  it('rejects exchanged extensions and domain identities', () => {
    const signal = releaseOperationsContracts['signal-watch'];
    expect(() =>
      signal.parse([{ ...cases[0].sample, affectedSurface: 'wrong extension' }]),
    ).toThrow();
    expect(() => signal.parse([{ ...cases[0].sample, agentId: 'release-guard' }])).toThrow();
    expect(() =>
      releaseOperationsContracts['release-guard'].parse([
        { ...cases[1].sample, findingType: 'untraceable-error', signal: 'wrong extension' },
      ]),
    ).toThrow();
  });

  it('rejects whitespace-only targets, promoted evidence and fabricated restore claims', () => {
    const recovery = releaseOperationsContracts['recovery-guard'];
    expect(() => recovery.parse([{ ...cases[2].sample, recoveryTarget: ' \t\n ' }])).toThrow();
    expect(() =>
      recovery.parse([{ ...cases[2].sample, evidenceLevel: 'runtime_verified' }]),
    ).toThrow();
    expect(() => recovery.parse([{ ...cases[2].sample, restoreSucceeded: true }])).toThrow();
  });
});
