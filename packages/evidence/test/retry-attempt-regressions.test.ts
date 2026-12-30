import { describe, expect, it } from 'vitest';
import { compareRetryAttemptRegressions } from '../src/retry-attempt-regressions.js';

const policy = (patch: Record<string, unknown> = {}) => ({
  policyId: 'request-retry',
  repository: 'acme/service',
  revision: 'head123',
  path: 'src/retry.ts',
  line: 12,
  maxAttempts: 3,
  ...patch,
});
const inventory = (policies: ReturnType<typeof policy>[], complete = true) => ({
  complete,
  policies,
});
const compare = (
  base: ReturnType<typeof inventory>,
  head: ReturnType<typeof inventory>,
  attemptLimit = 3,
) => compareRetryAttemptRegressions({ base, head, attemptLimit });

describe('retry attempt regressions', () => {
  it('uses total attempts including the first and treats the threshold as allowed', () => {
    expect(
      compare(inventory([policy()]), inventory([policy({ maxAttempts: 4 })])).diagnostics,
    ).toEqual([
      expect.objectContaining({ status: 'increased', baseMaxAttempts: 3, headMaxAttempts: 4 }),
    ]);
    expect(
      compare(inventory([policy({ maxAttempts: 2 })]), inventory([policy()])).diagnostics,
    ).toEqual([]);
  });

  it('detects explicit unbounded attempts and a new over-limit policy', () => {
    const result = compare(
      inventory([policy({ maxAttempts: 2 })]),
      inventory([policy({ maxAttempts: null })]),
    );
    expect(result.diagnostics[0]).toMatchObject({
      status: 'unbounded',
      baseMaxAttempts: 2,
      headMaxAttempts: null,
    });
    expect(
      compare(inventory([]), inventory([policy({ maxAttempts: 4 })])).diagnostics[0],
    ).toMatchObject({ status: 'new-policy' });
    expect(compare(inventory([]), inventory([policy({ maxAttempts: 3 })])).diagnostics).toEqual([]);
  });

  it('reports recovery and suppresses violations already present at base', () => {
    expect(
      compare(inventory([policy({ maxAttempts: null })]), inventory([policy({ maxAttempts: 2 })]))
        .diagnostics[0],
    ).toMatchObject({ status: 'recovered' });
    expect(
      compare(inventory([policy({ maxAttempts: 5 })]), inventory([policy({ maxAttempts: null })]))
        .diagnostics,
    ).toEqual([]);
    expect(
      compare(inventory([policy({ maxAttempts: 5 })]), inventory([policy({ maxAttempts: 6 })]))
        .diagnostics,
    ).toEqual([]);
  });

  it('matches stable identity across moved source locations and emits current coordinates', () => {
    const result = compare(
      inventory([policy({ revision: 'base123', path: 'old.ts', line: 2, maxAttempts: 2 })]),
      inventory([policy({ path: 'new.ts', line: 20, maxAttempts: 4 })]),
    );
    expect(result.diagnostics[0]).toMatchObject({
      status: 'increased',
      source: { revision: 'head123', path: 'new.ts', line: 20 },
    });
  });

  it('keeps missing observations distinct from explicit null and incomplete inventories', () => {
    expect(
      compare(
        inventory([policy({ maxAttempts: 2 })]),
        inventory([policy({ maxAttempts: undefined })]),
      ).diagnostics[0],
    ).toMatchObject({ status: 'inconclusive' });
    expect(
      compare(inventory([policy({ maxAttempts: 2 })]), inventory([policy({ maxAttempts: null })]))
        .diagnostics[0],
    ).toMatchObject({ status: 'unbounded' });
    expect(
      compare(
        inventory([policy({ maxAttempts: 2 })], false),
        inventory([policy({ maxAttempts: 4 })]),
      ).diagnostics[0],
    ).toMatchObject({ status: 'inconclusive' });
    expect(
      compare(inventory([]), inventory([policy({ maxAttempts: 4 })], false)).diagnostics[0],
    ).toMatchObject({ status: 'inconclusive' });
  });

  it('does not match policy IDs across repository identities', () => {
    const base = inventory([policy({ repository: 'acme/one', maxAttempts: 2 })]);
    const head = inventory([policy({ repository: 'acme/two', maxAttempts: 4 })]);
    expect(compare(base, head).diagnostics[0]).toMatchObject({
      status: 'new-policy',
      repository: 'acme/two',
    });
  });

  it('rejects malformed, duplicate and excessive normalized inputs', () => {
    expect(() => compare(inventory([policy({ maxAttempts: 0 })]), inventory([]))).toThrow(
      'invalid normalized input',
    );
    expect(() => compare(inventory([policy(), policy()]), inventory([]))).toThrow(
      'invalid normalized input',
    );
    expect(() => compare(inventory(Array(1001).fill(policy())), inventory([]))).toThrow(
      'invalid normalized input',
    );
    expect(() => compare(inventory([]), inventory([]), 0)).toThrow('invalid normalized input');
  });

  it('is deterministic, does not mutate inputs and carries the static evidence ceiling', () => {
    const base = inventory([policy({ maxAttempts: 2 })]);
    const head = inventory([policy({ maxAttempts: 4 })]);
    const before = structuredClone({ base, head });
    const result = compare(base, head);
    expect(compare(base, head)).toEqual(result);
    expect({ base, head }).toEqual(before);
    expect(result.evidenceLevel).toBe('static_tool');
  });
});
