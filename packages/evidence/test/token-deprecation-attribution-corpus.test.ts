import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  compareDesignTokenDeprecations,
  type DesignTokenDeprecationFinding,
  type DesignTokenDeprecationSnapshot,
} from '../src/design-token-deprecations.js';

interface Corpus {
  version: number;
  before: DesignTokenDeprecationSnapshot;
  head: DesignTokenDeprecationSnapshot;
  expected: DesignTokenDeprecationFinding[];
}

const corpusPath = fileURLToPath(
  new URL(
    '../../../fixtures/evaluation/token-deprecation-attribution-corpus-v1/corpus.json',
    import.meta.url,
  ),
);

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    return `{${Object.entries(value)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

function score(
  actual: readonly DesignTokenDeprecationFinding[],
  expected: readonly DesignTokenDeprecationFinding[],
) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const finding of actual) {
    const index = remaining.findIndex((label) => canonical(label) === canonical(finding));
    if (index >= 0) {
      truePositives++;
      remaining.splice(index, 1);
    }
  }
  return { truePositives, extras: actual.length - truePositives, misses: remaining.length };
}

function loadCorpus(): Corpus {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(corpus.version).toBe(1);
  expect(corpus.before.themes.map(({ name }) => name)).toContain('light');
  expect(corpus.before.themes.map(({ name }) => name)).toContain('dark');
  return corpus;
}

describe('design token deprecation attribution corpus v1', () => {
  it('matches stable usage labels one to one and reports unresolved cases separately', () => {
    const corpus = loadCorpus();
    const result = compareDesignTokenDeprecations(corpus.before, corpus.head);
    expect(score(result.findings, corpus.expected)).toEqual({
      truePositives: 6,
      extras: 0,
      misses: 0,
    });

    const unresolved = result.findings.filter(({ status }) => status === 'unresolved');
    const scoredActual = result.findings.filter(({ status }) => status !== 'unresolved');
    const scoredExpected = corpus.expected.filter(({ status }) => status !== 'unresolved');
    expect(unresolved.map(({ usageId, unresolvedCode }) => [usageId, unresolvedCode])).toEqual([
      ['cycle-use', 'alias-cycle'],
      ['partial-use', 'incomplete-theme'],
    ]);
    expect(score(scoredActual, scoredExpected)).toEqual({ truePositives: 4, extras: 0, misses: 0 });
    expect(result.incompleteInventory).toEqual([
      { side: 'head', theme: 'partial', file: 'themes/partial.json' },
    ]);
  });

  it('does not count a moved retained usage as a new regression', () => {
    const corpus = loadCorpus();
    const movedHead: DesignTokenDeprecationSnapshot = {
      ...corpus.head,
      usages: corpus.head.usages.map((usage) =>
        usage.usageId === 'retained-text' ? { ...usage, line: 999 } : usage,
      ),
    };
    const findings = compareDesignTokenDeprecations(corpus.before, movedHead).findings;
    expect(findings.filter(({ status }) => status === 'newly-deprecated')).toHaveLength(1);
    expect(findings.find(({ usageId }) => usageId === 'retained-text')).toMatchObject({
      status: 'newly-deprecated',
      line: 999,
    });
  });

  it('counts a duplicate finding as an extra and leaves its distinct label missed', () => {
    const corpus = loadCorpus();
    const scoredExpected = corpus.expected.filter(({ status }) => status !== 'unresolved');
    expect(score([scoredExpected[0]!, scoredExpected[0]!], scoredExpected)).toEqual({
      truePositives: 1,
      extras: 1,
      misses: 3,
    });
  });
});
