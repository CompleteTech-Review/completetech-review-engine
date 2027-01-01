import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  detectGherkinBackgroundInheritanceLoss,
  GHERKIN_BACKGROUND_INHERITANCE_LOSS_VERSION,
  type GherkinSetupSnapshot,
} from '../src/gherkin-background-inheritance-loss.js';
import type {
  AuthorizedRequirementTraceTarget,
  RequirementTraceReference,
} from '../src/requirement-trace-links.js';

type LossLabel = {
  scenarioId: string;
  path: string;
  beforeLine: number;
  afterLine: number;
  lostSteps: { id: string; line: number }[];
  authorizedRequirements: AuthorizedRequirementTraceTarget[];
};

type CorpusCase = {
  id: string;
  complete: boolean;
  correspondenceComplete: boolean;
  linkedTargets: AuthorizedRequirementTraceTarget[];
  before: GherkinSetupSnapshot;
  after: GherkinSetupSnapshot;
  expected: {
    losses: LossLabel[];
    resolved: {
      path: string;
      line: number;
      scenario: string;
      kind: RequirementTraceReference['kind'];
      identifier: string;
      evidenceLevel: 'model_inferred';
    }[];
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
  new URL(
    '../../../fixtures/evaluation/scenario-setup-multiplicity-corpus-v1/corpus.json',
    import.meta.url,
  ),
);
const REQUIRED_CASE_IDS = [
  'seeded-repeated-identity-replaced-for-one-same-named-scenario',
  'clean-equivalent-rule-to-feature-relocation',
  'incomplete-rule-membership-unscored',
] as const;

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    return `{${Object.entries(value)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

function scoreOneToOne<T>(expected: readonly T[], actual: readonly T[]) {
  const remaining = expected.map(canonical);
  let truePositives = 0;
  for (const item of actual) {
    const index = remaining.indexOf(canonical(item));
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
  expect(corpus.corpusId).toBe('scenario-setup-multiplicity-corpus-v1');
  expect(corpus.agentId).toBe('spectrace');
  expect(corpus.checkerVersion).toBe(GHERKIN_BACKGROUND_INHERITANCE_LOSS_VERSION);
  const ids = corpus.cases.map(({ id }) => id);
  expect(new Set(ids).size).toBe(ids.length);
  expect([...ids].sort()).toEqual([...REQUIRED_CASE_IDS].sort());
  return corpus;
}

function observe(caseId: string, item: CorpusCase) {
  const result = detectGherkinBackgroundInheritanceLoss({
    before: item.before,
    after: item.after,
    correspondenceComplete: item.correspondenceComplete,
    linkedTargets: item.linkedTargets,
  });
  const losses: LossLabel[] = result.losses.map((loss) => ({
    scenarioId: loss.scenarioId,
    path: loss.path,
    beforeLine: loss.before.line,
    afterLine: loss.after.line,
    lostSteps: loss.lostSteps,
    authorizedRequirements: result.correlation.resolved
      .filter((reference) => reference.path === loss.path && reference.line === loss.after.line)
      .map((reference) => ({
        kind: reference.kind,
        identifier: reference.identifier,
        ...(() => {
          const target = item.linkedTargets.find(
            (candidate) =>
              candidate.kind === reference.kind && candidate.identifier === reference.identifier,
          );
          return target?.source === undefined ? {} : { source: target.source };
        })(),
      })),
  }));
  return {
    result,
    losses: losses.map((loss) => ({ ...loss, caseId })),
    resolved: result.correlation.resolved.map((reference) => ({ caseId, ...reference })),
  };
}

describe('SpecTrace scenario setup multiplicity corpus v1', () => {
  it('scores exact seeded and clean labels one to one by case', () => {
    const corpus = loadCorpus();
    const expectedLosses: (LossLabel & { caseId: string })[] = [];
    const actualLosses: (LossLabel & { caseId: string })[] = [];
    const expectedResolved: (CorpusCase['expected']['resolved'][number] & { caseId: string })[] =
      [];
    const actualResolved: (CorpusCase['expected']['resolved'][number] & { caseId: string })[] = [];
    let incompleteCases = 0;

    for (const item of corpus.cases) {
      const observed = observe(item.id, item);
      expect(observed.result.version).toBe(GHERKIN_BACKGROUND_INHERITANCE_LOSS_VERSION);
      if (!item.complete) {
        incompleteCases++;
        expect(observed.result.status, item.id).toBe('inconclusive');
        expect(observed.result.losses, item.id).toEqual([]);
        continue;
      }
      expect(observed.result.status, item.id).toBe('complete');
      const expectedCaseLosses = item.expected.losses.map((label) => ({
        ...label,
        caseId: item.id,
      }));
      expect(scoreOneToOne(expectedCaseLosses, observed.losses), `${item.id}: losses`).toEqual({
        truePositives: expectedCaseLosses.length,
        falsePositives: 0,
        falseNegatives: 0,
        precisionDenominator: expectedCaseLosses.length,
        recallDenominator: expectedCaseLosses.length,
        precision: expectedCaseLosses.length ? 1 : null,
        recall: expectedCaseLosses.length ? 1 : null,
      });
      const expectedCaseResolved = item.expected.resolved.map((label) => ({
        ...label,
        caseId: item.id,
      }));
      expect(
        scoreOneToOne(expectedCaseResolved, observed.resolved),
        `${item.id}: requirements`,
      ).toEqual({
        truePositives: expectedCaseResolved.length,
        falsePositives: 0,
        falseNegatives: 0,
        precisionDenominator: expectedCaseResolved.length,
        recallDenominator: expectedCaseResolved.length,
        precision: expectedCaseResolved.length ? 1 : null,
        recall: expectedCaseResolved.length ? 1 : null,
      });
      expectedLosses.push(...expectedCaseLosses);
      actualLosses.push(...observed.losses);
      expectedResolved.push(...expectedCaseResolved);
      actualResolved.push(...observed.resolved);
    }

    expect(scoreOneToOne(expectedLosses, actualLosses)).toMatchObject({
      truePositives: 1,
      falsePositives: 0,
      falseNegatives: 0,
      precisionDenominator: 1,
      recallDenominator: 1,
      precision: 1,
      recall: 1,
    });
    expect(scoreOneToOne(expectedResolved, actualResolved)).toMatchObject({
      truePositives: 1,
      falsePositives: 0,
      falseNegatives: 0,
      precisionDenominator: 1,
      recallDenominator: 1,
      precision: 1,
      recall: 1,
    });
    expect(incompleteCases).toBe(1);
  });

  it('keeps requirement attribution stable when same-named scenario order is swapped', () => {
    const corpus = loadCorpus();
    const seeded = corpus.cases.find((item) => item.id === REQUIRED_CASE_IDS[0])!;
    const reverseScenarios = (snapshot: GherkinSetupSnapshot): GherkinSetupSnapshot => ({
      ...snapshot,
      features: snapshot.features.map((feature) => ({
        ...feature,
        scenarios: [...feature.scenarios].reverse(),
      })),
    });
    const baseline = observe(seeded.id, seeded);
    const reordered = observe(seeded.id, {
      ...seeded,
      before: reverseScenarios(seeded.before),
      after: reverseScenarios(seeded.after),
    });
    expect(reordered.losses).toEqual(baseline.losses);
    expect(reordered.resolved).toEqual(baseline.resolved);
  });

  it('turns a perturbed expected label into one false positive and one miss', () => {
    const corpus = loadCorpus();
    const seeded = corpus.cases.find((item) => item.id === REQUIRED_CASE_IDS[0])!;
    const observed = observe(seeded.id, seeded);
    const altered = seeded.expected.losses.map((label) => ({
      ...label,
      lostSteps: label.lostSteps.map((step) => ({ ...step, line: step.line + 1 })),
      caseId: seeded.id,
    }));
    expect(scoreOneToOne(altered, observed.losses)).toEqual({
      truePositives: 0,
      falsePositives: 1,
      falseNegatives: 1,
      precisionDenominator: 1,
      recallDenominator: 1,
      precision: 0,
      recall: 0,
    });
  });
});
