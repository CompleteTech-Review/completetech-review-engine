import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { compareDbtIncrementalKeyTestFit } from '../src/dbt-incremental-key-test-fit.js';

type Finding = {
  model_id: string;
  base_columns: readonly string[];
  head_columns: readonly string[];
  base_test_ids: readonly string[];
  head_test_ids: readonly string[];
  code: 'key-test-coverage-lost';
  evidenceLevel: 'model_inferred';
};
type Case = {
  id: string;
  label: 'defect' | 'clean' | 'inconclusive';
  base: Parameters<typeof compareDbtIncrementalKeyTestFit>[0]['base'];
  head: Parameters<typeof compareDbtIncrementalKeyTestFit>[0]['head'];
  baseTests: Parameters<typeof compareDbtIncrementalKeyTestFit>[0]['baseTests'];
  headTests: Parameters<typeof compareDbtIncrementalKeyTestFit>[0]['headTests'];
  expected: ReturnType<typeof compareDbtIncrementalKeyTestFit>;
};
type Corpus = { version: number; validatorVersion: string; cases: Case[] };

const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/incremental-key-coverage-v1/corpus.json', import.meta.url),
);
const accessFirstPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/access-first-baseline-v1/corpus.json', import.meta.url),
);
const findingKey = (finding: Finding) => JSON.stringify(finding);

function score(expected: readonly string[], actual: readonly string[]) {
  const unmatched = [...expected];
  let truePositives = 0;
  for (const item of actual) {
    const index = unmatched.indexOf(item);
    if (index < 0) continue;
    unmatched.splice(index, 1);
    truePositives++;
  }
  const falsePositives = actual.length - truePositives;
  const misses = unmatched.length;
  return {
    truePositives,
    falsePositives,
    misses,
    precision: actual.length ? truePositives / actual.length : null,
    recall: expected.length ? truePositives / expected.length : null,
  };
}

describe('incremental key coverage corpus v1', () => {
  it('replays the complete hand-labeled inventory and scores exact findings within each PR', () => {
    const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
    const accessFirst = JSON.parse(readFileSync(accessFirstPath, 'utf8')) as {
      version: number;
      cases: { id: string }[];
    };
    expect(corpus.version).toBe(1);
    expect(corpus.validatorVersion).toBe('1.0.0');
    // Follow the local access-first baseline's versioned cases envelope.
    expect(accessFirst.version).toBe(1);
    expect(accessFirst.cases.length).toBeGreaterThan(0);
    expect(corpus.cases.map(({ id }) => id).sort()).toEqual(
      [
        'retained-test-id-stale-composite-columns',
        'replacement-test-reordered-columns',
        'single-column-filtered-and-sibling-tests-do-not-cover-key',
        'unresolved-key-expression-kept-as-diagnostic',
      ].sort(),
    );

    const expected: string[] = [];
    const actual: string[] = [];
    const labels = new Map<string, Case['label']>();
    for (const item of corpus.cases) {
      const result = compareDbtIncrementalKeyTestFit({
        base: item.base,
        head: item.head,
        baseTests: item.baseTests,
        headTests: item.headTests,
      });
      expect(result, item.id).toEqual(item.expected);
      const expectedForCase = item.expected.findings.map(findingKey);
      const actualForCase = result.findings.map(findingKey);
      expected.push(...expectedForCase.map((finding) => `${item.id}:${finding}`));
      actual.push(...actualForCase.map((finding) => `${item.id}:${finding}`));
      labels.set(item.id, item.label);
    }

    expect(
      [...labels.entries()].filter(([, label]) => label === 'defect').map(([id]) => id),
    ).toEqual([
      'retained-test-id-stale-composite-columns',
      'single-column-filtered-and-sibling-tests-do-not-cover-key',
    ]);
    expect(labels.get('replacement-test-reordered-columns')).toBe('clean');
    expect(labels.get('unresolved-key-expression-kept-as-diagnostic')).toBe('inconclusive');
    expect(score(expected, actual)).toEqual({
      truePositives: 2,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });

    const duplicateInjected = [...actual, actual[0]!];
    expect(score(expected, duplicateInjected)).toEqual({
      truePositives: 2,
      falsePositives: 1,
      misses: 0,
      precision: 2 / 3,
      recall: 1,
    });
    expect(score(expected, actual.slice(1))).toEqual({
      truePositives: 1,
      falsePositives: 0,
      misses: 1,
      precision: 1,
      recall: 0.5,
    });
  });
});
