import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { describe, expect, it } from 'vitest';
import {
  compareJourneyErrorRetryLoops,
  JOURNEY_ERROR_RETRY_LOOP_VERSION,
  type JourneyErrorRetryLoopFinding as Finding,
  type JourneyErrorRetryRevision as Revision,
} from '../src/journey-error-retry-loop.js';

type CorpusCase = {
  id: string;
  previous: Revision;
  head: Revision;
  expected: Finding[];
};

const path = new URL(
  '../../../fixtures/evaluation/retry-cycle-exits-corpus-v1/corpus.json',
  import.meta.url,
);
const corpus = JSON.parse(readFileSync(path, 'utf8')) as { version: number; cases: CorpusCase[] };
const byId = (id: string) => corpus.cases.find((item) => item.id === id)!;

function replay({ previous, head }: CorpusCase) {
  return compareJourneyErrorRetryLoops({ previous, head }).findings;
}

function score(pairs: { actual: Finding[]; expected: Finding[] }[]) {
  let truePositives = 0;
  let falsePositives = 0;
  let misses = 0;
  for (const { actual, expected } of pairs) {
    // The checkout cases reuse flow and error IDs, so consume labels within each case.
    const remaining = [...expected];
    for (const finding of actual) {
      const index = remaining.findIndex((label) => isDeepStrictEqual(label, finding));
      if (index === -1) {
        falsePositives++;
      } else {
        truePositives++;
        remaining.splice(index, 1);
      }
    }
    misses += remaining.length;
  }
  const observed = truePositives + falsePositives;
  const labelled = truePositives + misses;
  return {
    truePositives,
    falsePositives,
    misses,
    precision: observed ? truePositives / observed : null,
    recall: labelled ? truePositives / labelled : null,
  };
}

function reverseOrder({ flows }: Revision): Revision {
  return {
    flows: flows.toReversed().map((flow) => ({
      ...flow,
      states: flow.states.toReversed(),
      transitions: flow.transitions.toReversed(),
    })),
  };
}

describe('JourneyWise retry cycle exits corpus v1', () => {
  it('includes each of the six revision pairs exactly once', () => {
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map(({ id }) => id).sort()).toEqual([
      'incomplete-head',
      'inner-self-loop',
      'last-exit-lost',
      'moved-exit',
      'shared-errors',
      'unreachable-exit',
    ]);
  });

  it('varies only the exit placement or completeness across checkout heads', () => {
    const lost = byId('last-exit-lost');
    const trapped = lost.head.flows[0]!;
    for (const [id, from] of [
      ['moved-exit', 'verify'],
      ['unreachable-exit', 'help'],
    ] as const) {
      const item = byId(id);
      expect(item.previous).toEqual(lost.previous);
      expect(item.head.flows).toEqual([
        {
          ...trapped,
          transitions: [
            ...trapped.transitions,
            { from, to: 'cancel', trigger: 'user', action: 'other' },
          ],
        },
      ]);
    }
    const incomplete = byId('incomplete-head');
    expect(incomplete.previous).toEqual(lost.previous);
    expect(incomplete.head.flows).toEqual([{ ...trapped, status: 'incomplete' }]);
    expect(replay(incomplete)).toEqual([]);
  });

  it.each(corpus.cases)(
    '$id reports each affected error once with an exact retry witness',
    (item) => {
      const snapshot = structuredClone(item);
      const findings = replay(item);
      expect(item).toStrictEqual(snapshot);
      expect(findings).toStrictEqual(item.expected);
      const errors = findings.map(({ flowId, errorStateId }) =>
        JSON.stringify([flowId, errorStateId]),
      );
      expect(new Set(errors).size).toBe(findings.length);

      for (const { flowId, cycleStateIds, cycleWitness, evidenceLevel } of findings) {
        expect(evidenceLevel).toBe('model_inferred');
        const flow = item.head.flows.find(({ id }) => id === flowId)!;
        expect(cycleWitness.length).toBeGreaterThanOrEqual(2);
        expect(cycleWitness.at(-1)).toBe(cycleWitness[0]);
        for (const [index, from] of cycleWitness.slice(0, -1).entries()) {
          expect(cycleStateIds).toContain(from);
          expect(flow.transitions).toContainEqual({
            from,
            to: cycleWitness[index + 1],
            trigger: 'user',
            action: 'retry',
          });
        }
      }
      expect(
        compareJourneyErrorRetryLoops({
          previous: reverseOrder(item.previous),
          head: reverseOrder(item.head),
        }),
      ).toStrictEqual({ version: JOURNEY_ERROR_RETRY_LOOP_VERSION, findings: item.expected });
    },
  );

  it('scores complete cases one to one against literal findings', () => {
    const complete = corpus.cases.filter(({ previous, head }) =>
      [...previous.flows, ...head.flows].every(({ status }) => status === 'complete'),
    );
    expect(complete).toHaveLength(5);
    const pairs = complete.map((item) => ({ actual: replay(item), expected: item.expected }));
    expect(score(pairs)).toEqual({
      truePositives: 5,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
  });

  it('counts a mislabelled witness as both an extra observation and a miss', () => {
    const item = byId('last-exit-lost');
    const wrong = {
      ...item.expected[0]!,
      cycleWitness: ['declined', 'review', 'verify', 'declined'],
    };
    expect(score([{ actual: replay(item), expected: [wrong] }])).toEqual({
      truePositives: 0,
      falsePositives: 1,
      misses: 1,
      precision: 0,
      recall: 0,
    });
  });

  it('cannot match a duplicate observation to an already consumed label', () => {
    const item = byId('last-exit-lost');
    const actual = replay(item);
    expect(score([{ actual: [...actual, ...actual], expected: item.expected }])).toEqual({
      truePositives: 1,
      falsePositives: 1,
      misses: 0,
      precision: 0.5,
      recall: 1,
    });
  });
});
