import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { compareAlertKeepFiringLoss } from '../src/alert-keep-firing-loss.js';

type Diagnostic = { type: 'change' | 'unresolved' | 'incomplete'; [key: string]: unknown };
type Case = {
  id: string;
  base: unknown;
  head: unknown;
  expected: { status: 'compared' | 'incomplete'; diagnostics: Diagnostic[] };
};
type Corpus = { version: number; cases: Case[] };

const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/alert-keep-firing-corpus-v1/corpus.json', import.meta.url),
);
const requiredIds = [
  'seeded-shortening-separated-by-group',
  'explicit-setting-removed',
  'equivalent-duration-units',
  'restored-setting-is-not-a-loss',
  'missing-observation-is-unresolved',
  'failed-rule-parse-is-incomplete',
  'clean-inventory',
];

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

function score(actual: readonly Diagnostic[], expected: readonly Diagnostic[]) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const diagnostic of actual) {
    const index = remaining.findIndex((label) => canonical(label) === canonical(diagnostic));
    if (index !== -1) {
      truePositives++;
      remaining.splice(index, 1);
    }
  }
  return { truePositives, extras: actual.length - truePositives, misses: remaining.length };
}

function loadCorpus(): Corpus {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(corpus.version).toBe(1);
  expect(corpus.cases.map(({ id }) => id).sort()).toEqual([...requiredIds].sort());
  expect(new Set(corpus.cases.map(({ id }) => id)).size).toBe(corpus.cases.length);
  return corpus;
}

function evaluate(item: Case) {
  const result = compareAlertKeepFiringLoss({ base: item.base as never, head: item.head as never });
  const diagnostics: Diagnostic[] =
    result.status === 'incomplete'
      ? [{ type: 'incomplete', unavailable: result.unavailable }]
      : [
          ...result.changes.map((change) => ({ type: 'change' as const, ...change })),
          ...result.unresolved.map((unresolved) => ({
            type: 'unresolved' as const,
            ...unresolved,
          })),
        ];
  return { status: result.status, diagnostics };
}

describe('Prometheus keep_firing_for corpus v1', () => {
  it('replays every fictional case and matches each diagnostic one to one', () => {
    const corpus = loadCorpus();
    const totals = { truePositives: 0, extras: 0, misses: 0 };
    let completeCases = 0;
    let inconclusiveCases = 0;

    for (const item of corpus.cases) {
      const actual = evaluate(item);
      expect(actual.status, `${item.id}: comparison status`).toBe(item.expected.status);
      const measured = score(actual.diagnostics, item.expected.diagnostics);
      expect(measured.extras, `${item.id}: extra diagnostics`).toBe(0);
      expect(measured.misses, `${item.id}: missing diagnostics`).toBe(0);
      if (item.expected.status === 'compared') {
        completeCases++;
        totals.truePositives += measured.truePositives;
        totals.extras += measured.extras;
        totals.misses += measured.misses;
      } else {
        inconclusiveCases++;
      }
    }

    console.info('keep_firing_for complete-comparison counts', {
      ...totals,
      completeCases,
      inconclusiveCases,
    });
    expect(completeCases).toBe(6);
    expect(inconclusiveCases).toBe(1);
    expect(totals).toEqual({ truePositives: 3, extras: 0, misses: 0 });
  });

  it('scores an altered expected identity as both a miss and an extra', () => {
    const corpus = loadCorpus();
    const item = corpus.cases.find(({ id }) => id === 'seeded-shortening-separated-by-group')!;
    const actual = evaluate(item).diagnostics;
    const changed = item.expected.diagnostics.map((diagnostic) => ({
      ...diagnostic,
      group: 'worker',
    }));
    expect(score(actual, changed)).toEqual({ truePositives: 0, extras: 1, misses: 1 });
  });

  it('does not award clean counts for unknown or unavailable observations', () => {
    const corpus = loadCorpus();
    const unknown = corpus.cases.find(({ id }) => id === 'missing-observation-is-unresolved')!;
    const failed = corpus.cases.find(({ id }) => id === 'failed-rule-parse-is-incomplete')!;
    expect(evaluate(unknown).diagnostics[0]?.type).toBe('unresolved');
    expect(evaluate(failed).status).toBe('incomplete');
    expect(score(evaluate(failed).diagnostics, [])).toEqual({
      truePositives: 0,
      extras: 1,
      misses: 0,
    });
  });
});
