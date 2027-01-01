import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { DESIGN_TOKEN_FALLBACKS_VERSION } from '../src/design-token-fallbacks.js';
import {
  TOKEN_FALLBACK_SELECTION_DRIFT_VERSION,
  compareTokenFallbackSelectionDrift,
  type TokenFallbackSelectionDriftInput,
} from '../src/token-fallback-selection-drift.js';

type ExpectedFinding = {
  theme: string;
  id: string;
  classification: string;
  baseStatus: string;
  headStatus: string;
  baseReference?: string;
  headReference?: string;
};
type CorpusCase = TokenFallbackSelectionDriftInput & {
  id: string;
  kind: 'defect' | 'clean';
  expected: ExpectedFinding[];
};
type Corpus = {
  version: number;
  corpusId: string;
  comparatorVersion: string;
  evaluatorVersion: string;
  cases: CorpusCase[];
};

const corpusPath = fileURLToPath(
  new URL(
    '../../../fixtures/evaluation/visual-fallback-substitution-v1/corpus.json',
    import.meta.url,
  ),
);

function findingKey(finding: ExpectedFinding): string {
  return JSON.stringify([
    finding.theme,
    finding.id,
    finding.classification,
    finding.baseStatus,
    finding.headStatus,
    finding.baseReference ?? null,
    finding.headReference ?? null,
  ]);
}

function scoreOneToOne(expected: readonly ExpectedFinding[], actual: readonly ExpectedFinding[]) {
  const remaining = expected.map(findingKey);
  let truePositives = 0;
  for (const finding of actual) {
    const index = remaining.indexOf(findingKey(finding));
    if (index < 0) continue;
    truePositives++;
    remaining.splice(index, 1);
  }
  const falsePositives = actual.length - truePositives;
  const falseNegatives = remaining.length;
  return {
    truePositives,
    falsePositives,
    falseNegatives,
    precision: actual.length ? truePositives / actual.length : 1,
    recall: expected.length ? truePositives / expected.length : 1,
  };
}

function loadCorpus(): Corpus {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(corpus.version).toBe(1);
  expect(corpus.corpusId).toBe('visual-fallback-substitution-v1');
  expect(corpus.comparatorVersion).toBe(TOKEN_FALLBACK_SELECTION_DRIFT_VERSION);
  expect(corpus.evaluatorVersion).toBe(DESIGN_TOKEN_FALLBACKS_VERSION);
  const ids = corpus.cases.map(({ id }) => id);
  expect(new Set(ids).size).toBe(ids.length);
  return corpus;
}

describe('VisualGuard fallback substitution corpus v1', () => {
  it('scores exact comparator findings one to one and keeps clean cases clean', () => {
    const corpus = loadCorpus();
    const expectedDefects: ExpectedFinding[] = [];
    const actualDefects: ExpectedFinding[] = [];
    const cleanCaseFindings: ExpectedFinding[] = [];

    for (const item of corpus.cases) {
      const report = compareTokenFallbackSelectionDrift({ base: item.base, head: item.head });
      expect(report.comparatorVersion).toBe(corpus.comparatorVersion);
      expect(report.evaluatorVersion).toBe(corpus.evaluatorVersion);
      expect(report.evidenceLevel).toBe('static_tool');

      const actual = report.findings.map((finding) => ({
        theme: finding.theme,
        id: finding.id,
        classification: finding.classification,
        baseStatus: finding.base.status,
        headStatus: finding.head.status,
        ...(finding.base.reference !== undefined ? { baseReference: finding.base.reference } : {}),
        ...(finding.head.reference !== undefined ? { headReference: finding.head.reference } : {}),
      }));
      expect(scoreOneToOne(item.expected, actual), `${item.id}: exact labels`).toEqual({
        truePositives: item.expected.length,
        falsePositives: 0,
        falseNegatives: 0,
        precision: 1,
        recall: 1,
      });

      if (item.kind === 'clean') cleanCaseFindings.push(...actual);
      else {
        expectedDefects.push(...item.expected);
        actualDefects.push(...actual);
      }

      if (item.id === 'reference-to-literal-and-literal-to-reference') {
        expect(JSON.stringify(report)).not.toContain('PRIVATE_BASE_LITERAL');
        expect(JSON.stringify(report)).not.toContain('PRIVATE_HEAD_LITERAL');
      }
    }

    expect(scoreOneToOne(expectedDefects, actualDefects)).toEqual({
      truePositives: expectedDefects.length,
      falsePositives: 0,
      falseNegatives: 0,
      precision: 1,
      recall: 1,
    });
    expect(cleanCaseFindings).toEqual([]);
  });
});
