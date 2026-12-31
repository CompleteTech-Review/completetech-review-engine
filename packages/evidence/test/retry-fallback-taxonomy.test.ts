import { describe, expect, it } from 'vitest';
import { diffRetryFallbackTaxonomy } from '../src/retry-fallback-taxonomy.js';

const source = (revision: string, path: string, line: number) => ({
  repository: 'repo',
  revision,
  path,
  line,
});
const policy = (revision: string, id: string, retryOn: string[], attempts = 3, line = 3) => ({
  id,
  source: source(revision, 'src/policies.ts', line),
  maxAttempts: attempts,
  backoff: { initialMs: 10, maxMs: 100 },
  retryOn,
});
const rule = (
  revision: string,
  error: string,
  policyId: string,
  path = 'src/rules.ts',
  line = 7,
) => ({
  error,
  policyId,
  source: source(revision, path, line),
});
const classification = (
  revision: string,
  kind: 'terminal' | 'retryable' | 'unknown' = 'terminal',
) => ({
  error: 'FATAL',
  kind,
  source: source(revision, 'src/errors.ts', 12),
});
const snapshot = (
  revision: string,
  options: {
    policies?: ReturnType<typeof policy>[];
    exactRules?: ReturnType<typeof rule>[];
    fallbackRules?: ReturnType<typeof rule>[];
    classifications?: ReturnType<typeof classification>[];
  } = {},
) => ({
  repository: 'repo',
  revision,
  complete: true as const,
  policies: options.policies ?? [policy(revision, 'default', ['FATAL'])],
  exactRules: options.exactRules ?? [],
  fallbackRules: options.fallbackRules ?? [rule(revision, 'FATAL', 'default')],
  classifications: options.classifications ?? [classification(revision)],
});
const diff = (before: ReturnType<typeof snapshot>, after: ReturnType<typeof snapshot>) =>
  diffRetryFallbackTaxonomy({ before, after });

describe('retry fallback taxonomy', () => {
  it('reports newly retryable terminal errors with rule, effective policy, and classification locations', () => {
    const result = diff(
      snapshot('base', { policies: [policy('base', 'default', [])] }),
      snapshot('head', {
        policies: [policy('head', 'default', ['FATAL'], 3, 20)],
        fallbackRules: [rule('head', 'FATAL', 'default', 'src/rules.ts', 30)],
      }),
    );
    expect(result.diagnostics).toEqual([
      {
        code: 'newly-retried-terminal',
        error: 'FATAL',
        policyId: 'default',
        sources: [
          source('head', 'src/rules.ts', 30),
          source('head', 'src/policies.ts', 20),
          source('head', 'src/errors.ts', 12),
        ],
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('uses exact matches ahead of fallback rules, including an exact exclusion', () => {
    const result = diff(
      snapshot('base'),
      snapshot('head', {
        exactRules: [rule('head', 'FATAL', 'excluded', 'src/exact.ts', 9)],
        policies: [policy('head', 'default', ['FATAL']), policy('head', 'excluded', [])],
      }),
    );
    expect(result.diagnostics).toEqual([]);
  });

  it('reports changed defaults and respects policies that allow only one attempt', () => {
    const before = snapshot('base', {
      policies: [policy('base', 'old', [])],
      fallbackRules: [rule('base', 'FATAL', 'old')],
    });
    const changed = snapshot('head', {
      policies: [policy('head', 'new', ['FATAL'])],
      fallbackRules: [rule('head', 'FATAL', 'new')],
    });
    expect(diff(before, changed).diagnostics[0]).toMatchObject({
      code: 'newly-retried-terminal',
      policyId: 'new',
    });
    const once = snapshot('head', {
      policies: [policy('head', 'new', ['FATAL'], 1)],
      fallbackRules: [rule('head', 'FATAL', 'new')],
    });
    expect(diff(before, once).diagnostics).toEqual([]);
  });

  it('keeps missing defaults, duplicate definitions, and unknown classifications inconclusive', () => {
    const before = snapshot('base');
    for (const after of [
      snapshot('head', { fallbackRules: [] }),
      snapshot('head', {
        fallbackRules: [
          rule('head', 'FATAL', 'default'),
          rule('head', 'FATAL', 'default', 'src/rules.ts', 8),
        ],
      }),
      snapshot('head', { classifications: [classification('head', 'unknown')] }),
    ])
      expect(diff(before, after).diagnostics.map((d) => d.code)).toContain('inconclusive');
  });

  it('does not repeat unchanged terminal defects and ignores declaration ordering', () => {
    const unchanged = snapshot('base');
    expect(diff(unchanged, snapshot('head')).diagnostics).toEqual([]);
    const reversedBefore = snapshot('base', {
      policies: [policy('base', 'a', []), policy('base', 'b', ['FATAL'])],
      fallbackRules: [rule('base', 'FATAL', 'a')],
    });
    const reversedAfter = snapshot('head', {
      policies: [policy('head', 'b', ['FATAL']), policy('head', 'a', [])],
      fallbackRules: [rule('head', 'FATAL', 'a')],
    });
    expect(diff(reversedBefore, reversedAfter).diagnostics).toEqual([]);
  });
});
