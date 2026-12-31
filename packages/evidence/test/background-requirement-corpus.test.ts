import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  traceGherkinBackgroundEdits,
  GHERKIN_BACKGROUND_TRACE_VERSION,
} from '../src/gherkin-background-trace.js';

type ScenarioLabel = {
  path: string;
  line: number;
  name: string;
  scope: 'complete' | 'incomplete';
};
type TargetLabel = {
  path: string;
  line: number;
  scenario: string;
  kind: 'issue' | 'project_requirement';
  identifier: string;
  status: 'resolved' | 'ambiguous' | 'missing' | 'unknown';
};
type CorpusCase = {
  id: string;
  description: string;
  input: Parameters<typeof traceGherkinBackgroundEdits>[0];
  expectedScenarios: ScenarioLabel[];
  expectedTargets: TargetLabel[];
};
type Corpus = {
  schemaVersion: number;
  corpusId: string;
  checkerVersion: string;
  scope: string;
  cases: CorpusCase[];
};

const corpusPath = fileURLToPath(
  new URL(
    '../../../fixtures/evaluation/background-requirement-corpus-v1/corpus.json',
    import.meta.url,
  ),
);
const REQUIRED_CASE_IDS = [
  'feature-background-duplicate-titles-endpoint',
  'inner-rule-only',
  'simultaneous-feature-and-rule-deduplicates',
  'unknown-rule-membership',
  'ambiguous-authorized-target',
  'missing-target-incomplete-inventory',
  'clean-negative-adjacent-range',
] as const;

function identity(value: ScenarioLabel | TargetLabel): string {
  return JSON.stringify(value);
}

function scoreOneToOne<T extends ScenarioLabel | TargetLabel>(
  expected: readonly T[],
  actual: readonly T[],
) {
  const remaining = expected.map(identity);
  let truePositives = 0;
  for (const label of actual) {
    const index = remaining.indexOf(identity(label));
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

function loadCorpus(): Corpus {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(corpus.schemaVersion).toBe(1);
  expect(corpus.corpusId).toBe('background-requirement-corpus-v1');
  expect(corpus.checkerVersion).toBe(GHERKIN_BACKGROUND_TRACE_VERSION);
  expect(corpus.scope).toMatch(/offline synthetic/i);
  const ids = corpus.cases.map(({ id }) => id);
  expect(new Set(ids).size).toBe(ids.length);
  expect([...ids].sort()).toEqual([...REQUIRED_CASE_IDS].sort());
  return corpus;
}

function observe(input: CorpusCase['input']) {
  const result = traceGherkinBackgroundEdits(input);
  const scenarios: ScenarioLabel[] = result.affectedScenarios.map((scenario) => ({ ...scenario }));
  const targets: TargetLabel[] = [
    ...result.correlation.resolved.map(({ evidenceLevel: _evidenceLevel, ...target }) => ({
      ...target,
      status: 'resolved' as const,
    })),
    ...result.correlation.ambiguous.map(({ candidates: _candidates, ...target }) => ({
      ...target,
      status: 'ambiguous' as const,
    })),
    ...result.correlation.missing.map((target) => ({ ...target })),
  ];
  return { result, scenarios, targets };
}

describe('Gherkin background requirement corpus v1', () => {
  it('replays hand-labeled scenario locations and target outcomes one to one', () => {
    const corpus = loadCorpus();
    const expectedScenarios: ScenarioLabel[] = [];
    const actualScenarios: ScenarioLabel[] = [];
    const expectedTargets: TargetLabel[] = [];
    const actualTargets: TargetLabel[] = [];

    for (const entry of corpus.cases) {
      const { result, scenarios, targets } = observe(entry.input);
      expect(result.version).toBe(corpus.checkerVersion);
      expect(
        scoreOneToOne(entry.expectedScenarios, scenarios),
        `${entry.id}: scenario locations`,
      ).toEqual({
        truePositives: entry.expectedScenarios.length,
        falsePositives: 0,
        falseNegatives: 0,
        precision: entry.expectedScenarios.length ? 1 : null,
        recall: entry.expectedScenarios.length ? 1 : null,
      });
      expect(
        scoreOneToOne(entry.expectedTargets, targets),
        `${entry.id}: requirement targets`,
      ).toEqual({
        truePositives: entry.expectedTargets.length,
        falsePositives: 0,
        falseNegatives: 0,
        precision: entry.expectedTargets.length ? 1 : null,
        recall: entry.expectedTargets.length ? 1 : null,
      });
      expectedScenarios.push(...entry.expectedScenarios);
      actualScenarios.push(...scenarios);
      expectedTargets.push(...entry.expectedTargets);
      actualTargets.push(...targets);
    }

    expect(scoreOneToOne(expectedScenarios, actualScenarios)).toMatchObject({
      truePositives: 9,
      falsePositives: 0,
      falseNegatives: 0,
      precision: 1,
      recall: 1,
    });
    expect(scoreOneToOne(expectedTargets, actualTargets)).toMatchObject({
      truePositives: 9,
      falsePositives: 0,
      falseNegatives: 0,
      precision: 1,
      recall: 1,
    });
    expect(actualScenarios.filter(({ scope }) => scope === 'incomplete')).toHaveLength(1);
    expect(actualTargets.filter(({ status }) => status === 'ambiguous')).toHaveLength(1);
    expect(actualTargets.filter(({ status }) => status === 'unknown')).toHaveLength(1);
  });

  it('detects a deliberately wrong hand label as one false positive and one miss', () => {
    const entry = loadCorpus().cases.find(
      ({ id }) => id === 'simultaneous-feature-and-rule-deduplicates',
    );
    expect(entry).toBeDefined();
    const actual = observe(entry!.input).scenarios;
    const wrongLabel = entry!.expectedScenarios.map((label, index) =>
      index === 0 ? { ...label, name: 'deliberately wrong label' } : label,
    );
    expect(scoreOneToOne(wrongLabel, actual)).toEqual({
      truePositives: 1,
      falsePositives: 1,
      falseNegatives: 1,
      precision: 0.5,
      recall: 0.5,
    });
  });
});
