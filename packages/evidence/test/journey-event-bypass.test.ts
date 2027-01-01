import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  compareJourneyEventPathCoverage,
  JOURNEY_EVENT_PATH_COVERAGE_VERSION,
  type JourneyEventPathDiagnostic,
  type JourneyEventPathCoverageInput,
  type JourneyEventPathFlow,
  type JourneyEventPathStep,
  type JourneyEventPathTransition,
} from '../src/journey-event-path-coverage.js';

type Label = Extract<JourneyEventPathDiagnostic, { code: 'event-bypassable' }>;
type ExpectedLabel = { flowId: string; event: string; terminalStateId: string };
type CorpusCase = JourneyEventPathCoverageInput & {
  id: string;
  description: string;
  expected: ExpectedLabel[];
  expectedStatus?: 'complete' | 'inconclusive';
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
  new URL('../../../fixtures/evaluation/journey-event-bypass-v1/corpus.json', import.meta.url),
);
const REQUIRED_CASE_IDS = [
  'added-shortcut-two-success-terminals',
  'clean-relocation-to-common-transition',
  'bypass-already-present',
  'missing-emission-inventory',
] as const;

function identity(caseId: string, item: ExpectedLabel | Label): string {
  return JSON.stringify([caseId, item.flowId, item.event, item.terminalStateId]);
}

function scoreOneToOne(expected: readonly string[], actual: readonly string[]) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const label of actual) {
    const index = remaining.indexOf(label);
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

function observe(caseId: string, labels: readonly Label[]): string[] {
  return labels.map((label) => identity(caseId, label));
}

function loadCorpus(): Corpus {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(corpus.schemaVersion).toBe(1);
  expect(corpus.corpusId).toBe('journey-event-bypass-v1');
  expect(corpus.agentId).toBe('journey-wise');
  expect(corpus.checkerVersion).toBe(JOURNEY_EVENT_PATH_COVERAGE_VERSION);
  const ids = corpus.cases.map(({ id }) => id);
  expect(new Set(ids).size).toBe(ids.length);
  expect([...ids].sort()).toEqual([...REQUIRED_CASE_IDS].sort());
  for (const item of corpus.cases) {
    for (const label of item.expected) expect(label.event).toBe(item.event);
  }
  return corpus;
}

function replayWitness(
  flow: JourneyEventPathFlow,
  event: string,
  terminalStateId: string,
  path: readonly JourneyEventPathStep[],
): void {
  let cursor = flow.startStateId;
  for (const step of path) {
    expect(step.stateId).toBe(cursor);
    const edge = flow.transitions.find(
      (candidate: JourneyEventPathTransition) =>
        candidate.stateId === step.stateId &&
        candidate.actionId === step.actionId &&
        candidate.nextStateId === step.nextStateId,
    );
    expect(
      edge,
      `witness edge ${JSON.stringify(step)} exists in supplied transitions`,
    ).toBeDefined();
    expect(edge!.emittedEvents, 'witness emission inventory is known').toBeDefined();
    expect(edge!.emittedEvents).not.toContain(event);
    cursor = step.nextStateId;
  }
  expect(cursor).toBe(terminalStateId);
  expect(flow.successTerminals).toContain(terminalStateId);
}

function reverseTransitions(input: JourneyEventPathCoverageInput): JourneyEventPathCoverageInput {
  const reverse = (flows: readonly JourneyEventPathFlow[]) =>
    flows.map((flow) => ({ ...flow, transitions: [...flow.transitions].reverse() }));
  return {
    event: input.event,
    before: { ...input.before, flows: reverse(input.before.flows) },
    after: { ...input.after, flows: reverse(input.after.flows) },
  };
}

describe('JourneyWise event bypass corpus v1', () => {
  it('replays labeled checkout pairs, verifies every witness, and scores complete cases one to one', () => {
    const corpus = loadCorpus();
    const expectedScored: string[] = [];
    const actualScored: string[] = [];
    let indeterminateCases = 0;

    for (const item of corpus.cases) {
      const result = compareJourneyEventPathCoverage(item);
      expect(result.validatorVersion).toBe(JOURNEY_EVENT_PATH_COVERAGE_VERSION);
      const actual = result.diagnostics.filter(
        (diagnostic): diagnostic is Label => diagnostic.code === 'event-bypassable',
      );
      if (result.status === 'inconclusive') {
        indeterminateCases += 1;
        expect(item.expectedStatus).toBe('inconclusive');
        expect(actual, `${item.id}: indeterminate data earns no clean or positive credit`).toEqual(
          [],
        );
      } else {
        expect(item.expectedStatus ?? 'complete').toBe('complete');
        for (const label of actual) {
          const flow = item.after.flows.find(({ flowId }) => flowId === label.flowId);
          expect(flow, `${item.id}: labeled flow is supplied`).toBeDefined();
          replayWitness(flow!, item.event, label.terminalStateId, label.bypassPath);
        }
        expectedScored.push(...item.expected.map((label) => identity(item.id, label)));
        actualScored.push(...observe(item.id, actual));
      }
    }

    expect(indeterminateCases).toBe(1);
    expect(scoreOneToOne(expectedScored, actualScored)).toEqual({
      truePositives: 2,
      falsePositives: 0,
      falseNegatives: 0,
      precisionDenominator: 2,
      recallDenominator: 2,
      precision: 1,
      recall: 1,
    });
  });

  it('preserves results when transition edges are reordered', () => {
    const corpus = loadCorpus();
    for (const item of corpus.cases) {
      expect(compareJourneyEventPathCoverage(reverseTransitions(item)), item.id).toEqual(
        compareJourneyEventPathCoverage(item),
      );
    }
  });
});
