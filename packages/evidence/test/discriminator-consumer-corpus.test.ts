import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  compareModelOutputBranchRequirements,
  type ModelOutputBranchRequirementsResult,
} from '../src/model-output-branch-requirements.js';

type Label = {
  branchId: string;
  discriminatorPath: readonly string[];
  discriminatorValue: string;
  consumerPath: readonly string[];
};
type CorpusCase = {
  id: string;
  before: unknown;
  after: unknown;
  consumers: string[][];
  labels?: Label[];
  unavailable?: string;
};
type Corpus = { version: number; cases: CorpusCase[] };

const corpusPath = fileURLToPath(
  new URL(
    '../../../fixtures/evaluation/discriminator-consumer-corpus-v1/corpus.json',
    import.meta.url,
  ),
);
const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
const labelKey = (label: Label) =>
  JSON.stringify([
    label.branchId,
    label.discriminatorPath,
    label.discriminatorValue,
    label.consumerPath,
  ]);
const findingLabel = (label: Label) => labelKey(label);

function score(expected: readonly string[], actual: readonly string[]) {
  const unmatched = [...expected];
  let truePositives = 0;
  for (const observation of actual) {
    const index = unmatched.indexOf(observation);
    if (index < 0) continue;
    unmatched.splice(index, 1);
    truePositives++;
  }
  const falsePositives = actual.length - truePositives;
  const misses = unmatched.length;
  const precisionDenominator = truePositives + falsePositives;
  const recallDenominator = truePositives + misses;
  return {
    truePositives,
    falsePositives,
    misses,
    precision: precisionDenominator ? truePositives / precisionDenominator : null,
    recall: recallDenominator ? truePositives / recallDenominator : null,
  };
}

function evaluate(entries: CorpusCase[]) {
  if (entries.length === 0) throw new Error('Empty corpus');
  const ids = entries.map(({ id }) => id);
  if (new Set(ids).size !== ids.length) throw new Error('Duplicate corpus case');
  const expected: string[] = [];
  const actual: string[] = [];
  let unavailableCases = 0;
  for (const item of entries) {
    const result: ModelOutputBranchRequirementsResult = compareModelOutputBranchRequirements(
      item.before,
      item.after,
      item.consumers,
    );
    if (item.unavailable) {
      unavailableCases++;
      expect(result.status, item.id).toBe('inconclusive');
      expect(result.diagnostics, item.id).toEqual([
        { code: 'inconclusive', evidenceLevel: 'model_inferred' },
      ]);
      continue;
    }
    expect(result.status, item.id).toBe('complete');
    const labels = item.labels ?? [];
    expected.push(...labels.map((label) => JSON.stringify([item.id, labelKey(label)])));
    const findings = result.diagnostics.map((diagnostic) => {
      if (diagnostic.code !== 'lost-consumer-requiredness') {
        throw new Error(`${item.id}: unexpected inconclusive diagnostic`);
      }
      return JSON.stringify([item.id, findingLabel(diagnostic)]);
    });
    actual.push(...findings);
  }
  return { score: score(expected, actual), actual, unavailableCases };
}

describe('discriminator consumer corpus v1', () => {
  it('scores complete branch, discriminator, and consumer-path identities', () => {
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map(({ id }) => id).sort()).toEqual(
      [
        'never-required-control',
        'optional-parent-and-reordered-branches',
        'overlapping-discriminator-selection',
        'shared-requirement-moved-to-one-branch',
      ].sort(),
    );
    const result = evaluate(corpus.cases);
    expect(result.score).toEqual({
      truePositives: 2,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(result.unavailableCases).toBe(1);
    console.info('Discriminator consumer corpus local precision/recall', {
      precision: result.score.precision,
      recall: result.score.recall,
      unavailableCases: result.unavailableCases,
    });
  });

  it('detects a corrupted identity as one extra prediction and one missed label', () => {
    const changed = structuredClone(corpus.cases);
    const item = changed.find(({ id }) => id === 'shared-requirement-moved-to-one-branch')!;
    item.labels![0]!.consumerPath = ['wrongId'];
    expect(evaluate(changed).score).toEqual({
      truePositives: 1,
      falsePositives: 1,
      misses: 1,
      precision: 0.5,
      recall: 0.5,
    });
  });
});
