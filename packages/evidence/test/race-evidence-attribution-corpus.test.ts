import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { assessRaceWatchFindings } from '../src/racewatch-finding-projection.js';
import type { RaceWatchLevel, RaceWatchObservation } from '../src/race-watch.js';

interface CorpusFinding {
  fingerprint: string;
  evidenceLevel: RaceWatchLevel;
}

interface CorpusCase {
  id: string;
  kind: 'positive' | 'clean';
  complete: boolean;
  findings: CorpusFinding[];
  observations: Omit<RaceWatchObservation, 'installationId' | 'repositoryId' | 'headSha'>[];
  expectedCard?: string;
  expected: CorpusFinding[];
}

const corpus = JSON.parse(
  readFileSync(
    fileURLToPath(
      new URL(
        '../../../fixtures/evaluation/race-evidence-attribution-v1/corpus.json',
        import.meta.url,
      ),
    ),
    'utf8',
  ),
) as {
  version: number;
  scope: { installationId: number; repositoryId: number; headSha: string };
  cases: CorpusCase[];
};

const levels: readonly RaceWatchLevel[] = [
  'model_inferred',
  'static_tool',
  'test_reproduced',
  'runtime_verified',
];
const rank = (level: RaceWatchLevel) => levels.indexOf(level);
const pairKey = ({ fingerprint, evidenceLevel }: CorpusFinding) =>
  `${fingerprint}\0${evidenceLevel}`;

describe('RaceWatch evidence attribution corpus v1', () => {
  it('runs the real collection assessor and scores exact fingerprint and evidence-level matches', () => {
    expect(corpus.version).toBe(1);
    let truePositives = 0;
    let falsePositives = 0;
    let falseNegatives = 0;
    let cleanCaseFalsePositives = 0;

    for (const testCase of corpus.cases) {
      const findings = testCase.findings.map((finding) => ({
        ...finding,
        headSha: corpus.scope.headSha,
      }));
      const observations = testCase.observations.map((observation) => ({
        ...corpus.scope,
        ...observation,
      }));
      const result = assessRaceWatchFindings(corpus.scope, findings, {
        complete: testCase.complete,
        items: observations,
      });
      const expected = testCase.expected.map((finding) => ({
        ...finding,
        headSha: corpus.scope.headSha,
      }));
      expect(result.findings, testCase.id).toEqual(expected);
      if (testCase.expectedCard) expect(result.card, testCase.id).toBe(testCase.expectedCard);
      expect(result.summary, testCase.id).toBe(result.card);

      const baselineByFingerprint = new Map(
        testCase.findings.map((finding) => [finding.fingerprint, finding.evidenceLevel]),
      );
      const actualPromotions = result.findings
        .filter(
          (finding) =>
            rank(finding.evidenceLevel) > rank(baselineByFingerprint.get(finding.fingerprint)!),
        )
        .map(({ fingerprint, evidenceLevel }) => ({ fingerprint, evidenceLevel }));
      const expectedPromotions = expected
        .filter(
          (finding) =>
            rank(finding.evidenceLevel) > rank(baselineByFingerprint.get(finding.fingerprint)!),
        )
        .map(({ fingerprint, evidenceLevel }) => ({ fingerprint, evidenceLevel }));
      const remaining = new Map<string, number>();
      for (const label of expectedPromotions)
        remaining.set(pairKey(label), (remaining.get(pairKey(label)) ?? 0) + 1);
      for (const prediction of actualPromotions) {
        const key = pairKey(prediction);
        const count = remaining.get(key) ?? 0;
        if (count > 0) {
          truePositives += 1;
          remaining.set(key, count - 1);
        } else {
          falsePositives += 1;
          if (testCase.kind === 'clean') cleanCaseFalsePositives += 1;
        }
      }
      for (const count of remaining.values()) falseNegatives += count;
    }

    const precision = truePositives / (truePositives + falsePositives);
    const recall = truePositives / (truePositives + falseNegatives);
    expect({
      truePositives,
      falsePositives,
      falseNegatives,
      precision,
      recall,
      cleanCaseFalsePositives,
    }).toEqual({
      truePositives: 3,
      falsePositives: 0,
      falseNegatives: 0,
      precision: 1,
      recall: 1,
      cleanCaseFalsePositives: 0,
    });
  });

  it('rejects mixed finding heads outside the score', () => {
    const finding = corpus.cases[0]!.findings[0]!;
    expect(() =>
      assessRaceWatchFindings(
        corpus.scope,
        [
          { ...finding, headSha: corpus.scope.headSha },
          { ...corpus.cases[0]!.findings[1]!, headSha: 'b'.repeat(40) },
        ],
        { complete: true, items: [] },
      ),
    ).toThrow();
  });
});
