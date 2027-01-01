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

const check = (
  observation: unknown,
  capability: 'structuredOutput' | 'toolCalls' | 'context' = 'structuredOutput',
) =>
  checkProbeRequirements({
    target,
    requiredCapabilities: [capability],
    ...(capability === 'context' ? { requiredContextTokens: 8192 } : {}),
    observation: observation as ProbeRequirementObservation,
  });

describe('probe observation validation', () => {
  it.each([
    ['truthy string', 'yes'],
    ['number', 1],
    ['boxed boolean', new Boolean(true)],
  ])('rejects structured observation impostor: %s', (_name, observed) => {
    const result = check({ target, structuredOutput: { observed } });
    expect(result.satisfied).toBe(false);
    expect(result.checks[0]?.status).toBe('insufficient');
  });

  it.each([
    ['truthy string', 'yes'],
    ['number', 1],
    ['boxed boolean', new Boolean(true)],
  ])('rejects tool completion impostor: %s', (_name, completed) => {
    const result = check(
      { target, toolCall: { completed, callId: 'call-1', resultCallId: 'call-1' } },
      'toolCalls',
    );
    expect(result.satisfied).toBe(false);
    expect(result.checks[0]?.status).toBe('insufficient');
  });

  it.each([0, -1, 1.5, Number.POSITIVE_INFINITY, Number.NaN, '8192', new Number(8192)])(
    'rejects malformed accepted context count %s',
    (acceptedContextTokens) => {
      const result = check({ target, acceptedContextTokens }, 'context');
      expect(result.satisfied).toBe(false);
      expect(result.checks[0]?.status).toBe('insufficient');
    },
  );

  it.each([
    ['', ''],
    ['   ', '   '],
    ['call-1', ' '],
    [' ', 'call-1'],
    ['call-1', 'call-2'],
  ])('rejects blank or mismatched call identifiers', (callId, resultCallId) => {
    const result = check(
      { target, toolCall: { completed: true, callId, resultCallId } },
      'toolCalls',
    );
    expect(result.satisfied).toBe(false);
    expect(result.checks[0]?.status).toBe('insufficient');
  });

  it('keeps missing evidence distinct from valid insufficient evidence', () => {
    const missing = check({ target });
    const insufficient = check({ target, structuredOutput: { observed: false } });
    expect(missing.checks[0]?.status).toBe('missing');
    expect(insufficient.checks[0]?.status).toBe('insufficient');
  });

  it('handles sparse requirements and succeeds exactly at the context threshold', () => {
    expect(check({ target, structuredOutput: { observed: true } }).satisfied).toBe(true);
    const result = check({ target, acceptedContextTokens: 8192 }, 'context');
    expect(result).toEqual({
      satisfied: true,
      checks: [{ capability: 'context', status: 'verified' }],
    });
  });

  it('binds every check to one snapshot of target revisions', () => {
    let reads = 0;
    const changingTarget = {
      ...target,
      get connectionVersion() {
        reads += 1;
        return reads === 1 ? 7 : 8;
      },
    };
    const result = checkProbeRequirements({
      target: changingTarget,
      requiredCapabilities: ['structuredOutput', 'toolCalls'],
      observation: {
        target,
        structuredOutput: { observed: true },
        toolCall: { completed: true, callId: 'call-1', resultCallId: 'call-1' },
      },
    });
    expect(result.satisfied).toBe(true);
    expect(reads).toBe(1);
  });

  it('uses a stable capability snapshot when the caller mutates its input', () => {
    const capabilities = ['structuredOutput', 'toolCalls'] as ('structuredOutput' | 'toolCalls')[];
    const input = {
      target,
      get requiredCapabilities() {
        capabilities.splice(0, capabilities.length, 'context' as never);
        return ['structuredOutput', 'toolCalls'] as const;
      },
      observation: {
        target,
        structuredOutput: { observed: true },
        toolCall: { completed: true, callId: 'call-1', resultCallId: 'call-1' },
      },
    };
    expect(checkProbeRequirements(input).checks.map(({ capability }) => capability)).toEqual([
      'structuredOutput',
      'toolCalls',
    ]);
  });

  it('never returns malformed raw arguments in diagnostics', () => {
    const secret = 'synthetic-private-argument';
    const result = check(
      {
        target,
        toolCall: {
          completed: 'yes',
          callId: secret,
          resultCallId: 'different',
          arguments: secret,
        },
      },
      'toolCalls',
    );
    expect(result.satisfied).toBe(false);
    expect(JSON.stringify(result)).not.toContain(secret);
  });
});
