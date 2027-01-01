import { describe, expect, it } from 'vitest';
import { compareFrameworkTestCaseDeltas } from '../src/framework-test-case-delta.js';
import type { NormalizedJunit } from '../src/junit.js';
import { NormalizationError } from '../src/sarif.js';

const junit = (
  cases: Array<Partial<NormalizedJunit['testCases'][number]> & { name: string }>,
  toolName = 'jest',
): NormalizedJunit => ({
  format: 'junit-xml',
  source: 'test',
  evidenceLevel: 'test_reproduced',
  tier: 1,
  tool: { name: toolName, version: '1' },
  summary: {
    tests: cases.length,
    passed: 0,
    failed: 0,
    error: 0,
    skipped: 0,
    failingOnChangedLines: 0,
  },
  testCases: cases.map((test) => ({
    name: test.name,
    classname: test.classname ?? 'Suite',
    status: test.status ?? 'passed',
    path: test.path ?? 'src/a.test.ts',
    line: null,
    message: null,
    change: 'unchanged_file',
  })),
});
const report = (
  id: string,
  evidence: NormalizedJunit,
  overrides: Record<string, unknown> = {},
) => ({
  id,
  project: 'web',
  framework: evidence.tool.name,
  suite: 'unit',
  evidence,
  ...overrides,
});
const compare = (base: ReturnType<typeof report>[], head: ReturnType<typeof report>[], opts = {}) =>
  compareFrameworkTestCaseDeltas({
    base: { revision: 'base', complete: true, reports: base },
    head: { revision: 'head', complete: true, reports: head },
    ...opts,
  });

describe('framework test case deltas', () => {
  it('separates regressions, persistent failures, skips, removals, new failures, and passes', () => {
    const b = report(
      'b',
      junit([
        { name: 'regressed', status: 'passed' },
        { name: 'persistent', status: 'failed' },
        { name: 'skip', status: 'passed' },
        { name: 'removed', status: 'passed' },
        { name: 'corrected', status: 'failed' },
      ]),
    );
    const h = report(
      'h',
      junit([
        { name: 'regressed', status: 'failed' },
        { name: 'persistent', status: 'error' },
        { name: 'skip', status: 'skipped' },
        { name: 'corrected', status: 'passed' },
        { name: 'new', status: 'failed' },
      ]),
    );
    const result = compare([b], [h]);
    expect(result.regressions.map((x) => x.identity.name)).toEqual(['regressed']);
    expect(result.persistentFailures.map((x) => x.identity.name)).toEqual(['persistent']);
    expect(result.skipped.map((x) => x.identity.name)).toEqual(['skip']);
    expect(result.removed.map((x) => x.identity.name)).toEqual(['removed']);
    expect(result.newFailures.map((x) => x.identity.name)).toEqual(['new']);
    expect(result.corrected.map((x) => x.identity.name)).toEqual(['corrected']);
    expect(result.regressions[0]?.evidenceLevel).toBe('test_reproduced');
    expect(Object.isFrozen(result.regressions)).toBe(true);
  });

  it('keeps suite and framework attribution in identity and will not pair ambiguous duplicates', () => {
    const base = [
      report('b1', junit([{ name: 'same', status: 'passed' }]), { suite: 'one' }),
      report('b2', junit([{ name: 'same', status: 'passed' }]), { suite: 'two' }),
      report('bj', junit([{ name: 'same', status: 'passed' }], 'jest')),
      report('bv', junit([{ name: 'same', status: 'passed' }], 'vitest')),
    ];
    const head = [
      report('h1', junit([{ name: 'same', status: 'failed' }]), { suite: 'one' }),
      report('h2', junit([{ name: 'same', status: 'passed' }]), { suite: 'two' }),
      report('hj', junit([{ name: 'same', status: 'failed' }], 'jest')),
      report('hv', junit([{ name: 'same', status: 'failed' }], 'vitest')),
    ];
    const result = compare(base, head);
    expect(result.regressions).toHaveLength(3);
    const duplicate = compare(
      [report('b', junit([{ name: 'dup' }, { name: 'dup' }]))],
      [report('h', junit([{ name: 'dup', status: 'failed' }]))],
    );
    expect(duplicate.regressions).toEqual([]);
    expect(duplicate.ambiguous).toHaveLength(1);
  });

  it('requires both snapshots and every participating report to be complete', () => {
    const b = report('b', junit([{ name: 'gone' }]));
    const h = report('h', junit([{ name: 'new', status: 'failed' }]));
    expect(
      compare([b], [h], { base: { revision: 'base', complete: false, reports: [b] } }).removed,
    ).toEqual([]);
    expect(
      compare([b], [h], {
        head: {
          revision: 'head',
          complete: true,
          reports: [h],
          incompleteSuites: ['web/jest/unit'],
        },
      }).newFailures,
    ).toEqual([]);
  });

  it('treats retries with conflicting outcomes and mixed head provenance as ambiguous', () => {
    const base = report('b', junit([{ name: 'case', status: 'passed' }]));
    const retryPass = report('h1', junit([{ name: 'case', status: 'passed' }]));
    const retryFail = report('h2', junit([{ name: 'case', status: 'failed' }]));
    expect(compare([base], [retryPass, retryFail]).ambiguous).toHaveLength(1);
    expect(
      compare([base], [retryFail], {
        head: { revision: 'head', complete: true, reports: [retryFail], provenance: 'mixed' },
      }).regressions,
    ).toEqual([]);
  });

  it('preserves file identity when a case moves', () => {
    const before = report('b', junit([{ name: 'moved', path: 'src/old.test.ts' }]));
    const after = report(
      'h',
      junit([{ name: 'moved', path: 'src/new.test.ts', status: 'failed' }]),
    );
    const result = compare([before], [after]);
    expect(result.removed.map(({ identity }) => identity.path)).toEqual(['src/old.test.ts']);
    expect(result.newFailures.map(({ identity }) => identity.path)).toEqual(['src/new.test.ts']);
    expect(result.regressions).toEqual([]);
  });

  it('uses bounded caller supplied records and rejects untrusted attribution or excessive data', () => {
    const b = report('b', junit([{ name: 'case' }]));
    expect(() =>
      compare([b], [report('h', junit([{ name: 'case', status: 'failed' }]), { framework: ' ' })]),
    ).toThrow(NormalizationError);
    expect(() => compare([b], [], { maxReports: 0 })).toThrow(NormalizationError);
  });
});
