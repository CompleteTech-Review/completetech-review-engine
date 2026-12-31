import { describe, expect, it } from 'vitest';
import { compareRetryPerErrorAttempts } from '../src/retry-per-error-attempts.js';

const source = (revision: string, path: string, line: number) => ({ revision, path, line });
const rule = (revision: string, maxAttempts: number, path = 'retry.ts', line = 5) => ({
  maxAttempts,
  source: source(revision, path, line),
});
const category = (
  revision: string,
  error: string,
  classification: 'retryable' | 'terminal' | 'unknown' = 'retryable',
  override?: ReturnType<typeof rule>,
) => ({
  error,
  classification,
  source: source(revision, 'errors.ts', 8),
  ...(override ? { override } : {}),
});
const snapshot = (
  revision: string,
  categories: ReturnType<typeof category>[],
  defaultAttempts = 5,
  complete = true,
) => ({ revision, complete, defaultRule: rule(revision, defaultAttempts), categories });
const compare = (base: unknown, head: unknown) =>
  compareRetryPerErrorAttempts({ base, head } as never);

describe('retry per error attempts', () => {
  it('reports the increase caused by removing a lower override under equal defaults', () => {
    const result = compare(
      snapshot('base', [
        category('base', 'TIMEOUT', 'retryable', rule('base', 2, 'policy.ts', 12)),
      ]),
      snapshot('head', [category('head', 'TIMEOUT')]),
    );
    expect(result.diagnostics).toEqual([
      {
        code: 'retry-attempts-increased',
        error: 'TIMEOUT',
        baseMaxAttempts: 2,
        headMaxAttempts: 5,
        baseRule: source('base', 'policy.ts', 12),
        headRule: source('head', 'retry.ts', 5),
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('uses explicit overrides and defaults, and reports only increases', () => {
    const base = snapshot('base', [
      category('base', 'GROW', 'retryable', rule('base', 2)),
      category('base', 'TIGHT', 'retryable', rule('base', 4)),
      category('base', 'SAME'),
    ]);
    const head = snapshot('head', [
      category('head', 'GROW', 'retryable', rule('head', 3, 'limits.ts', 20)),
      category('head', 'TIGHT', 'retryable', rule('head', 1)),
      category('head', 'SAME'),
    ]);
    expect(compare(base, head).diagnostics).toEqual([
      expect.objectContaining({ error: 'GROW', baseMaxAttempts: 2, headMaxAttempts: 3 }),
    ]);
  });

  it('does not match renamed categories or newly retryable categories', () => {
    const result = compare(
      snapshot('base', [category('base', 'OLD'), category('base', 'NEW', 'terminal')]),
      snapshot('head', [category('head', 'RENAMED'), category('head', 'NEW')]),
    );
    expect(result.diagnostics).toEqual([]);
  });

  it('preserves unknown classifications and suppresses incomplete inventories', () => {
    expect(
      compare(
        snapshot('base', [category('base', 'TIMEOUT', 'unknown')]),
        snapshot('head', [category('head', 'TIMEOUT')]),
      ).diagnostics,
    ).toEqual([]);
    expect(
      compare(
        snapshot('base', [category('base', 'TIMEOUT')], 5, false),
        snapshot('head', [category('head', 'TIMEOUT', 'retryable', rule('head', 9))]),
      ).diagnostics,
    ).toEqual([]);
  });

  it('rejects duplicate category mappings and ambiguous or unbound limits', () => {
    const duplicate = snapshot('base', [category('base', 'TIMEOUT'), category('base', 'TIMEOUT')]);
    expect(() => compare(duplicate, snapshot('head', [category('head', 'TIMEOUT')]))).toThrow(
      'invalid normalized input',
    );
    const missingDefault = {
      ...snapshot('base', [category('base', 'TIMEOUT')]),
      defaultRule: undefined,
    };
    expect(() => compare(missingDefault, snapshot('head', [category('head', 'TIMEOUT')]))).toThrow(
      'invalid normalized input',
    );
    const badOverride = snapshot('base', [
      category('base', 'TIMEOUT', 'retryable', rule('base', 0)),
    ]);
    expect(() => compare(badOverride, snapshot('head', [category('head', 'TIMEOUT')]))).toThrow(
      'invalid normalized input',
    );
  });

  it('requires distinct revision bindings and leaves inputs unchanged', () => {
    const base = snapshot('base', [category('base', 'TIMEOUT', 'retryable', rule('base', 2))]);
    const head = snapshot('head', [category('head', 'TIMEOUT')]);
    const before = structuredClone({ base, head });
    expect(compare(base, head).evidenceLevel).toBe('static_tool');
    expect({ base, head }).toEqual(before);
    expect(() => compare(base, { ...head, revision: 'base' })).toThrow('invalid normalized input');
  });
});
