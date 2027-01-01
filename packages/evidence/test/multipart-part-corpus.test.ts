import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  OPENAPI_MULTIPART_ENCODING_VERSION,
  compareOpenApiMultipartEncoding,
} from '../src/openapi-multipart-encoding.js';

type RemovedChoiceLabel = {
  method: string;
  path: string;
  part: string;
  mediaType: string;
};

type CorpusCase = {
  id: string;
  kind: 'defect' | 'clean' | 'inconclusive';
  description: string;
  before: unknown;
  after: unknown;
  labels?: RemovedChoiceLabel[];
  unavailable?: string;
};

type Corpus = {
  version: number;
  cases: CorpusCase[];
};

const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/multipart-part-corpus-v1/corpus.json', import.meta.url),
);
const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;

const choiceKey = (choice: RemovedChoiceLabel) =>
  JSON.stringify([choice.method, choice.path, choice.part, choice.mediaType]);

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
    const result = compareOpenApiMultipartEncoding(item.before, item.after);
    expect(result.validatorVersion, item.id).toBe(OPENAPI_MULTIPART_ENCODING_VERSION);
    if (item.unavailable) {
      unavailableCases++;
      expect(result.status, item.id).toBe('inconclusive');
      expect(result.diagnostics, item.id).toEqual([{ code: 'inconclusive' }]);
      continue;
    }
    expect(result.status, item.id).toBe('complete');
    const labels = item.labels ?? [];
    expected.push(...labels.map((label) => JSON.stringify([item.id, choiceKey(label)])));
    const findings = result.diagnostics.map((diagnostic) => {
      if (diagnostic.code !== 'removed-multipart-part-media-type') {
        throw new Error(`${item.id}: unexpected inconclusive diagnostic`);
      }
      expect(diagnostic.evidenceLevel, item.id).toBe('static_tool');
      return JSON.stringify([item.id, choiceKey(diagnostic)]);
    });
    actual.push(...findings);
  }
  return { score: score(expected, actual), actual, unavailableCases };
}

describe('multipart part corpus v1', () => {
  it('scores removed choices by method, path, part and media type', () => {
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map(({ id }) => id).sort()).toEqual(
      [
        'referenced-schema-inconclusive',
        'removed-operation-clean',
        'reordered-and-extended-allowed-sets',
        'shared-part-names-corrected-head',
        'shared-part-names-narrowed-on-one-operation',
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
    console.info('Multipart part corpus local precision/recall', {
      precision: result.score.precision,
      recall: result.score.recall,
      unavailableCases: result.unavailableCases,
    });
  });

  it('changes both precision and recall when one expected removal is relocated to the sibling operation', () => {
    const relocated = structuredClone(corpus.cases);
    const defectCase = relocated.find(
      ({ id }) => id === 'shared-part-names-narrowed-on-one-operation',
    )!;
    const photoLabel = defectCase.labels!.find((label) => label.part === 'photo')!;
    photoLabel.method = 'put';

    const result = evaluate(relocated);
    expect(result.score).toEqual({
      truePositives: 1,
      falsePositives: 1,
      misses: 1,
      precision: 0.5,
      recall: 0.5,
    });
    expect(result.unavailableCases).toBe(1);
  });
});
