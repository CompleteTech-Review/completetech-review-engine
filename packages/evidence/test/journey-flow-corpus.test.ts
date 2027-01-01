import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  compareJourneyTransitionLoss,
  type JourneyFlowGraph,
  type JourneyTransitionLossDiagnostic,
} from '../src/journey-transition-loss.js';

type Label = Exclude<JourneyTransitionLossDiagnostic, { code: 'inconclusive' }>;
type Case = {
  id: string;
  description: string;
  before: JourneyFlowGraph;
  after: JourneyFlowGraph;
  expected: JourneyTransitionLossDiagnostic[];
  unavailable?: boolean;
};
const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/journey-flow-corpus-v1/corpus.json', import.meta.url),
);
const requiredIds = [
  'removed-action',
  'removed-alternative',
  'redirected-action',
  'harmless-addition',
  'repaired-graph',
  'parallel-flow-identity',
  'partial-head',
];

function identity(item: JourneyTransitionLossDiagnostic): string {
  switch (item.code) {
    case 'removed-transition':
    case 'removed-alternative':
      return JSON.stringify([
        item.code,
        item.flowId,
        item.sourceState,
        item.action,
        item.destinationState,
      ]);
    case 'changed-destination':
      return JSON.stringify([
        item.code,
        item.flowId,
        item.sourceState,
        item.action,
        item.beforeDestination,
        item.afterDestination,
      ]);
    case 'inconclusive':
      return JSON.stringify([item.code]);
  }
}

function score(actual: readonly Label[], expected: readonly Label[]) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const observation of actual) {
    const index = remaining.findIndex((label) => identity(label) === identity(observation));
    if (index < 0) continue;
    truePositives++;
    remaining.splice(index, 1);
  }
  return {
    truePositives,
    falsePositives: actual.length - truePositives,
    misses: remaining.length,
    precision: actual.length ? truePositives / actual.length : null,
    recall: expected.length ? truePositives / expected.length : null,
  };
}

describe('JourneyWise journey flow corpus v1', () => {
  it('replays fictional flow revisions against independent exact labels', () => {
    const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as {
      version: number;
      cases: Case[];
    };
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map(({ id }) => id).sort()).toEqual([...requiredIds].sort());
    expect(new Set(corpus.cases.map(({ id }) => id)).size).toBe(corpus.cases.length);

    let actualTotal: Label[] = [];
    let expectedTotal: Label[] = [];
    let unavailableCases = 0;
    for (const item of corpus.cases) {
      const result = compareJourneyTransitionLoss({ before: item.before, after: item.after });
      const actual = result.diagnostics.filter(
        (diagnostic): diagnostic is Label => diagnostic.code !== 'inconclusive',
      );
      if (item.unavailable) {
        unavailableCases++;
        expect(result.status, `${item.id}: partial graph`).toBe('inconclusive');
        expect(result.diagnostics).toEqual(item.expected);
        continue;
      }
      expect(result.status, `${item.id}: complete graphs`).toBe('complete');
      const expected = item.expected.filter(
        (diagnostic): diagnostic is Label => diagnostic.code !== 'inconclusive',
      );
      const caseScore = score(actual, expected);
      expect(caseScore.falsePositives, `${item.id}: unexpected observations`).toBe(0);
      expect(caseScore.misses, `${item.id}: missing labels`).toBe(0);
      actualTotal = [...actualTotal, ...actual];
      expectedTotal = [...expectedTotal, ...expected];

      const shuffled = {
        before: { ...item.before, edges: [...item.before.edges].reverse() },
        after: { ...item.after, edges: [...item.after.edges].reverse() },
      };
      expect(
        compareJourneyTransitionLoss(shuffled).diagnostics,
        `${item.id}: shuffled transition inventory`,
      ).toEqual(result.diagnostics);
    }

    const measured = score(actualTotal, expectedTotal);
    expect(measured).toEqual({
      truePositives: 4,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(unavailableCases).toBe(1);
  });

  it('counts a wrong flow or destination label as a false positive and a miss', () => {
    const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as { cases: Case[] };
    const item = corpus.cases.find(({ id }) => id === 'removed-action');
    expect(item).toBeDefined();
    const observed = compareJourneyTransitionLoss({ before: item!.before, after: item!.after })
      .diagnostics as Label[];
    const altered = item!.expected.map((label) =>
      label.code === 'removed-transition'
        ? { ...label, flowId: 'signup', destinationState: 'email' }
        : label,
    ) as Label[];
    expect(score(observed, altered)).toEqual({
      truePositives: 0,
      falsePositives: 1,
      misses: 1,
      precision: 0,
      recall: 0,
    });
  });
});
