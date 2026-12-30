import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  JOURNEY_RECOVERY_PATHS_VERSION,
  compareJourneyRecoveryPaths,
  type JourneyRecoveryFinding,
  type JourneyRecoveryRevision,
} from '../src/journey-recovery-paths.js';

type Case = {
  id: string;
  description: string;
  scored: boolean;
  previous: JourneyRecoveryRevision;
  head: JourneyRecoveryRevision;
  expected: JourneyRecoveryFinding[];
};
type Corpus = {
  schemaVersion: number;
  corpusId: string;
  agentId: string;
  checkerVersion: string;
  scope: string;
  cases: Case[];
};

const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/journey-retry-corpus-v1/corpus.json', import.meta.url),
);
const requiredIds = [
  'checkout-retry-loss-with-success-surviving',
  'account-conditional-return-loss-same-state-ids',
  'cycle-keeps-valid-exit',
  'incomplete-revision-unscored',
  'checkout-retry-corrected',
  'independent-clean-flow-changes',
];

function identity(finding: JourneyRecoveryFinding): string {
  return JSON.stringify([
    finding.flowId,
    finding.errorStateId,
    finding.destinationKind,
    finding.destinationStateId,
    finding.priorReachability,
    finding.source?.path ?? null,
    finding.source?.line ?? null,
    finding.evidenceLevel,
  ]);
}

function score(
  actual: readonly JourneyRecoveryFinding[],
  expected: readonly JourneyRecoveryFinding[],
) {
  const remaining = expected.map(identity);
  let truePositives = 0;
  for (const finding of actual) {
    const index = remaining.indexOf(identity(finding));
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
    precision: precisionDenominator ? truePositives / precisionDenominator : null,
    recall: recallDenominator ? truePositives / recallDenominator : null,
  };
}

function validateCaseIds(cases: readonly Pick<Case, 'id'>[], required: readonly string[]) {
  const ids = cases.map(({ id }) => id);
  if (ids.some((id) => !id) || new Set(ids).size !== ids.length)
    throw new Error('case IDs must be present and unique');
  if (required.some((id) => !ids.includes(id)) || ids.some((id) => !required.includes(id)))
    throw new Error('case IDs do not match the required corpus');
}

function loadCorpus(): Corpus {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(corpus.schemaVersion).toBe(1);
  expect(corpus.corpusId).toBe('journey-retry-corpus-v1');
  expect(corpus.agentId).toBe('journey-wise');
  expect(corpus.checkerVersion).toBe(JOURNEY_RECOVERY_PATHS_VERSION);
  validateCaseIds(corpus.cases, requiredIds);
  return corpus;
}

describe('JourneyWise retry corpus v1', () => {
  it('replays every versioned fixture and scores exact flow, state, and destination attribution', () => {
    const corpus = loadCorpus();
    const scoredExpected: JourneyRecoveryFinding[] = [];
    const scoredActual: JourneyRecoveryFinding[] = [];
    const unscoredCases: string[] = [];

    for (const entry of corpus.cases) {
      const actual = compareJourneyRecoveryPaths({
        previous: entry.previous,
        head: entry.head,
      }).findings;
      if (!entry.scored) {
        unscoredCases.push(entry.id);
        expect(actual, `${entry.id}: incomplete case must not make findings`).toEqual([]);
        continue;
      }
      const caseScore = score(actual, entry.expected);
      expect(caseScore.falsePositives, `${entry.id}: unexpected finding`).toBe(0);
      expect(caseScore.falseNegatives, `${entry.id}: missing finding`).toBe(0);
      scoredExpected.push(...entry.expected);
      scoredActual.push(...actual);
    }

    const measured = score(scoredActual, scoredExpected);
    const report = { ...measured, unscoredCases };
    console.info('journey-retry-corpus-v1 score', report);
    expect(report).toEqual({
      truePositives: 2,
      falsePositives: 0,
      falseNegatives: 0,
      precision: 1,
      recall: 1,
      unscoredCases: ['incomplete-revision-unscored'],
    });
  });

  it('rejects missing and repeated case IDs', () => {
    expect(() => validateCaseIds([{ id: 'one' }], ['one', 'two'])).toThrow(/required corpus/);
    expect(() => validateCaseIds([{ id: 'one' }, { id: 'one' }], ['one', 'two'])).toThrow(
      /present and unique/,
    );
  });

  it('scores a wrong label as one false positive and one missed expected finding', () => {
    const corpus = loadCorpus();
    const entry = corpus.cases.find(
      ({ id }) => id === 'checkout-retry-loss-with-success-surviving',
    );
    expect(entry).toBeDefined();
    const actual = compareJourneyRecoveryPaths({
      previous: entry!.previous,
      head: entry!.head,
    }).findings;
    const wrong = entry!.expected.map((finding) => ({ ...finding, flowId: 'wrong-flow' }));
    expect(score(actual, wrong)).toEqual({
      truePositives: 0,
      falsePositives: 1,
      falseNegatives: 1,
      precision: 0,
      recall: 0,
    });
    expect(score([...actual, ...actual], entry!.expected)).toMatchObject({
      truePositives: 1,
      falsePositives: 1,
      falseNegatives: 0,
      precision: 0.5,
      recall: 1,
    });
  });
});
