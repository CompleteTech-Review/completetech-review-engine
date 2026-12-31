import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  compareJourneyTerminalReachability,
  type JourneyReachabilityFlow,
  type JourneyTrappedCycleFinding,
} from '../src/journey-terminal-reachability.js';

type Label = Pick<JourneyTrappedCycleFinding, 'flowId' | 'stateIds'>;
type Case = {
  id: string;
  description: string;
  previous: { flows: JourneyReachabilityFlow[] };
  head: { flows: JourneyReachabilityFlow[] };
  expected: Label[];
};
const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/stranded-journey-corpus-v1/corpus.json', import.meta.url),
);
const requiredIds = [
  'last-exit-lost',
  'indirect-recovery',
  'unreachable-ring',
  'pre-existing-trap',
  'flow-scoped-state-identities',
  'unavailable-and-clean-inventory',
];

const identity = (label: Label) => JSON.stringify([label.flowId, [...label.stateIds].sort()]);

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

function assertWitnessesUseHeadEdges(
  findings: readonly JourneyTrappedCycleFinding[],
  flows: readonly JourneyReachabilityFlow[],
) {
  for (const finding of findings) {
    const flow = flows.find(({ id }) => id === finding.flowId);
    expect(flow, `${finding.flowId}: witness flow exists`).toBeDefined();
    expect(finding.cycleWitness[0]).toBe(finding.cycleWitness.at(-1));
    expect(finding.cycleWitness.length).toBeGreaterThanOrEqual(2);
    for (let index = 0; index < finding.cycleWitness.length - 1; index++) {
      expect(
        flow!.edges.some(
          ({ from, to }) =>
            from === finding.cycleWitness[index] && to === finding.cycleWitness[index + 1],
        ),
        `${finding.flowId}: witness edge ${finding.cycleWitness[index]} -> ${finding.cycleWitness[index + 1]}`,
      ).toBe(true);
    }
  }
}

describe('stranded journey evaluation corpus v1', () => {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as { version: number; cases: Case[] };

  it('replays independently labeled components with flow and exact member identity', () => {
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map(({ id }) => id).sort()).toEqual([...requiredIds].sort());
    expect(new Set(corpus.cases.map(({ id }) => id)).size).toBe(corpus.cases.length);

    const actualTotal: Label[] = [];
    const expectedTotal: Label[] = [];
    for (const item of corpus.cases) {
      const result = compareJourneyTerminalReachability({
        previous: item.previous,
        head: item.head,
      });
      const actual = result.findings.map(({ flowId, stateIds }) => ({ flowId, stateIds }));
      expect(score(actual, item.expected), `${item.id}: exact component labels`).toEqual({
        truePositives: item.expected.length,
        falsePositives: 0,
        misses: 0,
        precision: item.expected.length ? 1 : null,
        recall: item.expected.length ? 1 : null,
      });
      assertWitnessesUseHeadEdges(result.findings, item.head.flows);
      actualTotal.push(...actual);
      expectedTotal.push(...item.expected);
    }

    expect(score(actualTotal, expectedTotal)).toEqual({
      truePositives: 2,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
  });

  it('keeps unavailable flows distinct from a complete clean path', () => {
    const item = corpus.cases.find(({ id }) => id === 'unavailable-and-clean-inventory')!;
    expect(item.head.flows.find(({ id }) => id === 'unavailable')?.status).toBe('incomplete');
    expect(item.head.flows.find(({ id }) => id === 'clean')?.status).toBe('complete');
    expect(
      compareJourneyTerminalReachability({ previous: item.previous, head: item.head }).findings,
    ).toEqual([]);
  });

  it('uses real closed witnesses that remain stable under flow, state, and edge permutation', () => {
    for (const item of corpus.cases) {
      const normal = compareJourneyTerminalReachability({
        previous: item.previous,
        head: item.head,
      });
      const permuted = compareJourneyTerminalReachability({
        previous: {
          flows: item.previous.flows
            .slice()
            .reverse()
            .map((flow) => ({
              ...flow,
              states: flow.states.slice().reverse(),
              edges: flow.edges.slice().reverse(),
            })),
        },
        head: {
          flows: item.head.flows
            .slice()
            .reverse()
            .map((flow) => ({
              ...flow,
              states: flow.states.slice().reverse(),
              edges: flow.edges.slice().reverse(),
            })),
        },
      });
      expect(permuted).toEqual(normal);
      assertWitnessesUseHeadEdges(normal.findings, item.head.flows);
    }
  });

  it('counts a deliberately wrong flow/member label as a false positive and a miss', () => {
    const item = corpus.cases.find(({ id }) => id === 'flow-scoped-state-identities')!;
    const actual = compareJourneyTerminalReachability({
      previous: item.previous,
      head: item.head,
    }).findings.map(({ flowId, stateIds }) => ({ flowId, stateIds }));
    const wrong = [{ flowId: 'settings', stateIds: ['loop'] }];
    expect(score(actual, wrong)).toEqual({
      truePositives: 0,
      falsePositives: 1,
      misses: 1,
      precision: 0,
      recall: 0,
    });
  });
});
