import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  analyzeRetryErrorRouteCycles,
  type RetryErrorRouteCycle,
  type RetryErrorRouteCycleInput,
  type RetryErrorRouteCycleResult,
} from '../src/retry-error-route-cycles.js';

type Case = {
  id: string;
  label: 'defect' | 'clean';
  input: RetryErrorRouteCycleInput;
  expected: RetryErrorRouteCycleResult;
};

type Score = {
  truePositives: number;
  falsePositives: number;
  misses: number;
  precision: number | null;
  recall: number | null;
};

const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/handler-route-loops-v1/corpus.json', import.meta.url),
);

const cycleKey = (prId: string, cycle: RetryErrorRouteCycle) =>
  JSON.stringify([prId, cycle.policyId, cycle.witness, cycle.sources]);

function scorePerPr(
  expectedByPr: ReadonlyMap<string, readonly RetryErrorRouteCycle[]>,
  actualByPr: ReadonlyMap<string, readonly RetryErrorRouteCycle[]>,
): Score {
  const prIds = new Set([...expectedByPr.keys(), ...actualByPr.keys()]);
  let truePositives = 0;
  let falsePositives = 0;
  let misses = 0;
  let totalActual = 0;
  let totalExpected = 0;

  for (const prId of prIds) {
    const expectedKeys = (expectedByPr.get(prId) ?? []).map((cycle) => cycleKey(prId, cycle));
    const actualKeys = (actualByPr.get(prId) ?? []).map((cycle) => cycleKey(prId, cycle));
    totalExpected += expectedKeys.length;
    totalActual += actualKeys.length;
    const remaining = [...expectedKeys];
    let prTruePositives = 0;
    for (const key of actualKeys) {
      const index = remaining.indexOf(key);
      if (index < 0) continue;
      prTruePositives++;
      remaining.splice(index, 1);
    }
    truePositives += prTruePositives;
    falsePositives += actualKeys.length - prTruePositives;
    misses += remaining.length;
  }

  return {
    truePositives,
    falsePositives,
    misses,
    precision: totalActual ? truePositives / totalActual : null,
    recall: totalExpected ? truePositives / totalExpected : null,
  };
}

describe('handler route loops corpus v1', () => {
  it('matches every hand-labeled PR result and verifies scoring sensitivity', () => {
    const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as {
      version: number;
      cases: Case[];
    };

    expect(corpus.version).toBe(1);
    expect(corpus.cases.map((item) => item.id).sort()).toEqual(
      [
        'bounded-policy-clean',
        'converging-branches-clean',
        'multi-handler-cycle-with-acyclic-component',
        'repeated-error-labels-distinct-edges',
        'reversed-input-order-cycle',
        'self-loop-defect',
        'sibling-handler-cycle-wrong-witness-guard',
      ].sort(),
    );

    const expectedByPr = new Map<string, readonly RetryErrorRouteCycle[]>();
    const actualByPr = new Map<string, readonly RetryErrorRouteCycle[]>();

    for (const item of corpus.cases) {
      const result = analyzeRetryErrorRouteCycles(item.input);
      expect(result, item.id).toEqual(item.expected);
      expectedByPr.set(item.id, item.expected.cycles);
      actualByPr.set(item.id, result.cycles);
    }

    const reversedCase = corpus.cases.find((item) => item.id === 'reversed-input-order-cycle');
    expect(reversedCase).toBeDefined();
    expect(
      analyzeRetryErrorRouteCycles({
        policies: reversedCase!.input.policies,
        routes: [...reversedCase!.input.routes].reverse(),
      }),
    ).toEqual(reversedCase!.expected);

    const baseline = scorePerPr(expectedByPr, actualByPr);
    console.info('Handler route loops exact scores', baseline);
    expect(baseline).toEqual({
      truePositives: 5,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });

    // Inject a duplicate cycle in one PR: precision drops while recall stays 1.
    const withDuplicate = new Map(actualByPr);
    const selfLoopCycles = actualByPr.get('self-loop-defect')!;
    withDuplicate.set('self-loop-defect', [...selfLoopCycles, selfLoopCycles[0]!]);
    expect(scorePerPr(expectedByPr, withDuplicate)).toEqual({
      truePositives: 5,
      falsePositives: 1,
      misses: 0,
      precision: 5 / 6,
      recall: 1,
    });

    // Drop a true cycle result from one PR: recall drops while precision stays 1.
    const withDropped = new Map(actualByPr);
    withDropped.set('multi-handler-cycle-with-acyclic-component', []);
    expect(scorePerPr(expectedByPr, withDropped)).toEqual({
      truePositives: 4,
      falsePositives: 0,
      misses: 1,
      precision: 1,
      recall: 4 / 5,
    });

    // A cycle in a sibling handler with wrong witness/source cannot satisfy the case.
    const withWrongWitness = new Map(actualByPr);
    withWrongWitness.set('sibling-handler-cycle-wrong-witness-guard', [
      {
        policyId: 'sync',
        witness: ['primary:timeout', 'primary:timeout'],
        sources: [
          {
            repository: 'synth-sync',
            revision: 'rev-006',
            path: 'src/sync/primary.ts',
            line: 11,
          },
        ],
      },
    ]);
    expect(scorePerPr(expectedByPr, withWrongWitness)).toEqual({
      truePositives: 4,
      falsePositives: 1,
      misses: 1,
      precision: 4 / 5,
      recall: 4 / 5,
    });
  });
});
