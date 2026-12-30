import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  detectScenarioExampleRowLoss,
  SCENARIO_EXAMPLE_ROW_LOSS_VERSION,
  type ScenarioExampleInventory,
  type ScenarioExampleRowLoss,
} from '../src/scenario-example-row-loss.js';

type ExpectedResult = {
  status: 'complete' | 'incomplete';
  losses: ScenarioExampleRowLoss[];
};

type CorpusCase = {
  id: string;
  classification: 'determinate' | 'unknown';
  reason?: string;
  description: string;
  previous: ScenarioExampleInventory;
  current: ScenarioExampleInventory;
  expected: ExpectedResult;
};

type Corpus = {
  schemaVersion: number;
  corpusId: string;
  agentId: string;
  checkerVersion: string;
  scope: string;
  cases: CorpusCase[];
};

type LossObservation = {
  caseId: string;
  loss: ScenarioExampleRowLoss;
};

type ScoreSummary = {
  truePositives: number;
  falsePositives: number;
  falseNegatives: number;
  precisionDenominator: number;
  recallDenominator: number;
  precision: number | null;
  recall: number | null;
};

const corpusPath = fileURLToPath(
  new URL(
    '../../../fixtures/evaluation/outline-row-retention-corpus-v1/corpus.json',
    import.meta.url,
  ),
);

const REQUIRED_CASE_IDS = [
  'deleted-example-row',
  'retained-row-partial-reference-loss',
  'identical-row-keys-separate-blocks',
  'equivalent-reordered-shifted-lines',
  'incomplete-expansion-unknown',
  'incomplete-inventory-unknown',
  'ambiguous-target-unknown',
] as const;

function canonicalizeReferences(references: ScenarioExampleRowLoss['references']) {
  return [...references]
    .map((ref) => ({ kind: ref.kind, identifier: ref.identifier }))
    .sort((a, b) => {
      const ak = `${a.kind}:${a.identifier}`;
      const bk = `${b.kind}:${b.identifier}`;
      return ak < bk ? -1 : ak > bk ? 1 : 0;
    });
}

function lossIdentity(observation: LossObservation): string {
  const { caseId, loss } = observation;
  const loc = loss.previousLocation;
  return JSON.stringify([
    caseId,
    loss.outlineKey,
    loss.examplesKey,
    loss.exampleKey,
    canonicalizeReferences(loss.references),
    loc.path,
    loc.outlineLine,
    loc.examplesLine,
    loc.rowLine,
    loc.scenario,
    loc.examplesName ?? null,
    loss.evidenceLevel,
  ]);
}

function scoreOneToOne(
  expected: readonly LossObservation[],
  actual: readonly LossObservation[],
): ScoreSummary {
  const remaining = expected.map(lossIdentity);
  let truePositives = 0;
  for (const observation of actual) {
    const index = remaining.indexOf(lossIdentity(observation));
    if (index < 0) continue;
    truePositives += 1;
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

function assertPerfectScore(summary: ScoreSummary, label: string) {
  if (
    summary.falsePositives > 0 ||
    summary.falseNegatives > 0 ||
    summary.precision !== 1 ||
    summary.recall !== 1
  ) {
    throw new Error(`${label}: expected perfect determinate score, got ${JSON.stringify(summary)}`);
  }
}

function loadCorpus(): Corpus {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(corpus.schemaVersion).toBe(1);
  expect(corpus.corpusId).toBe('outline-row-retention-corpus-v1');
  expect(corpus.agentId).toBe('spectrace');
  expect(corpus.checkerVersion).toBe(SCENARIO_EXAMPLE_ROW_LOSS_VERSION);
  expect(corpus.scope).toMatch(/outline parsing/i);
  expect(corpus.scope).toMatch(/placeholder validation/i);
  const ids = corpus.cases.map((entry) => entry.id);
  expect(new Set(ids).size).toBe(ids.length);
  expect([...ids].sort()).toEqual([...REQUIRED_CASE_IDS].sort());
  return corpus;
}

function replayCorpus(corpus: Corpus) {
  const expectedDeterminate: LossObservation[] = [];
  const actualDeterminate: LossObservation[] = [];
  const unknowns: Array<{ id: string; status: 'complete' | 'incomplete'; matched: boolean }> = [];

  for (const entry of corpus.cases) {
    const result = detectScenarioExampleRowLoss({
      previous: entry.previous,
      current: entry.current,
    });
    expect(result.version, entry.id).toBe(SCENARIO_EXAMPLE_ROW_LOSS_VERSION);
    expect(result.status, entry.id).toBe(entry.expected.status);
    expect(result.losses, entry.id).toEqual(entry.expected.losses);

    if (entry.classification === 'unknown') {
      expect(entry.expected.status, entry.id).toBe('incomplete');
      expect(entry.expected.losses, entry.id).toEqual([]);
      unknowns.push({
        id: entry.id,
        status: result.status,
        matched: result.status === 'incomplete' && result.losses.length === 0,
      });
      continue;
    }

    expect(entry.expected.status, entry.id).toBe('complete');
    for (const loss of result.losses) {
      expect(loss.evidenceLevel, `${entry.id}: evidenceLevel`).toBe('model_inferred');
    }
    expectedDeterminate.push(...entry.expected.losses.map((loss) => ({ caseId: entry.id, loss })));
    actualDeterminate.push(...result.losses.map((loss) => ({ caseId: entry.id, loss })));
  }

  return {
    expectedDeterminate,
    actualDeterminate,
    determinateScore: scoreOneToOne(expectedDeterminate, actualDeterminate),
    unknowns,
  };
}

describe('outline row retention corpus v1', () => {
  it('replays synthetic fixtures with exact results, evidence attribution, and separate unknown reporting', () => {
    const corpus = loadCorpus();
    const report = replayCorpus(corpus);

    console.info('Outline row retention corpus v1 metrics', {
      determinate: report.determinateScore,
      unknownCount: report.unknowns.length,
      unknownMatched: report.unknowns.filter((item) => item.matched).length,
      unknownCases: report.unknowns.map((item) => item.id),
    });

    expect(report.determinateScore).toEqual({
      truePositives: 3,
      falsePositives: 0,
      falseNegatives: 0,
      precisionDenominator: 3,
      recallDenominator: 3,
      precision: 1,
      recall: 1,
    });
    assertPerfectScore(report.determinateScore, 'outline-row-retention-corpus-v1');

    expect(report.unknowns).toEqual([
      { id: 'incomplete-expansion-unknown', status: 'incomplete', matched: true },
      { id: 'incomplete-inventory-unknown', status: 'incomplete', matched: true },
      { id: 'ambiguous-target-unknown', status: 'incomplete', matched: true },
    ]);
  });

  it('fails the score gate when a positive loss is missed', () => {
    const corpus = loadCorpus();
    const { expectedDeterminate, actualDeterminate } = replayCorpus(corpus);

    const missedPositive = actualDeterminate.slice(1);
    const missedScore = scoreOneToOne(expectedDeterminate, missedPositive);
    expect(missedScore).toEqual({
      truePositives: 2,
      falsePositives: 0,
      falseNegatives: 1,
      precisionDenominator: 2,
      recallDenominator: 3,
      precision: 1,
      recall: 2 / 3,
    });
    expect(() => assertPerfectScore(missedScore, 'missed-positive')).toThrow(
      /expected perfect determinate score/i,
    );
  });

  it('fails the score gate when a spurious loss is reported', () => {
    const corpus = loadCorpus();
    const { expectedDeterminate, actualDeterminate } = replayCorpus(corpus);

    const spurious: LossObservation = {
      caseId: 'equivalent-reordered-shifted-lines',
      loss: {
        outlineKey: 'mfa-login',
        examplesKey: 'totp',
        exampleKey: 'valid-code',
        references: [{ kind: 'issue', identifier: 'acme/auth#401' }],
        previousLocation: {
          path: 'features/auth/mfa-login.feature',
          outlineLine: 6,
          examplesLine: 15,
          rowLine: 17,
          scenario: 'Verify multi-factor challenge',
          examplesName: 'time-based tokens',
        },
        evidenceLevel: 'model_inferred',
      },
    };
    const spuriousScore = scoreOneToOne(expectedDeterminate, [...actualDeterminate, spurious]);
    expect(spuriousScore).toEqual({
      truePositives: 3,
      falsePositives: 1,
      falseNegatives: 0,
      precisionDenominator: 4,
      recallDenominator: 3,
      precision: 0.75,
      recall: 1,
    });
    expect(() => assertPerfectScore(spuriousScore, 'spurious-loss')).toThrow(
      /expected perfect determinate score/i,
    );
  });
});
