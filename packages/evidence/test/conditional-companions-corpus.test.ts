import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  MODEL_REQUIRED_DEPENDENCIES_VERSION,
  compareModelRequiredDependencies,
} from '../src/model-required-dependencies.js';

type FindingLabel = {
  path: string[];
  trigger: string;
  companion: string;
  direction: 'added' | 'removed';
};
type CorpusCase = {
  id: string;
  description: string;
  before: unknown;
  after: unknown;
  labels: {
    status: 'complete' | 'inconclusive';
    evidenceLevel: 'model_inferred';
    findings: FindingLabel[];
  };
};
const corpus = JSON.parse(
  readFileSync(
    new URL(
      '../../../fixtures/evaluation/conditional-companions-corpus-v1/corpus.json',
      import.meta.url,
    ),
    'utf8',
  ),
) as { version: number; cases: CorpusCase[] };

function expectedResult(labels: CorpusCase['labels']) {
  return {
    validatorVersion: MODEL_REQUIRED_DEPENDENCIES_VERSION,
    status: labels.status,
    evidenceLevel: labels.evidenceLevel,
    diagnostics:
      labels.status === 'inconclusive'
        ? [{ code: 'inconclusive', evidenceLevel: labels.evidenceLevel }]
        : labels.findings.map((finding) => ({
            code:
              finding.direction === 'added'
                ? 'added-required-dependency'
                : 'removed-required-dependency',
            path: finding.path,
            trigger: finding.trigger,
            requiredProperty: finding.companion,
            evidenceLevel: labels.evidenceLevel,
          })),
  };
}

function findingKey(finding: FindingLabel): string {
  return JSON.stringify([finding.path, finding.trigger, finding.companion, finding.direction]);
}

describe('conditional companion corpus v1', () => {
  it('replays every independently labeled case exactly', () => {
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map(({ id }) => id)).toEqual([
      'added-and-removed-companions',
      'nested-and-literal-dotted-paths',
      'self-reference-is-tautological',
      'reordered-array-and-trigger-keys',
      'already-unconditionally-required',
      'external-reference-with-partial-candidate',
      'undeclared-trigger-with-partial-candidate',
    ]);

    for (const testCase of corpus.cases) {
      expect(
        compareModelRequiredDependencies(testCase.before, testCase.after),
        `${testCase.id}: ${testCase.description}`,
      ).toEqual(expectedResult(testCase.labels));
    }
  });

  it('scores determinate findings and reports unknown cases separately', () => {
    let truePositives = 0;
    let falsePositives = 0;
    let falseNegatives = 0;
    let determinateCases = 0;
    let unknownCases = 0;

    for (const testCase of corpus.cases) {
      if (testCase.labels.status === 'inconclusive') {
        unknownCases++;
        continue;
      }
      determinateCases++;
      const actual = compareModelRequiredDependencies(testCase.before, testCase.after);
      const expectedKeys = new Set(testCase.labels.findings.map(findingKey));
      const actualKeys = new Set(
        actual.diagnostics.flatMap((diagnostic) =>
          diagnostic.code === 'inconclusive'
            ? []
            : [
                findingKey({
                  path: [...diagnostic.path],
                  trigger: diagnostic.trigger,
                  companion: diagnostic.requiredProperty,
                  direction: diagnostic.code === 'added-required-dependency' ? 'added' : 'removed',
                }),
              ],
        ),
      );
      for (const key of actualKeys) {
        if (expectedKeys.has(key)) truePositives++;
        else falsePositives++;
      }
      for (const key of expectedKeys) {
        if (!actualKeys.has(key)) falseNegatives++;
      }
    }

    expect({
      determinateCases,
      unknownCases,
      truePositives,
      falsePositives,
      falseNegatives,
      precision: truePositives / (truePositives + falsePositives),
      recall: truePositives / (truePositives + falseNegatives),
    }).toEqual({
      determinateCases: 5,
      unknownCases: 2,
      truePositives: 5,
      falsePositives: 0,
      falseNegatives: 0,
      precision: 1,
      recall: 1,
    });
  });
});
