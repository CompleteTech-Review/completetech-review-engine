import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { evaluateTestPilotCi } from '../src/test-pilot-ci.js';

const corpus = JSON.parse(
  readFileSync(
    new URL(
      '../../../fixtures/evaluation/testpilot-context-attribution-corpus-v1/corpus.json',
      import.meta.url,
    ),
    'utf8',
  ),
) as Corpus;

type EvidenceLevel = 'model_inferred' | 'static_tool' | 'test_reproduced' | 'runtime_verified';
interface ExpectedFinding {
  id: string;
  evidenceLevel: EvidenceLevel;
  card: string;
}
interface CorpusCase {
  id: string;
  revision: string;
  findings: { id: string; evidenceLevel: EvidenceLevel }[];
  evidence: {
    id: string;
    kind: 'test-runs' | 'coverage' | 'check-run';
    tier: 1 | 2;
    source: 'test' | 'runtime' | 'context';
    outcome: 'failed' | 'passed' | 'skipped';
    matchedFindingId: string | null;
  }[];
  expected: { findings: ExpectedFinding[]; summary: string };
}
interface Corpus {
  version: number;
  scope: { installationId: number; repositoryId: number; headSha: string };
  cases: CorpusCase[];
}

const expectedPromotionIds = new Set(['seeded-test-failure', 'seeded-runtime-failure']);
const rank: Record<EvidenceLevel, number> = {
  model_inferred: 0,
  static_tool: 1,
  test_reproduced: 2,
  runtime_verified: 3,
};
const promotions = (initial: CorpusCase['findings'], actual: readonly ExpectedFinding[]) => {
  const initialById = new Map(initial.map((finding) => [finding.id, finding.evidenceLevel]));
  return actual
    .filter(({ id, evidenceLevel }) => rank[evidenceLevel] > rank[initialById.get(id)!])
    .map(({ id }) => id);
};

function assertOneToOne(expected: readonly object[], actual: readonly object[]): void {
  expect(actual).toHaveLength(expected.length);
  expect(actual).toEqual(expected);
}

function replay(testCase: CorpusCase) {
  return evaluateTestPilotCi({
    scope: corpus.scope,
    complete: true,
    findings: testCase.findings,
    evidence: testCase.evidence.map((record) => ({ ...corpus.scope, ...record })),
  });
}

describe('TestPilot context attribution evaluation corpus', () => {
  it('replays seeded, corrected and independent clean revisions against independent labels', () => {
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map(({ id }) => id)).toEqual([
      'seeded-mixed-evidence',
      'corrected-no-failed-tests',
      'independent-clean-revision',
    ]);
    expect(corpus.cases.map(({ revision }) => revision)).toEqual([
      'seeded',
      'corrected',
      'independent-clean',
    ]);

    let truePositives = 0;
    let falsePositives = 0;
    let falseNegatives = 0;
    for (const testCase of corpus.cases) {
      const actual = replay(testCase);
      assertOneToOne(testCase.expected.findings, actual.findings);
      expect(actual.summary).toBe(testCase.expected.summary);
      const expectedIds = testCase.expected.findings
        .filter(
          ({ id, evidenceLevel }) =>
            expectedPromotionIds.has(id) &&
            (evidenceLevel === 'test_reproduced' || evidenceLevel === 'runtime_verified'),
        )
        .map(({ id }) => id);
      const actualIds = promotions(testCase.findings, actual.findings);
      truePositives += actualIds.filter((id) => expectedIds.includes(id)).length;
      falsePositives += actualIds.filter((id) => !expectedIds.includes(id)).length;
      falseNegatives += expectedIds.filter((id) => !actualIds.includes(id)).length;
    }

    expect({
      precision: truePositives / (truePositives + falsePositives),
      recall: truePositives / (truePositives + falseNegatives),
      truePositives,
      falsePositives,
      falseNegatives,
      unscoredRejectedInputs: 2,
    }).toEqual({
      precision: 1,
      recall: 1,
      truePositives: 2,
      falsePositives: 0,
      falseNegatives: 0,
      unscoredRejectedInputs: 2,
    });
  });

  it('rejects stale heads and duplicate evidence before scoring', () => {
    const seeded = corpus.cases[0]!;
    const stale = {
      scope: corpus.scope,
      complete: true as const,
      findings: seeded.findings,
      evidence: seeded.evidence.map((record, index) => ({
        ...corpus.scope,
        ...record,
        ...(index === 0 ? { headSha: 'b'.repeat(40) } : {}),
      })),
    };
    const duplicate = {
      scope: corpus.scope,
      complete: true as const,
      findings: seeded.findings,
      evidence: [
        ...seeded.evidence.map((record) => ({ ...corpus.scope, ...record })),
        { ...corpus.scope, ...seeded.evidence[0]! },
      ],
    };
    expect(() => evaluateTestPilotCi(stale)).toThrow('Evidence scope mismatch');
    expect(() => evaluateTestPilotCi(duplicate)).toThrow('Duplicate finding or evidence ID');
  });

  it('fails one-to-one matching when an independently written finding label is perturbed', () => {
    const expected = corpus.cases[0]!.expected.findings;
    const perturbed = expected.map((finding, index) =>
      index === 0 ? { ...finding, evidenceLevel: 'runtime_verified' as const } : finding,
    );
    expect(() => assertOneToOne(expected, perturbed)).toThrow();
  });
});
