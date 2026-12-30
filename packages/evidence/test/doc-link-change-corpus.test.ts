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
  new URL('../../../fixtures/evaluation/doc-link-change-corpus-v1/corpus.json', import.meta.url),
);
const REQUIRED_CASE_IDS = [
  'new-broken-relative-link',
  'pre-existing-error-moved',
  'removed-anchor-two-fragments',
  'corrected-link',
  'unknown-anchor-inventories',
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
  expect(corpus.corpusId).toBe('doc-link-change-corpus-v1');
  expect(corpus.agentId).toBe('docsmith');
  expect(corpus.checkerVersion).toBe(DOC_LINK_REGRESSIONS_VERSION);
  expect(corpus.scope).toMatch(/network checks are excluded/i);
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

describe('DocSmith internal documentation link change corpus v1', () => {
  it('requires exact case coverage and matches independently labeled observations one to one', () => {
    const corpus = loadCorpus();
    const expectedAll: Observation[] = [];
    const actualAll: Observation[] = [];
    const expectedUnavailable: Observation[] = [];
    const actualUnavailable: Observation[] = [];

    for (const entry of corpus.cases) {
      const result = compareInternalDocLinkRegressions({ base: entry.base, head: entry.head });
      expect(result.validatorVersion).toBe(DOC_LINK_REGRESSIONS_VERSION);
      expect(result.evidenceLevel).toBe('static_tool');
      const actual = observe(entry.id, result);
      const expectedScored = entry.expected.filter((item) => item.status !== 'inconclusive');
      const actualScored = actual.filter((item) => item.status !== 'inconclusive');
      const expectedUnavailableCase = entry.expected.filter(
        (item) => item.status === 'inconclusive',
      );
      const actualUnavailableCase = actual.filter((item) => item.status === 'inconclusive');
      expect(
        scoreOneToOne(expectedScored, actualScored),
        `${entry.id}: scored observations`,
      ).toEqual({
        truePositives: expectedScored.length,
        falsePositives: 0,
        falseNegatives: 0,
        precisionDenominator: expectedScored.length,
        recallDenominator: expectedScored.length,
        precision: expectedScored.length ? 1 : null,
        recall: expectedScored.length ? 1 : null,
      });
      expect(
        scoreOneToOne(expectedUnavailableCase, actualUnavailableCase),
        `${entry.id}: unavailable observations`,
      ).toMatchObject({
        truePositives: expectedUnavailableCase.length,
        falsePositives: 0,
        falseNegatives: 0,
      });
      expectedAll.push(...expectedScored);
      actualAll.push(...actualScored);
      expectedUnavailable.push(...expectedUnavailableCase);
      actualUnavailable.push(...actualUnavailableCase);
    }

    expect(scoreOneToOne(expectedAll, actualAll)).toEqual({
      truePositives: 3,
      falsePositives: 0,
      falseNegatives: 0,
      precisionDenominator: 3,
      recallDenominator: 3,
      precision: 1,
      recall: 1,
    });
    expect(scoreOneToOne(expectedUnavailable, actualUnavailable)).toMatchObject({
      truePositives: 2,
      falsePositives: 0,
      falseNegatives: 0,
    });
    expect(actualUnavailable.map((item) => item.code).sort()).toEqual([
      'missing-anchor',
      'unknown-anchors',
    ]);
  });

  it('makes a wrong independent label fail with one extra observation and one miss', () => {
    const corpus = loadCorpus();
    const entry = corpus.cases.find((item) => item.id === 'new-broken-relative-link');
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
