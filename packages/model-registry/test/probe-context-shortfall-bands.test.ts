import { describe, expect, it } from 'vitest';
import {
  buildProbeContextShortfallBands,
  type ProbeContextShortfallBands,
} from '../src/probe-context-shortfall-bands.js';
import {
  validateProbeRequirementBatch,
  type ProbeRequirementBatchInput,
} from '../src/probe-requirement-batch.js';
import type { ProbeRequirementTarget } from '../src/probe-requirements.js';

const tenantId = '00000000-0000-4000-8000-000000000001';
const targetA = {
  modelId: 'model-a',
  modelVersion: 1,
  connectionId: 'connection-a',
  connectionVersion: 1,
} as const;

function makeInput(
  rows: readonly { alias: string; target?: ProbeRequirementTarget; tokens: number }[],
  observations: ProbeRequirementBatchInput['observations'],
): ProbeRequirementBatchInput {
  return {
    tenantId,
    requirements: rows.map(({ alias, tokens }) => ({
      alias,
      capabilities: [],
      requiredProbeCapabilities: ['context'],
      requiredContextTokens: tokens,
    })),
    snapshot: rows.map(({ alias, target = targetA }) => ({
      alias,
      model: target.modelId,
      capabilities: { streaming: true, structuredOutput: true },
      target,
    })),
    observations,
  };
}

function expectDeeplyFrozen(value: unknown): void {
  if (typeof value !== 'object' || value === null) return;
  expect(Object.isFrozen(value)).toBe(true);
  for (const child of Object.values(value)) expectDeeplyFrozen(child);
}

describe('buildProbeContextShortfallBands', () => {
  it('groups equal thresholds, sorts bands, and counts exact-capacity requirements as verified', () => {
    const input = makeInput(
      [
        { alias: 'large', tokens: 16384 },
        { alias: 'same-b', tokens: 8192 },
        { alias: 'same-a', tokens: 8192 },
      ],
      [{ target: targetA, acceptedContextTokens: 8192 }],
    );

    const result = buildProbeContextShortfallBands(input);

    expect(result.targets[0]?.bands).toEqual([
      {
        requestedContextTokens: 8192,
        aliases: ['same-a', 'same-b'],
        verifiedAliases: ['same-a', 'same-b'],
        missingAliases: [],
        insufficientAliases: [],
      },
      {
        requestedContextTokens: 16384,
        aliases: ['large'],
        verifiedAliases: [],
        missingAliases: [],
        insufficientAliases: ['large'],
      },
    ]);
    expect(result.satisfied).toBe(false);
    expect(result.validation).toEqual(validateProbeRequirementBatch(input));
    expectDeeplyFrozen(result);
  });

  it('keeps model and connection revisions in separate target groups', () => {
    const targetB = { ...targetA, modelVersion: 2, connectionVersion: 2 };
    const input = makeInput(
      [
        { alias: 'revision-two', target: targetB, tokens: 8192 },
        { alias: 'revision-one', tokens: 8192 },
      ],
      [
        { target: targetA, acceptedContextTokens: 8192 },
        { target: targetB, acceptedContextTokens: 4096 },
      ],
    );

    expect(buildProbeContextShortfallBands(input).targets).toEqual([
      {
        target: targetA,
        bands: [
          {
            requestedContextTokens: 8192,
            aliases: ['revision-one'],
            verifiedAliases: ['revision-one'],
            missingAliases: [],
            insufficientAliases: [],
          },
        ],
      },
      {
        target: targetB,
        bands: [
          {
            requestedContextTokens: 8192,
            aliases: ['revision-two'],
            verifiedAliases: [],
            missingAliases: [],
            insufficientAliases: ['revision-two'],
          },
        ],
      },
    ]);
  });

  it('distinguishes missing evidence from observed insufficient capacity', () => {
    const missingTarget = { ...targetA, connectionVersion: 2 };
    const input = makeInput(
      [
        { alias: 'absent', target: missingTarget, tokens: 4096 },
        { alias: 'below-limit', tokens: 8192 },
      ],
      [{ target: targetA, acceptedContextTokens: 4096 }],
    );

    const result = buildProbeContextShortfallBands(input);
    expect(result.targets.find(({ target }) => target.connectionVersion === 2)?.bands).toEqual([
      {
        requestedContextTokens: 4096,
        aliases: ['absent'],
        verifiedAliases: [],
        missingAliases: ['absent'],
        insufficientAliases: [],
      },
    ]);
    expect(result.targets.find(({ target }) => target.connectionVersion === 1)?.bands).toEqual([
      {
        requestedContextTokens: 8192,
        aliases: ['below-limit'],
        verifiedAliases: [],
        missingAliases: [],
        insufficientAliases: ['below-limit'],
      },
    ]);
  });

  it('preserves contradictory duplicate evidence as missing and reports other outstanding checks', () => {
    const input: ProbeRequirementBatchInput = {
      ...makeInput(
        [{ alias: 'primary', tokens: 8192 }],
        [
          { target: targetA, acceptedContextTokens: 16384 },
          { target: targetA, acceptedContextTokens: 4096 },
        ],
      ),
      requirements: [
        {
          alias: 'primary',
          capabilities: [],
          requiredProbeCapabilities: ['context', 'structuredOutput', 'toolCalls'],
          requiredContextTokens: 8192,
        },
      ],
      observations: [
        {
          target: targetA,
          acceptedContextTokens: 16384,
          structuredOutput: { observed: false },
          toolCall: { completed: true, callId: 'call-a', resultCallId: 'call-b' },
        },
        { target: targetA, acceptedContextTokens: 4096 },
      ],
    };

    const result: ProbeContextShortfallBands = buildProbeContextShortfallBands(input);

    expect(result.targets[0]?.bands[0]).toMatchObject({
      missingAliases: ['primary'],
      verifiedAliases: [],
      insufficientAliases: [],
    });
    expect(result.outstandingChecks).toEqual([
      { alias: 'primary', capability: 'structuredOutput', status: 'missing' },
      { alias: 'primary', capability: 'toolCalls', status: 'missing' },
    ]);
    expect(result.satisfied).toBe(false);
    expect(result.validation).toEqual(validateProbeRequirementBatch(input));
  });

  it('retains insufficient structured output and tool-call checks beside a verified context band', () => {
    const input: ProbeRequirementBatchInput = {
      ...makeInput([{ alias: 'primary', tokens: 8192 }], []),
      requirements: [
        {
          alias: 'primary',
          capabilities: [],
          requiredProbeCapabilities: ['context', 'structuredOutput', 'toolCalls'],
          requiredContextTokens: 8192,
        },
      ],
      observations: [
        {
          target: targetA,
          acceptedContextTokens: 8192,
          structuredOutput: { observed: false },
          toolCall: { completed: true, callId: 'call-a', resultCallId: 'call-b' },
        },
      ],
    };

    const result = buildProbeContextShortfallBands(input);

    expect(result.targets[0]?.bands[0]?.verifiedAliases).toEqual(['primary']);
    expect(result.outstandingChecks).toEqual([
      { alias: 'primary', capability: 'structuredOutput', status: 'insufficient' },
      { alias: 'primary', capability: 'toolCalls', status: 'insufficient' },
    ]);
    expect(result.satisfied).toBe(false);
    expect(result.validation.satisfied).toBe(false);
  });
});
