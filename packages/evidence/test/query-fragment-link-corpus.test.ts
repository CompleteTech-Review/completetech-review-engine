import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  compareInternalDocLinkRegressions,
  DOC_LINK_REGRESSIONS_VERSION,
  type DocLinkRegressionSnapshot,
} from '../src/doc-link-regressions.js';

type Observation = {
  caseId: string;
  status: 'new' | 'pre-existing' | 'inconclusive';
  code: 'missing-file' | 'missing-anchor' | 'unknown-anchors' | 'invalid-destination';
  occurrenceId: string;
  sourcePath: string;
  line: number;
};
type CorpusCase = {
  id: string;
  description: string;
  base: DocLinkRegressionSnapshot;
  head: DocLinkRegressionSnapshot;
  expected: Observation[];
};
type Corpus = {
  schemaVersion: number;
  corpusId: string;
  agentId: string;
  checkerVersion: string;
  scope: string;
  cases: CorpusCase[];
};

const corpusPath = fileURLToPath(
  new URL(
    '../../../fixtures/evaluation/query-fragment-link-corpus-v1/corpus.json',
    import.meta.url,
  ),
);
const REQUIRED_CASE_IDS = [
  'lost-nested-page-query-fragment',
  'removed-same-page-anchor-query',
  'percent-encoded-anchor',
  'literal-plus-anchor',
  'encoded-question-mark-anchor',
  'unknown-anchor-inventory-query',
  'moved-pre-existing-query-failure',
  'corrected-query-destination',
  'ignored-external-query-url',
] as const;

function identity(observation: Observation): string {
  return JSON.stringify([
    observation.caseId,
    observation.status,
    observation.code,
    observation.occurrenceId,
    observation.sourcePath,
    observation.line,
  ]);
}

function scoreOneToOne(expected: readonly Observation[], actual: readonly Observation[]) {
  const remaining = expected.map(identity);
  let truePositives = 0;
  for (const observation of actual) {
    const index = remaining.indexOf(identity(observation));
    if (index < 0) continue;
    truePositives++;
    remaining.splice(index, 1);
  }
  const falsePositives = actual.length - truePositives;
  const falseNegatives = remaining.length;
  const precisionDenominator = truePositives + falsePositives;
  const recallDenominator = truePositives + falseNegatives;
  return {
    truePositives,
    falsePositives,
    falseNegatives,
    precisionDenominator,
    recallDenominator,
    precision: precisionDenominator ? truePositives / precisionDenominator : null,
    recall: recallDenominator ? truePositives / recallDenominator : null,
  };
}

function loadCorpus(): Corpus {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(corpus.schemaVersion).toBe(1);
  expect(corpus.corpusId).toBe('query-fragment-link-corpus-v1');
  expect(corpus.agentId).toBe('docsmith');
  expect(corpus.checkerVersion).toBe(DOC_LINK_REGRESSIONS_VERSION);
  expect(corpus.scope).toMatch(/no network checks/i);
  const ids = corpus.cases.map((entry) => entry.id);
  expect(new Set(ids).size).toBe(ids.length);
  expect([...ids].sort()).toEqual([...REQUIRED_CASE_IDS].sort());
  for (const entry of corpus.cases) {
    for (const label of entry.expected) expect(label.caseId).toBe(entry.id);
  }
  return corpus;
}

function observe(caseId: string, result: ReturnType<typeof compareInternalDocLinkRegressions>) {
  return result.diagnostics.map((diagnostic) => ({ caseId, ...diagnostic }));
}

function reversed(snapshot: DocLinkRegressionSnapshot): DocLinkRegressionSnapshot {
  return { files: [...snapshot.files].reverse(), links: [...snapshot.links].reverse() };
}

describe('query-bearing internal documentation link corpus v1', () => {
  it('matches independent labels one to one and keeps unavailable cases separate', () => {
    const corpus = loadCorpus();
    const expectedScored: Observation[] = [];
    const actualScored: Observation[] = [];
    const expectedUnavailable: Observation[] = [];
    const actualUnavailable: Observation[] = [];

    for (const entry of corpus.cases) {
      const result = compareInternalDocLinkRegressions({ base: entry.base, head: entry.head });
      expect(result.validatorVersion).toBe(DOC_LINK_REGRESSIONS_VERSION);
      expect(result.evidenceLevel).toBe('static_tool');
      const actual = observe(entry.id, result);
      const actualPermuted = observe(
        entry.id,
        compareInternalDocLinkRegressions({
          base: reversed(entry.base),
          head: reversed(entry.head),
        }),
      );
      expect(actualPermuted).toEqual(actual);
      expect(JSON.stringify(result)).not.toMatch(/\?[^"\s]*|destination|token=/);

      const expectedScoredCase = entry.expected.filter((item) => item.status !== 'inconclusive');
      const actualScoredCase = actual.filter((item) => item.status !== 'inconclusive');
      const expectedUnavailableCase = entry.expected.filter(
        (item) => item.status === 'inconclusive',
      );
      const actualUnavailableCase = actual.filter((item) => item.status === 'inconclusive');
      expect(
        scoreOneToOne(expectedScoredCase, actualScoredCase),
        `${entry.id}: scored observations`,
      ).toMatchObject({
        truePositives: expectedScoredCase.length,
        falsePositives: 0,
        falseNegatives: 0,
      });
      expect(scoreOneToOne(expectedUnavailableCase, actualUnavailableCase)).toMatchObject({
        truePositives: expectedUnavailableCase.length,
        falsePositives: 0,
        falseNegatives: 0,
      });
      expectedScored.push(...expectedScoredCase);
      actualScored.push(...actualScoredCase);
      expectedUnavailable.push(...expectedUnavailableCase);
      actualUnavailable.push(...actualUnavailableCase);
    }

    expect(scoreOneToOne(expectedScored, actualScored)).toEqual({
      truePositives: 4,
      falsePositives: 0,
      falseNegatives: 0,
      precisionDenominator: 4,
      recallDenominator: 4,
      precision: 1,
      recall: 1,
    });
    expect(scoreOneToOne(expectedUnavailable, actualUnavailable)).toMatchObject({
      truePositives: 1,
      falsePositives: 0,
      falseNegatives: 0,
    });
    expect(actualUnavailable.map((item) => item.code)).toEqual(['unknown-anchors']);
  });

  it('makes a deliberately incorrect independent label fail with one extra and one missed observation', () => {
    const corpus = loadCorpus();
    const entry = corpus.cases.find((item) => item.id === 'lost-nested-page-query-fragment');
    expect(entry).toBeDefined();
    const actual = observe(
      entry!.id,
      compareInternalDocLinkRegressions({ base: entry!.base, head: entry!.head }),
    );
    const wrongLabel = entry!.expected.map((item) => ({
      ...item,
      code: 'missing-anchor' as const,
    }));
    expect(scoreOneToOne(wrongLabel, actual)).toMatchObject({
      truePositives: 0,
      falsePositives: 1,
      falseNegatives: 1,
      precision: 0,
      recall: 0,
    });
  });
});
