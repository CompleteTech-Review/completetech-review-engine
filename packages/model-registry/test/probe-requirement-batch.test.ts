import { describe, expect, it } from 'vitest';
import {
  validateProbeRequirementBatch,
  type ProbeRequirementBatchInput,
} from '../src/probe-requirement-batch.js';

const target = {
  modelId: 'model-a',
  modelVersion: 2,
  connectionId: 'connection-a',
  connectionVersion: 5,
} as const;
const input = (): ProbeRequirementBatchInput => ({
  tenantId: '00000000-0000-4000-8000-000000000001',
  requirements: [
    {
      alias: 'primary',
      capabilities: [],
      requiredProbeCapabilities: ['structuredOutput', 'toolCalls', 'context'],
      requiredContextTokens: 8192,
    },
  ],
  snapshot: [
    {
      alias: 'primary',
      model: target.modelId,
      capabilities: { streaming: true, structuredOutput: true },
      target,
    },
  ],
  observations: [
    {
      target,
      structuredOutput: { observed: true },
      toolCall: { completed: true, callId: 'call-a', resultCallId: 'call-a' },
      acceptedContextTokens: 8192,
    },
  ],
});
const withInput = (overrides: Partial<ProbeRequirementBatchInput>): ProbeRequirementBatchInput => ({
  ...input(),
  ...overrides,
});

describe('validateProbeRequirementBatch', () => {
  it('accepts exact context limit and returns bounded route-specific checks', () => {
    expect(validateProbeRequirementBatch(input())).toMatchObject({
      satisfied: true,
      routes: [
        {
          alias: 'primary',
          model: 'model-a',
          checks: [
            { capability: 'structuredOutput', status: 'verified' },
            { capability: 'toolCalls', status: 'verified' },
            { capability: 'context', status: 'verified' },
          ],
        },
      ],
    });
  });

  it('rejects a context measurement below the exact requested limit', () => {
    const value = withInput({
      observations: [{ ...input().observations[0]!, acceptedContextTokens: 8191 }],
    });
    expect(validateProbeRequirementBatch(value).routes[0]?.checks[2]).toEqual({
      capability: 'context',
      status: 'insufficient',
    });
  });

  it('does not pair one successful tool call with another call result', () => {
    const value = withInput({
      observations: [
        {
          ...input().observations[0]!,
          toolCall: { completed: true, callId: 'call-a', resultCallId: 'call-b' },
        },
      ],
    });
    expect(validateProbeRequirementBatch(value).routes[0]?.checks[1]).toEqual({
      capability: 'toolCalls',
      status: 'insufficient',
    });
  });

  it('treats duplicate observations as ambiguous instead of pooling partial success', () => {
    const value = withInput({
      observations: [
        { target, structuredOutput: { observed: true } },
        {
          target,
          toolCall: { completed: true, callId: 'c', resultCallId: 'c' },
          acceptedContextTokens: 8192,
        },
      ],
    });
    expect(validateProbeRequirementBatch(value)).toMatchObject({
      satisfied: false,
      routes: [
        {
          checks: [
            { capability: 'structuredOutput', status: 'missing' },
            { capability: 'toolCalls', status: 'missing' },
            { capability: 'context', status: 'missing' },
          ],
        },
      ],
    });
  });

  it('requires the exact pinned model and connection revisions', () => {
    const value = withInput({
      observations: [{ ...input().observations[0]!, target: { ...target, connectionVersion: 4 } }],
    });
    expect(
      validateProbeRequirementBatch(value).routes[0]?.checks.every(
        (check) => check.status === 'missing',
      ),
    ).toBe(true);
  });

  it('keeps routes independent when aliases share a route but have different requirements', () => {
    const routeB = { ...target, modelId: 'model-a' };
    const base = input();
    const value = withInput({
      requirements: [
        { alias: 'primary', capabilities: [], requiredProbeCapabilities: ['structuredOutput'] },
        { alias: 'secondary', capabilities: [], requiredProbeCapabilities: ['toolCalls'] },
      ],
      snapshot: [
        { ...base.snapshot[0]!, target: routeB },
        { ...base.snapshot[0]!, alias: 'secondary', target: routeB },
      ],
      observations: [{ target: routeB, structuredOutput: { observed: true } }],
    });
    expect(
      validateProbeRequirementBatch(value).routes.map((route) => route.checks[0]?.status),
    ).toEqual(['verified', 'missing']);
  });

  it('reports a missing route and fails the complete configuration when any route fails', () => {
    const base = input();
    const value = withInput({
      requirements: [
        { alias: 'primary', capabilities: [], requiredProbeCapabilities: ['structuredOutput'] },
        { alias: 'secondary', capabilities: [], requiredProbeCapabilities: ['toolCalls'] },
      ],
      snapshot: [
        ...base.snapshot,
        {
          ...base.snapshot[0]!,
          alias: 'secondary',
          model: 'model-b',
          target: { ...target, modelId: 'model-b', modelVersion: 1 },
        },
      ],
      observations: [{ target, structuredOutput: { observed: true } }],
    });
    expect(validateProbeRequirementBatch(value)).toMatchObject({
      satisfied: false,
      routes: [{ checks: [{ status: 'verified' }] }, { checks: [{ status: 'missing' }] }],
    });
  });
});
