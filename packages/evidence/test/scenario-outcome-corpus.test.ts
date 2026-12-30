import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  GHERKIN_STEP_OUTCOMES_VERSION,
  compareGherkinStepOutcomes,
  type GherkinInconclusiveReason,
  type GherkinStepOutcomesRevisionInput,
} from '../src/gherkin-step-outcomes.js';
import type { RequirementTraceTargetKind } from '../src/requirement-trace-links.js';

type LossLabel = {
  caseId: string;
  scenarioId: string;
  kind: RequirementTraceTargetKind;
  identifier: string;
  source?: string;
};

type AlternateCoverageLabel = LossLabel & {
  requirementHasOtherOutcome: boolean;
};

type InconclusiveLabel = {
  caseId: string;
  stage: 'previous' | 'head';
  scenarioId: string;
  reason: GherkinInconclusiveReason;
  kind?: RequirementTraceTargetKind;
  identifier?: string;
};

type CorpusCase = {
  id: string;
  description: string;
  input: {
    previous: GherkinStepOutcomesRevisionInput;
    head: GherkinStepOutcomesRevisionInput;
  };
  expected: {
    losses: LossLabel[];
    alternateCoverage: AlternateCoverageLabel[];
    retained: LossLabel[];
    inconclusive: InconclusiveLabel[];
  };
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
  new URL('../../../fixtures/evaluation/scenario-outcome-corpus-v1/corpus.json', import.meta.url),
);

const REQUIRED_CASE_IDS = [
  'all-then-steps-removed',
  'retained-outcome-via-resolved-and',
  'moved-scenario-stable-id',
  'alternate-coverage-survives',
  'same-issue-number-two-repos',
  'dynamic-expansion-inconclusive',
  'unknown-dialect-inconclusive',
] as const;

const lossIdentity = (label: LossLabel) =>
  JSON.stringify([
    label.caseId,
    label.scenarioId,
    label.kind,
    label.identifier,
    label.source ?? null,
  ]);

const alternateCoverageIdentity = (label: AlternateCoverageLabel) =>
  JSON.stringify([
    label.caseId,
    label.scenarioId,
    label.kind,
    label.identifier,
    label.source ?? null,
    label.requirementHasOtherOutcome,
  ]);

const inconclusiveIdentity = (label: InconclusiveLabel) =>
  JSON.stringify([
    label.caseId,
    label.stage,
    label.scenarioId,
    label.reason,
    label.kind ?? null,
    label.identifier ?? null,
  ]);

function scoreOneToOne<T>(
  expected: readonly T[],
  actual: readonly T[],
  identity: (item: T) => string,
) {
  const remaining = expected.map(identity);
  let truePositives = 0;
  for (const item of actual) {
    const index = remaining.indexOf(identity(item));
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
  expect(corpus.corpusId).toBe('scenario-outcome-corpus-v1');
  expect(corpus.agentId).toBe('spectrace');
  expect(corpus.checkerVersion).toBe(GHERKIN_STEP_OUTCOMES_VERSION);
  expect(corpus.scope).toMatch(/synthetic/i);
  const ids = corpus.cases.map((entry) => entry.id);
  expect(new Set(ids).size).toBe(ids.length);
  expect([...ids].sort()).toEqual([...REQUIRED_CASE_IDS].sort());
  for (const entry of corpus.cases) {
    for (const label of [
      ...entry.expected.losses,
      ...entry.expected.alternateCoverage,
      ...entry.expected.retained,
      ...entry.expected.inconclusive,
    ]) {
      expect(label.caseId).toBe(entry.id);
    }
  }
  return corpus;
}

describe('SpecTrace scenario outcome-loss corpus v1', () => {
  it('requires stable case IDs and matches independent labels one to one', () => {
    const corpus = loadCorpus();
    const expectedLosses: LossLabel[] = [];
    const actualLosses: LossLabel[] = [];
    const expectedAlternateCoverage: AlternateCoverageLabel[] = [];
    const actualAlternateCoverage: AlternateCoverageLabel[] = [];
    const expectedRetained: LossLabel[] = [];
    const actualRetained: LossLabel[] = [];
    const expectedInconclusive: InconclusiveLabel[] = [];
    const actualInconclusive: InconclusiveLabel[] = [];

    for (const entry of corpus.cases) {
      const result = compareGherkinStepOutcomes(entry.input);
      expect(result.version).toBe(GHERKIN_STEP_OUTCOMES_VERSION);
      expect(result.evidenceLevel).toBe('model_inferred');
      expect(result.representsTestExecution).toBe(false);

      const observedLosses: LossLabel[] = result.losses.map((loss) => ({
        caseId: entry.id,
        scenarioId: loss.scenarioId,
        kind: loss.kind,
        identifier: loss.identifier,
        ...(loss.source === undefined ? {} : { source: loss.source }),
      }));
      const observedAlternateCoverage: AlternateCoverageLabel[] = result.losses.map((loss) => ({
        caseId: entry.id,
        scenarioId: loss.scenarioId,
        kind: loss.kind,
        identifier: loss.identifier,
        ...(loss.source === undefined ? {} : { source: loss.source }),
        requirementHasOtherOutcome: loss.requirementHasOtherOutcome,
      }));
      const observedRetained: LossLabel[] = result.retainedWithOutcome.map((retained) => ({
        caseId: entry.id,
        scenarioId: retained.scenarioId,
        kind: retained.kind,
        identifier: retained.identifier,
        ...(retained.source === undefined ? {} : { source: retained.source }),
      }));
      const observedInconclusive: InconclusiveLabel[] = result.inconclusive.map((item) => ({
        caseId: entry.id,
        stage: item.stage,
        scenarioId: item.scenarioId,
        reason: item.reason,
        ...(item.kind === undefined ? {} : { kind: item.kind }),
        ...(item.identifier === undefined ? {} : { identifier: item.identifier }),
      }));

      expect(
        scoreOneToOne(entry.expected.losses, observedLosses, lossIdentity),
        `${entry.id}: losses`,
      ).toEqual({
        truePositives: entry.expected.losses.length,
        falsePositives: 0,
        falseNegatives: 0,
        precisionDenominator: entry.expected.losses.length,
        recallDenominator: entry.expected.losses.length,
        precision: entry.expected.losses.length ? 1 : null,
        recall: entry.expected.losses.length ? 1 : null,
      });

      expect(
        scoreOneToOne(
          entry.expected.alternateCoverage,
          observedAlternateCoverage,
          alternateCoverageIdentity,
        ),
        `${entry.id}: alternate coverage`,
      ).toEqual({
        truePositives: entry.expected.alternateCoverage.length,
        falsePositives: 0,
        falseNegatives: 0,
        precisionDenominator: entry.expected.alternateCoverage.length,
        recallDenominator: entry.expected.alternateCoverage.length,
        precision: entry.expected.alternateCoverage.length ? 1 : null,
        recall: entry.expected.alternateCoverage.length ? 1 : null,
      });

      expect(
        scoreOneToOne(entry.expected.retained, observedRetained, lossIdentity),
        `${entry.id}: retained outcomes`,
      ).toMatchObject({
        truePositives: entry.expected.retained.length,
        falsePositives: 0,
        falseNegatives: 0,
      });

      expect(
        scoreOneToOne(entry.expected.inconclusive, observedInconclusive, inconclusiveIdentity),
        `${entry.id}: inconclusive outcomes`,
      ).toMatchObject({
        truePositives: entry.expected.inconclusive.length,
        falsePositives: 0,
        falseNegatives: 0,
      });

      expectedLosses.push(...entry.expected.losses);
      actualLosses.push(...observedLosses);
      expectedAlternateCoverage.push(...entry.expected.alternateCoverage);
      actualAlternateCoverage.push(...observedAlternateCoverage);
      expectedRetained.push(...entry.expected.retained);
      actualRetained.push(...observedRetained);
      expectedInconclusive.push(...entry.expected.inconclusive);
      actualInconclusive.push(...observedInconclusive);
    }

    expect(scoreOneToOne(expectedLosses, actualLosses, lossIdentity)).toEqual({
      truePositives: 4,
      falsePositives: 0,
      falseNegatives: 0,
      precisionDenominator: 4,
      recallDenominator: 4,
      precision: 1,
      recall: 1,
    });
    expect(
      scoreOneToOne(expectedAlternateCoverage, actualAlternateCoverage, alternateCoverageIdentity),
    ).toEqual({
      truePositives: 4,
      falsePositives: 0,
      falseNegatives: 0,
      precisionDenominator: 4,
      recallDenominator: 4,
      precision: 1,
      recall: 1,
    });
    expect(scoreOneToOne(expectedRetained, actualRetained, lossIdentity)).toMatchObject({
      truePositives: 3,
      falsePositives: 0,
      falseNegatives: 0,
      precision: 1,
      recall: 1,
    });
    expect(
      scoreOneToOne(expectedInconclusive, actualInconclusive, inconclusiveIdentity),
    ).toMatchObject({
      truePositives: 2,
      falsePositives: 0,
      falseNegatives: 0,
      precision: 1,
      recall: 1,
    });
    expect(actualInconclusive.map((item) => item.reason).sort()).toEqual([
      'dynamic_expansion',
      'unknown_dialect',
    ]);
  });

  it('produces one miss and one extra when an expected label changes and consumes duplicates once', () => {
    const corpus = loadCorpus();
    const entry = corpus.cases.find((item) => item.id === 'same-issue-number-two-repos');
    expect(entry).toBeDefined();
    const result = compareGherkinStepOutcomes(entry!.input);
    const actualLosses: LossLabel[] = result.losses.map((loss) => ({
      caseId: entry!.id,
      scenarioId: loss.scenarioId,
      kind: loss.kind,
      identifier: loss.identifier,
      ...(loss.source === undefined ? {} : { source: loss.source }),
    }));
    const changedLabel = entry!.expected.losses.map((label) => ({
      ...label,
      identifier: 'north/beta#42',
    }));

    expect(scoreOneToOne(changedLabel, actualLosses, lossIdentity)).toEqual({
      truePositives: 0,
      falsePositives: 1,
      falseNegatives: 1,
      precisionDenominator: 1,
      recallDenominator: 1,
      precision: 0,
      recall: 0,
    });

    expect(
      scoreOneToOne(entry!.expected.losses, [...actualLosses, ...actualLosses], lossIdentity),
    ).toEqual({
      truePositives: 1,
      falsePositives: 1,
      falseNegatives: 0,
      precisionDenominator: 2,
      recallDenominator: 1,
      precision: 0.5,
      recall: 1,
    });
  });
});
