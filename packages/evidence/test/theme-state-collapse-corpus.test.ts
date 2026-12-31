import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { describe, expect, it } from 'vitest';
import {
  compareDesignTokenStateDistinction,
  type DesignTokenStateDistinctionDiagnostic as Diagnostic,
  type DesignTokenStateDistinctionInput,
} from '../src/design-token-state-distinction.js';

interface CorpusCase extends DesignTokenStateDistinctionInput {
  id: string;
  expected: Diagnostic[];
}

const path = new URL(
  '../../../fixtures/evaluation/theme-state-collapse-corpus-v1/corpus.json',
  import.meta.url,
);
const corpus = JSON.parse(readFileSync(path, 'utf8')) as {
  version: number;
  comparatorVersion: string;
  cases: CorpusCase[];
};

function replay({ before, after, pairs }: CorpusCase) {
  const result = compareDesignTokenStateDistinction({ before, after, pairs });
  expect(result.comparatorVersion).toBe(corpus.comparatorVersion);
  return result.diagnostics;
}

function score(results: { expected: readonly Diagnostic[]; actual: readonly Diagnostic[] }[]) {
  let truePositives = 0;
  let extras = 0;
  let misses = 0;
  for (const { expected, actual } of results) {
    // Each label can explain at most one observation in its own PR.
    const unmatched = [...expected];
    for (const diagnostic of actual) {
      const index = unmatched.findIndex((label) => isDeepStrictEqual(label, diagnostic));
      if (index === -1) {
        extras++;
      } else {
        unmatched.splice(index, 1);
        truePositives++;
      }
    }
    misses += unmatched.length;
  }
  const predicted = truePositives + extras;
  const labeled = truePositives + misses;
  return {
    truePositives,
    extras,
    misses,
    precision: predicted ? truePositives / predicted : null,
    recall: labeled ? truePositives / labeled : null,
  };
}

describe('VisualGuard theme state collapse corpus v1', () => {
  it('scores only newly lost distinctions in the labeled theme and state pair', () => {
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map(({ id }) => id).sort()).toEqual([
      'dark-only-collapse',
      'existing-collapse',
      'incomplete-theme',
      'light-only-opaque-equivalence',
      'renamed-aliases',
      'restored-distinction',
    ]);

    const results = corpus.cases.map((item) => {
      for (const inventory of [item.before, item.after]) {
        expect(inventory.themes.map((theme) => theme.name).sort(), item.id).toEqual([
          'dark',
          'light',
        ]);
      }
      return { id: item.id, expected: item.expected, actual: replay(item) };
    });
    const measured = score(results);
    console.info('Theme state collapse corpus v1', measured);
    for (const { id, expected, actual } of results) {
      expect(actual, id).toEqual(expected);
    }
    expect(measured).toEqual({ truePositives: 2, extras: 0, misses: 0, precision: 1, recall: 1 });
  });

  it('counts a label moved to the unaffected theme or pair as one extra and one miss', () => {
    const item = corpus.cases.find(({ id }) => id === 'dark-only-collapse')!;
    const actual = replay(item);
    const label = item.expected[0]!;
    expect(label.theme).toBe('dark');
    const focus = item.pairs.find(({ second }) => second.state === 'focus')!;
    for (const wrong of [
      { ...label, theme: 'light' },
      { ...label, ...focus },
    ]) {
      expect(score([{ expected: [wrong], actual }])).toEqual({
        truePositives: 0,
        extras: 1,
        misses: 1,
        precision: 0,
        recall: 0,
      });
    }
  });

  it('does not reuse a label for a duplicate observation', () => {
    const item = corpus.cases.find(({ id }) => id === 'light-only-opaque-equivalence')!;
    const actual = replay(item);
    expect(score([{ expected: item.expected, actual: [...actual, ...actual] }])).toEqual({
      truePositives: 1,
      extras: 1,
      misses: 0,
      precision: 0.5,
      recall: 1,
    });
  });

  it('withholds an otherwise reportable collapse when the theme is incomplete', () => {
    const item = corpus.cases.find(({ id }) => id === 'incomplete-theme')!;
    expect(replay(item)).toEqual([]);
    const themes = item.after.themes.map((theme) => ({ ...theme, complete: true }));
    expect(replay({ ...item, after: { themes } })).toMatchObject([
      { theme: 'dark', first: { state: 'default' }, second: { state: 'hover' } },
    ]);
  });
});
