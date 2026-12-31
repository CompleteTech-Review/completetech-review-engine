import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { projectTestPilotRetryOutcomes } from '../src/testpilot-retry-outcomes.js';

type EvidenceLevel = 'model_inferred' | 'static_tool' | 'test_reproduced' | 'runtime_verified';

type PromotionLabel = {
  findingId: string;
  resultingLevel: EvidenceLevel;
};

type ScopedPromotion = PromotionLabel & { caseId: string };

type CorpusInput = {
  scope: { installationId: number; repositoryId: number; headSha: string };
  findings: Array<{ id: string; evidenceLevel: EvidenceLevel }>;
  attempts: Array<{
    installationId: number;
    repositoryId: number;
    headSha: string;
    runId: string;
    suiteId: string;
    testId: string;
    attemptId: string;
    attemptNumber: number;
    attemptCount: number;
    finalAttemptId: string;
    kind: string;
    tier: 1 | 2;
    source: string;
    outcome: string;
    matchedFindingId: string | null;
  }>;
};

type CompleteCase = {
  id: string;
  description: string;
  input: CorpusInput;
  expectedPromotions: PromotionLabel[];
};

type IncompleteCase = {
  id: string;
  description: string;
  expectedError: string;
  input: CorpusInput;
};

type Corpus = {
  schemaVersion: string;
  description: string;
  cases: CompleteCase[];
  incompleteCases: IncompleteCase[];
};

type Score = {
  truePositives: number;
  falsePositives: number;
  falseNegatives: number;
  precision: number;
  recall: number;
};

const requiredCompleteCaseIds = [
  'confirmed-failure-shared-suites',
  'failure-then-pass-shared-suites',
  'skipped-final-attempt',
  'coverage-context-only',
  'clean-run',
] as const;

const requiredIncompleteCaseIds = [
  'incomplete-missing-final-attempt',
  'incomplete-missing-earlier-attempt',
  'incomplete-inconsistent-final-marker',
] as const;

const corpusPath = new URL(
  '../../../fixtures/evaluation/testpilot-final-attempt-corpus-v1/corpus.json',
  import.meta.url,
);

function assertExactIds(ids: string[], required: readonly string[], label: string): void {
  if (ids.length === 0) throw new Error(`Empty ${label}`);
  const unique = new Set(ids);
  if (
    unique.size !== ids.length ||
    unique.size !== required.length ||
    required.some((id) => !unique.has(id))
  ) {
    throw new Error(`Missing, duplicate, or unexpected ${label} case ID`);
  }
}

function scoreOneToOne(expected: ScopedPromotion[], actual: ScopedPromotion[]): Score {
  const remaining = [...expected];
  let truePositives = 0;
  let falsePositives = 0;
  for (const promotion of actual) {
    const index = remaining.findIndex(
      (label) =>
        label.caseId === promotion.caseId &&
        label.findingId === promotion.findingId &&
        label.resultingLevel === promotion.resultingLevel,
    );
    if (index === -1) {
      falsePositives++;
    } else {
      truePositives++;
      remaining.splice(index, 1);
    }
  }
  const falseNegatives = remaining.length;
  return {
    truePositives,
    falsePositives,
    falseNegatives,
    precision:
      truePositives + falsePositives === 0 ? 1 : truePositives / (truePositives + falsePositives),
    recall:
      truePositives + falseNegatives === 0 ? 1 : truePositives / (truePositives + falseNegatives),
  };
}

function evaluateCompleteCases(cases: CompleteCase[]): Score {
  assertExactIds(
    cases.map((entry) => entry.id),
    requiredCompleteCaseIds,
    'complete corpus',
  );
  const expected: ScopedPromotion[] = [];
  const actual: ScopedPromotion[] = [];
  for (const entry of cases) {
    const before = new Map(
      entry.input.findings.map((finding) => [finding.id, finding.evidenceLevel]),
    );
    const projected = projectTestPilotRetryOutcomes(entry.input);
    for (const label of entry.expectedPromotions) {
      expected.push({ caseId: entry.id, ...label });
    }
    for (const finding of projected.findings) {
      if (finding.evidenceLevel !== before.get(finding.id)) {
        actual.push({
          caseId: entry.id,
          findingId: finding.id,
          resultingLevel: finding.evidenceLevel,
        });
      }
    }
  }
  return scoreOneToOne(expected, actual);
}

function evaluateIncompleteCases(cases: IncompleteCase[]) {
  assertExactIds(
    cases.map((entry) => entry.id),
    requiredIncompleteCaseIds,
    'incomplete corpus',
  );
  const rejected: Array<{ id: string; error: string }> = [];
  for (const entry of cases) {
    let message: string | null = null;
    try {
      projectTestPilotRetryOutcomes(entry.input);
    } catch (error) {
      message = error instanceof Error ? error.message : String(error);
    }
    if (message === null) {
      throw new Error(`Incomplete case ${entry.id} was not rejected`);
    }
    expect(message).toContain(entry.expectedError);
    rejected.push({ id: entry.id, error: message });
  }
  return rejected;
}

const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;

describe('TestPilot final-attempt synthetic corpus v1', () => {
  it('scores complete retry-outcome promotions one to one regardless of attempt order', () => {
    expect(corpus.schemaVersion).toBe('testpilot-final-attempt-corpus-v1');
    const score = evaluateCompleteCases(corpus.cases);
    const reversedCases = corpus.cases.map((entry) => ({
      ...entry,
      input: {
        ...entry.input,
        attempts: [...entry.input.attempts].reverse(),
      },
    }));
    const reversedScore = evaluateCompleteCases(reversedCases);
    console.info('TestPilot final-attempt corpus score:', JSON.stringify(score));

    expect(score).toEqual({
      truePositives: 1,
      falsePositives: 0,
      falseNegatives: 0,
      precision: 1,
      recall: 1,
    });
    expect(reversedScore).toEqual(score);
  });

  it('checks incomplete histories separately so missing observations are not scored as clean negatives', () => {
    const rejected = evaluateIncompleteCases(corpus.incompleteCases);
    console.info('TestPilot incomplete histories rejected:', JSON.stringify(rejected));
    expect(rejected).toHaveLength(requiredIncompleteCaseIds.length);
  });

  it('reports a miss and an extra for a changed label, handles duplicates one to one, and enforces stable case IDs', () => {
    const perturbed = structuredClone(corpus.cases);
    perturbed[0]!.expectedPromotions[0]!.resultingLevel = 'runtime_verified';
    expect(evaluateCompleteCases(perturbed)).toEqual({
      truePositives: 0,
      falsePositives: 1,
      falseNegatives: 1,
      precision: 0,
      recall: 0,
    });

    const single: ScopedPromotion = {
      caseId: 'confirmed-failure-shared-suites',
      findingId: 'finding-confirmed-retry',
      resultingLevel: 'test_reproduced',
    };
    expect(scoreOneToOne([single], [single, single])).toEqual({
      truePositives: 1,
      falsePositives: 1,
      falseNegatives: 0,
      precision: 0.5,
      recall: 1,
    });

    expect(() => evaluateCompleteCases([])).toThrow('Empty complete corpus');
    expect(() =>
      evaluateCompleteCases(corpus.cases.filter((entry) => entry.id !== 'clean-run')),
    ).toThrow('Missing, duplicate, or unexpected complete corpus case ID');
    expect(() => evaluateIncompleteCases([])).toThrow('Empty incomplete corpus');
  });
});
