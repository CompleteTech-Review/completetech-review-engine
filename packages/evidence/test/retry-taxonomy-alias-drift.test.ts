import { describe, expect, it } from 'vitest';
import { diffRetryTaxonomyAliasDrift } from '../src/retry-taxonomy-alias-drift.js';

const source = (revision: string, path: string, line: number) => ({
  repository: 'repo',
  revision,
  path,
  line,
});
const policy = (revision: string, operation = 'http', retryOn = ['NEW'], maxAttempts = 3) => ({
  id: operation,
  source: source(revision, 'src/policy.ts', 4),
  maxAttempts,
  backoff: { initialMs: 10, maxMs: 100 },
  retryOn,
});
const classification = (revision: string, error: string, kind: 'retryable' | 'terminal') => ({
  source: source(revision, 'src/errors.ts', error === 'OLD' ? 8 : 12),
  error,
  kind,
});
const alias = (
  revision: string,
  operation: string,
  error: string,
  target: string,
  line: number,
) => ({
  operation,
  error,
  target,
  source: source(revision, 'src/aliases.ts', line),
});
const snapshot = (
  revision: string,
  policies: unknown[],
  classifications: unknown[],
  aliases: unknown[],
) => ({
  repository: 'repo',
  revision,
  complete: true,
  policies,
  classifications,
  aliases,
});
const diff = (before: unknown, after: unknown) =>
  diffRetryTaxonomyAliasDrift({ before, after } as never);
const beforeBase = (aliases: unknown[] = [alias('base', 'http', 'LEGACY', 'OLD', 3)]) =>
  snapshot(
    'base',
    [policy('base')],
    [classification('base', 'OLD', 'terminal'), classification('base', 'NEW', 'retryable')],
    aliases,
  );
const afterBase = (aliases: unknown[] = [alias('head', 'http', 'LEGACY', 'NEW', 7)]) =>
  snapshot(
    'head',
    [policy('head')],
    [classification('head', 'OLD', 'terminal'), classification('head', 'NEW', 'retryable')],
    aliases,
  );

describe('retry taxonomy alias drift', () => {
  it('finds a terminal to retryable drift through a multi-hop head redirect with source evidence', () => {
    const result = diff(
      beforeBase(),
      afterBase([
        alias('head', 'http', 'LEGACY', 'BRIDGE', 7),
        alias('head', 'http', 'BRIDGE', 'NEW', 9),
      ]),
    );
    expect(result.diagnostics).toEqual([
      {
        code: 'terminal-to-retryable-alias-drift',
        operation: 'http',
        error: 'LEGACY',
        beforeCanonical: 'OLD',
        afterCanonical: 'NEW',
        sources: [source('head', 'src/aliases.ts', 7), source('base', 'src/errors.ts', 8)],
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('ignores harmless alias renames and aliases in independent operations', () => {
    expect(
      diff(
        beforeBase(),
        afterBase([
          alias('head', 'http', 'LEGACY', 'OLD_ALIAS', 7),
          alias('head', 'http', 'OLD_ALIAS', 'OLD', 8),
        ]),
      ).diagnostics,
    ).toEqual([]);
    const independent = afterBase([alias('head', 'other', 'LEGACY', 'NEW', 7)]);
    expect(diff(beforeBase(), independent).diagnostics).toEqual([]);
  });

  it('requires unchanged policy, a retry-listed target, and multiple attempts', () => {
    expect(
      diff(
        beforeBase(),
        snapshot(
          'head',
          [policy('head', 'http', ['OLD'])],
          [classification('head', 'OLD', 'terminal'), classification('head', 'NEW', 'retryable')],
          [alias('head', 'http', 'LEGACY', 'NEW', 7)],
        ),
      ).diagnostics,
    ).toEqual([]);
    expect(
      diff(
        beforeBase(),
        snapshot(
          'head',
          [policy('head', 'http', ['NEW'], 1)],
          [classification('head', 'OLD', 'terminal'), classification('head', 'NEW', 'retryable')],
          [alias('head', 'http', 'LEGACY', 'NEW', 7)],
        ),
      ).diagnostics,
    ).toEqual([]);
    expect(
      diff(
        beforeBase(),
        snapshot(
          'head',
          [policy('head', 'http', ['NEW', 'OLD'])],
          [classification('head', 'OLD', 'terminal'), classification('head', 'NEW', 'retryable')],
          [alias('head', 'http', 'LEGACY', 'NEW', 7)],
        ),
      ).diagnostics,
    ).toEqual([]);
  });

  it('reports cycles, unresolved targets, and conflicting definitions as inconclusive', () => {
    const cases = [
      [alias('head', 'http', 'LEGACY', 'BRIDGE', 7), alias('head', 'http', 'BRIDGE', 'LEGACY', 8)],
      [alias('head', 'http', 'LEGACY', 'MISSING', 7)],
      [alias('head', 'http', 'LEGACY', 'NEW', 7), alias('head', 'http', 'LEGACY', 'OLD', 8)],
    ];
    for (const aliases of cases) {
      expect(diff(beforeBase(), afterBase(aliases)).diagnostics.map((item) => item.code)).toContain(
        'inconclusive',
      );
    }
  });

  it('ignores a newly introduced alias and reports conflicting base classification as inconclusive', () => {
    expect(diff(beforeBase([]), afterBase()).diagnostics).toEqual([]);
    const before = snapshot(
      'base',
      [policy('base')],
      [
        classification('base', 'OLD', 'terminal'),
        classification('base', 'OLD', 'retryable'),
        classification('base', 'NEW', 'retryable'),
      ],
      [alias('base', 'http', 'LEGACY', 'OLD', 3)],
    );
    expect(diff(before, afterBase()).diagnostics.map((item) => item.code)).toContain(
      'inconclusive',
    );
  });

  it('requires canonical classifications to remain unchanged across revisions', () => {
    const changed = snapshot(
      'head',
      [policy('head')],
      [classification('head', 'OLD', 'retryable'), classification('head', 'NEW', 'retryable')],
      [alias('head', 'http', 'LEGACY', 'NEW', 7)],
    );
    expect(diff(beforeBase(), changed).diagnostics.map((item) => item.code)).toContain(
      'inconclusive',
    );
  });

  it('keeps traversal bounded and rejects malformed or oversized inventories', () => {
    const long = Array.from({ length: 66 }, (_, index) =>
      alias('head', 'http', index === 0 ? 'LEGACY' : `A${index}`, `A${index + 1}`, index + 1),
    );
    expect(diff(beforeBase(), afterBase(long)).diagnostics.map((item) => item.code)).toContain(
      'inconclusive',
    );
    expect(
      () =>
        diff(
          beforeBase(),
          snapshot(
            'head',
            [policy('head')],
            [],
            Array(1001).fill(alias('head', 'http', 'LEGACY', 'NEW', 7)),
          ),
        ).diagnostics,
    ).toThrow('invalid normalized input');
  });
});
