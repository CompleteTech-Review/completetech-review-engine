import { describe, expect, it } from 'vitest';
import { compareRetryJitterRegressions } from '../src/retry-jitter-regressions.js';

const policy = (patch: Record<string, unknown> = {}) => ({
  policyId: 'request-retry',
  repository: 'acme/service',
  revision: 'head123',
  path: 'src/retry.ts',
  line: 12,
  maxAttempts: 3,
  jitter: { enabled: true as const, strategy: 'full' as const },
  ...patch,
});

const inventory = (policies: ReturnType<typeof policy>[], complete = true) => ({
  complete,
  policies,
});

const compare = (base: ReturnType<typeof inventory>, head: ReturnType<typeof inventory>) =>
  compareRetryJitterRegressions({ base, head });

describe('retry jitter regressions', () => {
  it('surfaces enabled to disabled randomization with both revision coordinates', () => {
    const result = compare(
      inventory([policy({ revision: 'base123', path: 'src/retry.ts', line: 10 })]),
      inventory([policy({ jitter: { enabled: false }, line: 14 })]),
    );
    expect(result).toEqual({
      validatorVersion: '1.0.0',
      evidenceLevel: 'static_tool',
      diagnostics: [
        {
          status: 'jitter-disabled',
          policyId: 'request-retry',
          repository: 'acme/service',
          baseSource: { revision: 'base123', path: 'src/retry.ts', line: 10 },
          headSource: { revision: 'head123', path: 'src/retry.ts', line: 14 },
          baseJitter: { enabled: true, strategy: 'full' },
          headJitter: { enabled: false },
        },
      ],
    });
  });

  it('matches a retained policy moved between files and emits both locations', () => {
    const result = compare(
      inventory([policy({ revision: 'base123', path: 'src/old/retry.ts', line: 5 })]),
      inventory([
        policy({
          revision: 'head123',
          path: 'src/new/retry.ts',
          line: 42,
          jitter: { enabled: false },
        }),
      ]),
    );
    expect(result.diagnostics).toEqual([
      expect.objectContaining({
        status: 'jitter-disabled',
        baseSource: { revision: 'base123', path: 'src/old/retry.ts', line: 5 },
        headSource: { revision: 'head123', path: 'src/new/retry.ts', line: 42 },
      }),
    ]);
  });

  it('separates changes between enabled strategies from disabling jitter', () => {
    const result = compare(
      inventory([policy({ revision: 'base123', jitter: { enabled: true, strategy: 'full' } })]),
      inventory([policy({ jitter: { enabled: true, strategy: 'decorrelated' } })]),
    );
    expect(result.diagnostics).toEqual([
      expect.objectContaining({
        status: 'strategy-changed',
        baseJitter: { enabled: true, strategy: 'full' },
        headJitter: { enabled: true, strategy: 'decorrelated' },
      }),
    ]);
  });

  it('reports disabled to enabled separately from regressions', () => {
    const result = compare(
      inventory([policy({ revision: 'base123', jitter: { enabled: false } })]),
      inventory([policy({ jitter: { enabled: true, strategy: 'equal' } })]),
    );
    expect(result.diagnostics).toEqual([
      expect.objectContaining({
        status: 'jitter-enabled',
        baseJitter: { enabled: false },
        headJitter: { enabled: true, strategy: 'equal' },
      }),
    ]);
  });

  it('produces no diagnostic for unchanged enabled or disabled strategies', () => {
    expect(
      compare(
        inventory([policy({ revision: 'base123', jitter: { enabled: true, strategy: 'equal' } })]),
        inventory([policy({ jitter: { enabled: true, strategy: 'equal' } })]),
      ).diagnostics,
    ).toEqual([]);
    expect(
      compare(
        inventory([policy({ revision: 'base123', jitter: { enabled: false } })]),
        inventory([policy({ jitter: { enabled: false } })]),
      ).diagnostics,
    ).toEqual([]);
  });

  it('ignores single-attempt policies and non-retained policies', () => {
    expect(
      compare(
        inventory([policy({ revision: 'base123', maxAttempts: 1 })]),
        inventory([policy({ maxAttempts: 1, jitter: { enabled: false } })]),
      ).diagnostics,
    ).toEqual([]);
    expect(
      compare(
        inventory([policy({ revision: 'base123', maxAttempts: 1 })]),
        inventory([policy({ maxAttempts: 3, jitter: { enabled: false } })]),
      ).diagnostics,
    ).toEqual([]);
    expect(
      compare(
        inventory([policy({ revision: 'base123', policyId: 'removed-policy' })]),
        inventory([policy({ policyId: 'added-policy', jitter: { enabled: false } })]),
      ).diagnostics,
    ).toEqual([]);
  });

  it('supports unbounded retries when comparing jitter changes', () => {
    const result = compare(
      inventory([policy({ revision: 'base123', maxAttempts: null })]),
      inventory([policy({ maxAttempts: null, jitter: { enabled: false } })]),
    );
    expect(result.diagnostics).toEqual([
      expect.objectContaining({
        status: 'jitter-disabled',
      }),
    ]);
  });

  it('separates absent settings, missing attempt counts and incomplete inventories', () => {
    expect(
      compare(
        inventory([policy({ revision: 'base123', jitter: undefined })]),
        inventory([policy({ jitter: { enabled: false } })]),
      ).diagnostics,
    ).toEqual([
      expect.objectContaining({
        status: 'inconclusive',
        reason: 'missing-setting',
        headJitter: { enabled: false },
      }),
    ]);
    expect(
      compare(
        inventory([policy({ revision: 'base123' })]),
        inventory([policy({ jitter: undefined })]),
      ).diagnostics,
    ).toEqual([
      expect.objectContaining({
        status: 'inconclusive',
        reason: 'missing-setting',
        baseJitter: { enabled: true, strategy: 'full' },
      }),
    ]);
    expect(
      compare(
        inventory([policy({ revision: 'base123', maxAttempts: undefined })]),
        inventory([policy({ jitter: { enabled: false } })]),
      ).diagnostics,
    ).toEqual([
      expect.objectContaining({
        status: 'inconclusive',
        reason: 'missing-attempt-count',
      }),
    ]);
    expect(
      compare(
        inventory([policy({ revision: 'base123' })], false),
        inventory([policy({ jitter: { enabled: false } })]),
      ).diagnostics,
    ).toEqual([
      expect.objectContaining({
        status: 'inconclusive',
        reason: 'incomplete-inventory',
      }),
    ]);
  });

  it('reports conflicting records for the same policy identity as inconclusive', () => {
    const baseConflict = compare(
      inventory([
        policy({ revision: 'base123', line: 20, jitter: { enabled: false } }),
        policy({ revision: 'base123', line: 10, jitter: { enabled: true, strategy: 'full' } }),
      ]),
      inventory([policy({ jitter: { enabled: false } })]),
    );
    expect(baseConflict.diagnostics).toEqual([
      expect.objectContaining({
        status: 'inconclusive',
        reason: 'conflicting-records',
        baseSource: { revision: 'base123', path: 'src/retry.ts', line: 10 },
        headSource: { revision: 'head123', path: 'src/retry.ts', line: 12 },
      }),
    ]);

    const headConflict = compare(
      inventory([policy({ revision: 'base123' })]),
      inventory([
        policy({ line: 12, jitter: { enabled: true, strategy: 'full' } }),
        policy({ line: 30, jitter: { enabled: true, strategy: 'equal' } }),
      ]),
    );
    expect(headConflict.diagnostics).toEqual([
      expect.objectContaining({
        status: 'inconclusive',
        reason: 'conflicting-records',
      }),
    ]);
  });

  it('does not match policy IDs across different repositories', () => {
    expect(
      compare(
        inventory([policy({ revision: 'base123', repository: 'acme/one' })]),
        inventory([policy({ repository: 'acme/two', jitter: { enabled: false } })]),
      ).diagnostics,
    ).toEqual([]);
  });

  it('rejects malformed and excessive normalized inputs', () => {
    expect(() => compare(inventory([policy({ maxAttempts: 0 })]), inventory([policy()]))).toThrow(
      'invalid normalized input',
    );
    expect(() =>
      compare(inventory([policy({ jitter: { enabled: false, strategy: 'full' } })]), inventory([])),
    ).toThrow('invalid normalized input');
    expect(() =>
      compare(
        inventory([policy({ jitter: { enabled: true, strategy: 'unknown' } })]),
        inventory([]),
      ),
    ).toThrow('invalid normalized input');
    expect(() => compare(inventory([policy({ path: '../escape.ts' })]), inventory([]))).toThrow(
      'invalid normalized input',
    );
    expect(() => compare(inventory(Array(1001).fill(policy())), inventory([]))).toThrow(
      'invalid normalized input',
    );
  });

  it('is deterministic across input order, does not mutate inputs and caps evidence at static_tool', () => {
    const base = inventory([
      policy({ revision: 'base123', policyId: 'b-policy' }),
      policy({ revision: 'base123', policyId: 'a-policy' }),
    ]);
    const head = inventory([
      policy({ policyId: 'a-policy', jitter: { enabled: false } }),
      policy({ policyId: 'b-policy', jitter: { enabled: true, strategy: 'decorrelated' } }),
    ]);
    const before = structuredClone({ base, head });
    const first = compare(base, head);
    const second = compare(
      inventory([...base.policies].reverse()),
      inventory([...head.policies].reverse()),
    );
    expect(first).toEqual(second);
    expect(first.diagnostics.map((d) => d.policyId)).toEqual(['a-policy', 'b-policy']);
    expect({ base, head }).toEqual(before);
    expect(first.evidenceLevel).toBe('static_tool');
  });
});
