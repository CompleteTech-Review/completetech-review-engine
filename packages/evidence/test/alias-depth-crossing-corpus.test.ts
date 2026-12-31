import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { describe, expect, it } from 'vitest';
import {
  compareDesignTokenAliasDepth,
  DESIGN_TOKEN_ALIAS_DEPTH_VERSION,
  type DesignTokenAliasDepthDiagnostic as Diagnostic,
  type DesignTokenAliasDepthInput as Input,
  type DesignTokenAliasDepthInventory as Inventory,
} from '../src/design-token-alias-depth.js';

interface CorpusCase {
  id: string;
  category: 'scored' | 'unavailable';
  input: Input;
  expected: Diagnostic[];
}

const corpusPath = new URL(
  '../../../fixtures/evaluation/alias-depth-crossing-corpus-v1/corpus.json',
  import.meta.url,
);
const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as {
  version: number;
  cases: CorpusCase[];
};

const requiredCases = {
  'shared-suffix-one-theme': 'scored',
  'reaches-cap-exactly': 'scored',
  'unchanged-over-cap': 'scored',
  'repaired-chain': 'scored',
  'cycle-after': 'unavailable',
  'incomplete-theme-before': 'unavailable',
};

function score(expected: readonly Diagnostic[], actual: readonly Diagnostic[]) {
  const remaining = [...expected];
  for (const diagnostic of actual) {
    const index = remaining.findIndex((label) => isDeepStrictEqual(label, diagnostic));
    if (index !== -1) remaining.splice(index, 1);
  }
  const truePositives = expected.length - remaining.length;
  return {
    truePositives,
    extras: actual.length - truePositives,
    misses: remaining.length,
    precision: actual.length ? truePositives / actual.length : null,
    recall: expected.length ? truePositives / expected.length : null,
  };
}

function reverseInventory({ themes }: Inventory): Inventory {
  return {
    themes: [...themes].reverse().map((theme) => ({
      ...theme,
      tokens: [...theme.tokens].reverse(),
    })),
  };
}

describe('VisualGuard alias depth crossing corpus v1', () => {
  it('requires the exact set of unique case IDs and evidence categories', () => {
    expect(corpus.version).toBe(1);
    const ids = corpus.cases.map(({ id }) => id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(Object.fromEntries(corpus.cases.map(({ id, category }) => [id, category]))).toEqual(
      requiredCases,
    );
  });

  it('matches full diagnostics within each case and counts unavailable evidence separately', () => {
    const scored = { expected: [] as Diagnostic[], actual: [] as Diagnostic[] };
    const unavailable = { expected: [] as Diagnostic[], actual: [] as Diagnostic[] };

    for (const { id, category, input, expected } of corpus.cases) {
      const snapshot = structuredClone(input);
      const { diagnostics, comparatorVersion } = compareDesignTokenAliasDepth(input);
      expect(input, id).toStrictEqual(snapshot);
      expect(comparatorVersion, id).toBe(DESIGN_TOKEN_ALIAS_DEPTH_VERSION);
      const code = category === 'scored' ? 'alias-depth-exceeded' : 'unresolved-chain';
      for (const label of expected) expect(label.code, id).toBe(code);
      expect(score(expected, diagnostics), id).toMatchObject({ extras: 0, misses: 0 });

      const group = category === 'scored' ? scored : unavailable;
      group.expected.push(...expected);
      group.actual.push(...diagnostics);
    }

    expect(score(scored.expected, scored.actual)).toEqual({
      truePositives: 4,
      extras: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(score(unavailable.expected, unavailable.actual)).toEqual({
      truePositives: 3,
      extras: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
  });

  it.each(corpus.cases)('keeps diagnostics stable under reordering in $id', ({ input }) => {
    const reordered = {
      maxDepth: input.maxDepth,
      before: reverseInventory(input.before),
      after: reverseInventory(input.after),
      usages: [...input.usages].reverse(),
    };
    expect(compareDesignTokenAliasDepth(reordered)).toStrictEqual(
      compareDesignTokenAliasDepth(input),
    );
  });

  it('counts a duplicate attribution in place of a different line as one miss and one extra', () => {
    const { input, expected } = corpus.cases.find(({ id }) => id === 'shared-suffix-one-theme')!;
    const actual = compareDesignTokenAliasDepth(input).diagnostics;
    const wrong = expected.map((label) => (label.line === 12 ? { ...label, line: 28 } : label));
    const mismatch = {
      truePositives: 3,
      extras: 1,
      misses: 1,
      precision: 0.75,
      recall: 0.75,
    };
    expect(score(wrong, actual)).toEqual(mismatch);
    // Two identical outputs must also consume at most one matching label.
    const duplicate = actual.map((item) => (item.line === 12 ? { ...item, line: 28 } : item));
    expect(score(expected, duplicate)).toEqual(mismatch);
  });
});
