import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  compareJourneyRecoveryDestinations,
  type JourneyRecoveryDestinationFinding,
  type JourneyRecoveryDestinationFlow,
} from '../src/journey-recovery-destination.js';

type Label = Pick<
  JourneyRecoveryDestinationFinding,
  'flowId' | 'errorStateId' | 'violation' | 'destinationStateId' | 'reachability'
>;
type Case = {
  id: string;
  category: 'scored' | 'clean' | 'inconclusive';
  description: string;
  previousEdges: JourneyRecoveryDestinationFlow['edges'];
  headEdges: JourneyRecoveryDestinationFlow['edges'];
  headAllowedDestinations?: string[];
  expected: Label[];
  expectedInconclusive?: string;
};
const corpusPath = fileURLToPath(
  new URL(
    '../../../fixtures/evaluation/retry-destination-retention-v1/corpus.json',
    import.meta.url,
  ),
);
const requiredIds = [
  'wrong-first-destination-later-allowed',
  'all-recovery-edges-lost',
  'cycle-with-clean-exit',
  'ordinary-navigation-shortcut',
  'same-pre-existing-mismatch',
  'conditional-wrong-destination',
  'incomparable-destination-policy',
];

const identity = (label: Label) =>
  JSON.stringify([
    label.flowId,
    label.errorStateId,
    label.violation,
    label.destinationStateId ?? null,
    label.reachability,
  ]);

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

function revision(edges: JourneyRecoveryDestinationFlow['edges'], allowed = ['allowed_form']) {
  const flow: JourneyRecoveryDestinationFlow = {
    id: 'checkout',
    status: 'complete',
    startStateId: 'start',
    states: [
      { id: 'start' },
      {
        id: 'error',
        error: { allowedDestinations: allowed },
        source: { path: 'src/checkout.tsx', line: 24 },
      },
      { id: 'router' },
      { id: 'bridge' },
      { id: 'allowed_form', destination: true },
      { id: 'wrong_form', destination: true },
      { id: 'other_form', destination: true },
    ],
    edges,
  };
  return { flows: [flow] };
}

describe('retry destination retention evaluation corpus v1', () => {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as {
    version: number;
    cases: Case[];
  };

  it('replays the real comparator and matches labeled findings one to one', () => {
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map(({ id }) => id).sort()).toEqual([...requiredIds].sort());
    expect(new Set(corpus.cases.map(({ id }) => id)).size).toBe(corpus.cases.length);

    const allActual: Label[] = [];
    const allExpected: Label[] = [];
    let cleanFalsePositives = 0;
    for (const item of corpus.cases) {
      const before = revision(item.previousEdges);
      const after = revision(item.headEdges, item.headAllowedDestinations);
      const result = compareJourneyRecoveryDestinations({ previous: before, head: after });
      const actual = result.findings.map(
        ({ flowId, errorStateId, violation, destinationStateId, reachability }) => ({
          flowId,
          errorStateId,
          violation,
          ...(destinationStateId !== undefined ? { destinationStateId } : {}),
          reachability,
        }),
      );
      expect(score(actual, item.expected), `${item.id}: exact finding labels`).toEqual({
        truePositives: item.expected.length,
        falsePositives: 0,
        misses: 0,
        precision: item.expected.length ? 1 : null,
        recall: item.expected.length ? 1 : null,
      });
      if (item.category === 'clean') cleanFalsePositives += actual.length;
      if (item.expectedInconclusive) {
        expect(result.inconclusive).toContainEqual(
          expect.objectContaining({
            flowId: 'checkout',
            errorStateId: 'error',
            reason: item.expectedInconclusive,
          }),
        );
      } else {
        expect(result.inconclusive).toEqual([]);
      }
      allActual.push(...actual);
      allExpected.push(...item.expected);
    }

    expect(score(allActual, allExpected)).toEqual({
      truePositives: 3,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(cleanFalsePositives).toBe(0);
  });

  it('counts a wrong origin or destination label as both an extra and a miss', () => {
    const item = corpus.cases.find(({ id }) => id === 'wrong-first-destination-later-allowed')!;
    const actual = compareJourneyRecoveryDestinations({
      previous: revision(item.previousEdges),
      head: revision(item.headEdges),
    }).findings.map(({ flowId, errorStateId, violation, destinationStateId, reachability }) => ({
      flowId,
      errorStateId,
      violation,
      ...(destinationStateId !== undefined ? { destinationStateId } : {}),
      reachability,
    }));
    expect(score(actual, [{ ...item.expected[0]!, errorStateId: 'other-error' }])).toEqual({
      truePositives: 0,
      falsePositives: 1,
      misses: 1,
      precision: 0,
      recall: 0,
    });
  });
});
