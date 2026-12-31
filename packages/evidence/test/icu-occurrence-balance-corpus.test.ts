import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  compareIcuArgumentMultiplicity,
  type IcuArgumentMultiplicityDiagnostic,
} from '../src/icu-argument-multiplicity.js';
import type {
  FormatJsArgument,
  FormatJsMessageObservation,
} from '../src/formatjs-placeholder-parity.js';

interface CorpusCase {
  id: string;
  source: FormatJsMessageObservation;
  target: FormatJsMessageObservation;
  expected: IcuArgumentMultiplicityDiagnostic[];
}

interface Corpus {
  version: number;
  cases: CorpusCase[];
}

const corpusPath = fileURLToPath(
  new URL(
    '../../../fixtures/evaluation/icu-occurrence-balance-corpus-v1/corpus.json',
    import.meta.url,
  ),
);

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.entries(value)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

function score(
  actual: readonly IcuArgumentMultiplicityDiagnostic[],
  expected: readonly IcuArgumentMultiplicityDiagnostic[],
) {
  const unmatched = [...expected];
  let truePositives = 0;
  for (const diagnostic of actual) {
    const index = unmatched.findIndex((label) => canonical(label) === canonical(diagnostic));
    if (index >= 0) {
      truePositives++;
      unmatched.splice(index, 1);
    }
  }
  const falsePositives = actual.length - truePositives;
  const misses = unmatched.length;
  return {
    truePositives,
    falsePositives,
    misses,
    precision:
      truePositives + falsePositives ? truePositives / (truePositives + falsePositives) : null,
    recall: truePositives + misses ? truePositives / (truePositives + misses) : null,
  };
}

function loadCorpus(): Corpus {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(corpus.version).toBe(1);
  expect(corpus.cases.length).toBeGreaterThan(0);
  expect(new Set(corpus.cases.map(({ id }) => id)).size).toBe(corpus.cases.length);
  return corpus;
}

function globalOccurrences(args: readonly FormatJsArgument[], out = new Map<string, number>()) {
  for (const argument of args) {
    const key = `${argument.kind}:${argument.name}`;
    out.set(key, (out.get(key) ?? 0) + 1);
    for (const branch of argument.branches ?? []) globalOccurrences(branch.arguments, out);
  }
  return out;
}

describe('ICU occurrence balance evaluation corpus v1', () => {
  it('replays all literal labels one to one and reports fixture precision and recall', () => {
    const corpus = loadCorpus();
    const actual: IcuArgumentMultiplicityDiagnostic[] = [];
    const expected: IcuArgumentMultiplicityDiagnostic[] = [];
    for (const item of corpus.cases) {
      const observed = compareIcuArgumentMultiplicity({ source: item.source, target: item.target });
      expect(observed.status, item.id).toBe(
        item.expected.some(
          (label) => label.code === 'unsupported-syntax' || label.code === 'syntax-unavailable',
        )
          ? 'inconclusive'
          : 'checked',
      );
      const result = score(observed.diagnostics, item.expected);
      expect(result.falsePositives, `${item.id}: spurious diagnostics`).toBe(0);
      expect(result.misses, `${item.id}: missed labels`).toBe(0);
      actual.push(...observed.diagnostics);
      expected.push(...item.expected);
    }
    const result = score(actual, expected);
    console.info(`ICU occurrence corpus: ${JSON.stringify(result)}`);
    expect(result.precision).toBe(1);
    expect(result.recall).toBe(1);
  });

  it('proves the seeded pair balances globally while branch labels catch both errors', () => {
    const item = loadCorpus().cases.find(({ id }) => id === 'select-branch-balance');
    expect(item).toBeDefined();
    expect([...globalOccurrences(item!.source.arguments!).entries()].sort()).toEqual(
      [...globalOccurrences(item!.target.arguments!).entries()].sort(),
    );
    const result = compareIcuArgumentMultiplicity({ source: item!.source, target: item!.target });
    expect(result.diagnostics.map(({ code }) => code).sort()).toEqual([
      'dropped-occurrence',
      'repeated-occurrence',
    ]);
  });

  it('fails the score for a spurious or missed independent label', () => {
    const item = loadCorpus().cases.find(({ id }) => id === 'select-branch-balance');
    expect(item).toBeDefined();
    const observed = compareIcuArgumentMultiplicity({
      source: item!.source,
      target: item!.target,
    }).diagnostics;
    const perturbed = item!.expected.map((label, index) =>
      index === 0 ? { ...label, argument: 'wrongArgument' } : label,
    );
    expect(score(observed, perturbed)).toMatchObject({
      truePositives: 1,
      falsePositives: 1,
      misses: 1,
      precision: 0.5,
      recall: 0.5,
    });
    expect(score([...observed, observed[0]!], item!.expected)).toMatchObject({
      truePositives: 2,
      falsePositives: 1,
      misses: 0,
    });
  });
});
