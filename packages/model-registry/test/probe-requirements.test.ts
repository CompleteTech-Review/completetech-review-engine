import { describe, expect, it } from 'vitest';
import {
  checkProbeRequirements,
  type ProbeRequirementObservation,
} from '../src/probe-requirements.js';

const target = {
  modelId: 'model-1',
  modelVersion: 3,
  connectionId: 'connection-1',
  connectionVersion: 7,
} as const;

const complete: ProbeRequirementObservation = {
  target,
  structuredOutput: { observed: true },
  toolCall: { completed: true, callId: 'synthetic-call-1', resultCallId: 'synthetic-call-1' },
  acceptedContextTokens: 8192,
};

describe('offline probe requirement checks', () => {
  it('reports a text-only receipt as missing tool and context evidence', () => {
    const result = checkProbeRequirements({
      target,
      requiredCapabilities: ['structuredOutput', 'toolCalls', 'context'],
      requiredContextTokens: 8192,
      observation: { target, structuredOutput: { observed: true } },
    });
    expect(result).toEqual({
      satisfied: false,
      checks: [
        { capability: 'structuredOutput', status: 'verified' },
        { capability: 'toolCalls', status: 'missing' },
        { capability: 'context', status: 'missing' },
      ],
    });
  });

  it('requires a completed tool result and matching call identity', () => {
    const requirements = { target, requiredCapabilities: ['toolCalls'] as const };
    expect(
      checkProbeRequirements({
        ...requirements,
        observation: {
          target,
          toolCall: { completed: false, callId: 'call-1', resultCallId: 'call-1' },
        },
      }).checks[0],
    ).toEqual({ capability: 'toolCalls', status: 'insufficient' });
    expect(
      checkProbeRequirements({
        ...requirements,
        observation: {
          target,
          toolCall: { completed: true, callId: 'call-1', resultCallId: 'call-2' },
        },
      }).checks[0],
    ).toEqual({ capability: 'toolCalls', status: 'insufficient' });
  });

  it('accepts measured context at the requested size and rejects a smaller measurement', () => {
    const input = {
      target,
      requiredCapabilities: ['context'] as const,
      requiredContextTokens: 8192,
    };
    expect(
      checkProbeRequirements({ ...input, observation: { target, acceptedContextTokens: 8192 } }),
    ).toMatchObject({
      satisfied: true,
      checks: [{ capability: 'context', status: 'verified' }],
    });
    expect(
      checkProbeRequirements({ ...input, observation: { target, acceptedContextTokens: 8191 } }),
    ).toMatchObject({
      satisfied: false,
      checks: [{ capability: 'context', status: 'insufficient' }],
    });
  });

  it('does not use an observation bound to another model or connection version', () => {
    const result = checkProbeRequirements({
      target,
      requiredCapabilities: ['structuredOutput', 'toolCalls', 'context'],
      requiredContextTokens: 8192,
      observation: { ...complete, target: { ...target, connectionVersion: 8 } },
    });
    expect(result.satisfied).toBe(false);
    expect(result.checks.map(({ status }) => status)).toEqual(['missing', 'missing', 'missing']);
  });

  it('returns only capability statuses and never fixture prompt or argument bodies', () => {
    const result = checkProbeRequirements({
      target,
      requiredCapabilities: ['toolCalls'],
      observation: {
        ...complete,
        prompt: 'private synthetic prompt',
        arguments: 'private synthetic arguments',
      } as ProbeRequirementObservation,
    });
    expect(JSON.stringify(result)).not.toContain('private synthetic');
    expect(result.satisfied).toBe(true);
  });
});
