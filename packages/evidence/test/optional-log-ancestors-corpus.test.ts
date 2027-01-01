import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  compareLogConsumerParentPresence,
  type LogConsumerParentPresenceDiagnostic,
  type LogConsumerParentPresenceInput,
} from '../src/log-consumer-parent-presence.js';

type Diagnostic = LogConsumerParentPresenceDiagnostic;
interface CorpusCase {
  id: string;
  description: string;
  input: LogConsumerParentPresenceInput;
  expected: Diagnostic[];
}
interface Corpus {
  version: number;
  cases: CorpusCase[];
}

const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/optional-log-ancestors-v1/corpus.json', import.meta.url),
);
const requiredIds = [
  'shared-field-parent-transition',
  'repeated-leaf-distinct-branches',
  'unchanged-clean-control',
  'missing-path-inconclusive',
  'incomplete-schema-inconclusive',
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
      truePositives += 1;
      remaining.splice(index, 1);
    }
  }
  return {
    truePositives,
    extras: actual.length - truePositives,
    misses: remaining.length,
  };
}

function loadCorpus(): Corpus {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(corpus.version).toBe(1);
  expect(corpus.cases.map(({ id }) => id).sort()).toEqual([...requiredIds].sort());
  expect(new Set(corpus.cases.map(({ id }) => id)).size).toBe(corpus.cases.length);
  return corpus;
}

describe('optional log ancestors corpus v1', () => {
  it('replays labeled cases and scores complete comparisons one to one', () => {
    const corpus = loadCorpus();
    const totals = { truePositives: 0, extras: 0, misses: 0 };
    let inconclusiveCases = 0;
    let cleanFalsePositives = 0;

    for (const item of corpus.cases) {
      const result = compareLogConsumerParentPresence(item.input);
      const expectedStatus = item.expected.some(({ code }) => code === 'inconclusive')
        ? 'inconclusive'
        : 'complete';
      expect(result.status, `${item.id}: comparison status`).toBe(expectedStatus);
      const measured = score(result.diagnostics, item.expected);
      expect(measured.extras, `${item.id}: extra diagnostics`).toBe(0);
      expect(measured.misses, `${item.id}: missing diagnostics`).toBe(0);
      if (expectedStatus === 'inconclusive') {
        inconclusiveCases += 1;
      } else {
        totals.truePositives += measured.truePositives;
        totals.extras += measured.extras;
        totals.misses += measured.misses;
        if (item.expected.length === 0) cleanFalsePositives += result.diagnostics.length;
      }
    }

    const precision = totals.truePositives / (totals.truePositives + totals.extras);
    const recall = totals.truePositives / (totals.truePositives + totals.misses);
    expect(totals).toEqual({ truePositives: 3, extras: 0, misses: 0 });
    expect(inconclusiveCases).toBe(2);
    expect(cleanFalsePositives).toBe(0);
    expect(precision).toBe(1);
    expect(recall).toBe(1);
  });

  it('does not give credit when a repeated leaf diagnostic is assigned to the other branch', () => {
    const item = loadCorpus().cases.find(({ id }) => id === 'repeated-leaf-distinct-branches')!;
    const actual = compareLogConsumerParentPresence(item.input).diagnostics;
    const [label] = item.expected;
    expect(score(actual, [{ ...label!, path: ['record', 'right', 'id'] }])).toEqual({
      truePositives: 0,
      extras: 1,
      misses: 1,
    });
  });
});
