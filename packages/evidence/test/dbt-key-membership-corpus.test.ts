import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { compareDbtIncrementalKeyDrift } from '../src/dbt-incremental-key-drift.js';

type FindingLabel = { code: string; model_id: string };
type DiagnosticLabel = { code: string; model_id: string; side: 'base' | 'head'; reason: string };
type CorpusCase = {
  id: string;
  base: Parameters<typeof compareDbtIncrementalKeyDrift>[0]['base']['models'];
  head: Parameters<typeof compareDbtIncrementalKeyDrift>[0]['head']['models'];
  expected: FindingLabel[];
  diagnostics?: DiagnosticLabel[];
  forbiddenOutput?: string;
};
type InvalidCase = { id: string; base: CorpusCase['base']; head: CorpusCase['head'] };
type Corpus = { version: number; cases: CorpusCase[]; invalidCases: InvalidCase[] };

const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/dbt-key-membership-v1/corpus.json', import.meta.url),
);
const requiredIds = [
  'same-short-name-different-packages',
  'removal-and-equal-length-substitution',
  'composite-order-and-scalar-list-equivalence',
  'full-table-same-configuration',
  'unknown-inheritance-and-definite-regression',
  'expression-is-redacted',
  'clean-no-drift',
];
const labelIdentity = (label: FindingLabel) => JSON.stringify(label);

function score(expected: FindingLabel[], actual: FindingLabel[]) {
  const unmatched = [...expected];
  let truePositives = 0;
  let falsePositives = 0;
  for (const candidate of actual) {
    const index = unmatched.findIndex((label) => labelIdentity(label) === labelIdentity(candidate));
    if (index < 0) falsePositives += 1;
    else {
      truePositives += 1;
      unmatched.splice(index, 1);
    }
  }
  return { truePositives, falsePositives, misses: unmatched.length };
}

const loadCorpus = () => JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
const findingLabels = (result: ReturnType<typeof compareDbtIncrementalKeyDrift>): FindingLabel[] =>
  result.findings.map(({ code, model_id }) => ({ code, model_id }));

describe('dbt incremental key membership corpus v1', () => {
  it('replays independent labels and scores exact findings one to one', () => {
    const corpus = loadCorpus();
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map(({ id }) => id)).toEqual(requiredIds);

    const expected: FindingLabel[] = [];
    const actual: FindingLabel[] = [];
    let cleanCaseFalsePositives = 0;
    let unavailableCases = 0;
    for (const item of corpus.cases) {
      const result = compareDbtIncrementalKeyDrift({
        base: { models: item.base },
        head: { models: item.head },
      });
      expect(result.evidenceLevel, item.id).toBe('model_inferred');
      const labels = findingLabels(result);
      expect(
        result.diagnostics.map(({ code, model_id, side, reason }) => ({
          code,
          model_id,
          side,
          reason,
        })),
        item.id,
      ).toEqual(item.diagnostics ?? []);
      if (item.diagnostics) unavailableCases += 1;
      if (item.forbiddenOutput)
        expect(JSON.stringify(result), item.id).not.toContain(item.forbiddenOutput);
      expect(score(item.expected, labels), item.id).toEqual({
        truePositives: item.expected.length,
        falsePositives: 0,
        misses: 0,
      });
      expected.push(...item.expected);
      actual.push(...labels);
      if (item.expected.length === 0 && !item.diagnostics) cleanCaseFalsePositives += labels.length;
    }

    expect(unavailableCases).toBe(2);
    expect(score(expected, actual)).toEqual({ truePositives: 4, falsePositives: 0, misses: 0 });
    expect(cleanCaseFalsePositives).toBe(0);
  });

  it('rejects duplicate qualified identities independently of valid clean cases', () => {
    const corpus = loadCorpus();
    expect(corpus.invalidCases.map(({ id }) => id)).toEqual(['duplicate-qualified-identity']);
    for (const item of corpus.invalidCases) {
      expect(
        () =>
          compareDbtIncrementalKeyDrift({
            base: { models: item.base },
            head: { models: item.head },
          }),
        item.id,
      ).toThrow('duplicate dbt model unique_id');
    }
    const clean = corpus.cases.find(({ id }) => id === 'clean-no-drift')!;
    expect(
      compareDbtIncrementalKeyDrift({ base: { models: clean.base }, head: { models: clean.head } })
        .findings,
    ).toEqual([]);
  });
});
