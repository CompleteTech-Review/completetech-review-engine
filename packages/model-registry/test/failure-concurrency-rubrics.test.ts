import { describe, expect, it } from 'vitest';
import { checkProviderRequest, type ProviderCapabilities } from '@ctr/core';
import { failureConcurrencyRubricContracts } from '../src/failure-concurrency.js';

const context = 'ctr-shared-pr-context-v1\nPR context: async service changes';
const capabilities: ProviderCapabilities = { streaming: false, structuredOutput: true };

function base(agentId: string, id: string) {
  return {
    id,
    fingerprint: `fingerprint-${id}`,
    agentId,
    title: 'Failure can prevent progress',
    body: 'The affected operation can remain unavailable.',
    severity: 'high',
    evidenceLevel: 'model_inferred',
    confidence: 0.8,
    file: 'src/worker.ts',
    status: 'open',
    headSha: 'a'.repeat(40),
  };
}

describe('failure concurrency rubric contracts', () => {
  it('keeps each turn on the exact same context prefix and distinguishes the requested reviews', () => {
    const resilience = failureConcurrencyRubricContracts['resilience-guard'];
    const race = failureConcurrencyRubricContracts['race-watch'];
    const retryTurn = [context, resilience.suffix(context)];
    const deadlockTurn = [context, race.suffix(context)];

    expect(retryTurn[0]).toBe(context);
    expect(deadlockTurn[0]).toBe(context);
    expect(retryTurn[1]).toContain('retry-storm');
    expect(retryTurn[1]).toContain('failureScenario');
    expect(retryTurn[1]).toContain('recommendation');
    expect(deadlockTurn[1]).toContain('deadlock');
    expect(deadlockTurn[1]).toContain('concurrencyEvidence');
  });

  it.each([
    [
      'resilience-guard',
      'retry-storm',
      {
        failureScenario: 'Retries multiply while the dependency is unavailable.',
        recommendation: 'Bound retries and add jittered backoff.',
      },
    ],
    [
      'race-watch',
      'deadlock',
      {
        concurrencyEvidence:
          'Worker A holds lock X and waits for Y while worker B holds Y and waits for X.',
      },
    ],
  ] as const)(
    '%s compiles its wire contract and parses a round trip',
    (agentId, findingType, extra) => {
      const contract = failureConcurrencyRubricContracts[agentId];
      const finding = { ...base(agentId, findingType), findingType, ...extra };
      const request = {
        model: 'test-model',
        messages: [{ role: 'user' as const, content: 'review' }],
        structuredOutput: { name: `${agentId}-findings`, schema: contract.wireSchema },
      };
      const checked = checkProviderRequest('test-provider', capabilities, request, 'invoke');
      expect(checked?.name).toBe(`${agentId}-findings`);
      const wire = checked?.schema.parse({ findings: [finding] }) as { findings: unknown[] };
      expect(contract.parse(wire.findings)).toEqual([contract.domainSchema.parse(finding)]);
    },
  );

  it('covers remaining finding kinds with their required evidence fields', () => {
    const resilience = failureConcurrencyRubricContracts['resilience-guard'];
    for (const [index, findingType] of ['unhandled-failure', 'missing-timeout'].entries()) {
      expect(
        resilience.parse([
          {
            ...base('resilience-guard', `resilience-${index}`),
            findingType,
            failureScenario: 'The operation can fail without a bounded deadline.',
            recommendation: 'Set a deadline and propagate timeout errors.',
          },
        ]),
      ).toHaveLength(1);
    }

    const race = failureConcurrencyRubricContracts['race-watch'];
    for (const [index, findingType] of [
      'race-condition',
      'ordering-risk',
      'unsafe-synchronization',
    ].entries()) {
      expect(
        race.parse([
          {
            ...base('race-watch', `race-${index}`),
            findingType,
            concurrencyEvidence:
              'Concurrent handlers can observe and update this state out of order.',
          },
        ]),
      ).toHaveLength(1);
    }
  });

  it('rejects overlong scenarios, whitespace evidence and invalid late rows atomically', () => {
    const resilience = failureConcurrencyRubricContracts['resilience-guard'];
    const valid = {
      ...base('resilience-guard', 'valid'),
      findingType: 'retry-storm',
      failureScenario: 'Nested retries amplify load.',
      recommendation: 'Bound retries.',
    };
    expect(() => resilience.parse([{ ...valid, failureScenario: 'x'.repeat(2001) }])).toThrow();
    expect(() =>
      failureConcurrencyRubricContracts['race-watch'].parse([
        {
          ...base('race-watch', 'blank-evidence'),
          findingType: 'deadlock',
          concurrencyEvidence: '   ',
        },
      ]),
    ).toThrow();
    expect(() =>
      resilience.parse([valid, { ...valid, id: 'late-invalid', verdict: 'approve' }]),
    ).toThrow();
  });

  it.each(['static_tool', 'test_reproduced', 'runtime_verified'] as const)(
    'rejects stronger model verdict level %s and unknown verdict fields',
    (evidenceLevel) => {
      const contract = failureConcurrencyRubricContracts['race-watch'];
      const row = {
        ...base('race-watch', 'too-strong'),
        findingType: 'deadlock',
        concurrencyEvidence: 'The lock dependencies form a cycle.',
        evidenceLevel,
      };
      expect(() => contract.parse([row])).toThrow();
      expect(() =>
        contract.parse([{ ...row, evidenceLevel: 'model_inferred', verdict: 'approve' }]),
      ).toThrow();
    },
  );
});
