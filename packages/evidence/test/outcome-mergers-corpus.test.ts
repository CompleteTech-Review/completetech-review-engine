import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  compareJourneyActionOutcomeConvergence,
  type JourneyActionOutcomeSnapshot,
} from '../src/journey-action-outcome-convergence.js';

type Label = {
  prId: string;
  flowId: string;
  stateId: string;
  actionId: string;
  outcomes: [string, string];
};
type Case = {
  prId: string;
  id: string;
  before: JourneyActionOutcomeSnapshot;
  after: JourneyActionOutcomeSnapshot;
  expected: Omit<Label, 'prId'>[];
};
const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/outcome-mergers-v1/corpus.json', import.meta.url),
);

function labelKey(label: Label): string {
  return JSON.stringify([label.prId, label.flowId, label.stateId, label.actionId, label.outcomes]);
}

function score(expected: readonly Label[], actual: readonly Label[]) {
  const remaining = expected.map(labelKey);
  let truePositives = 0;
  for (const label of actual) {
    const index = remaining.indexOf(labelKey(label));
    if (index < 0) continue;
    truePositives++;
    remaining.splice(index, 1);
  }
  const falsePositives = actual.length - truePositives;
  const misses = remaining.length;
  return {
    truePositives,
    falsePositives,
    misses,
    precision: actual.length ? truePositives / actual.length : null,
    recall: expected.length ? truePositives / expected.length : null,
  };
}

describe('Journey action outcome merger corpus v1', () => {
  it('replays every synthetic PR and scores exact PR, action, and outcome-pair attribution', () => {
    const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as {
      version: number;
      cases: Case[];
    };
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map(({ id }) => id).sort()).toEqual(
      [
        'distinct-destinations-remain-distinct',
        'pre-existing-convergence',
        'same-action-label-in-separate-states',
        'success-validation-share-destination',
        'three-outcomes-collapse',
      ].sort(),
    );

    const expected: Label[] = [];
    const actual: Label[] = [];
    for (const item of corpus.cases) {
      const result = compareJourneyActionOutcomeConvergence({
        before: item.before,
        after: item.after,
      });
      expect(result.status, item.id).toBe('complete');
      const observed = result.diagnostics
        .filter((diagnostic) => diagnostic.code === 'outcome-convergence')
        .map((diagnostic) => ({
          prId: item.prId,
          flowId: diagnostic.flowId,
          stateId: diagnostic.stateId,
          actionId: diagnostic.actionId,
          outcomes: [...diagnostic.outcomes] as [string, string],
        }));
      const labeled = item.expected.map((label) => ({ prId: item.prId, ...label }));
      expect(observed.map(labelKey), item.id).toEqual(labeled.map(labelKey));
      expected.push(...labeled);
      actual.push(...observed);
    }

    const result = score(expected, actual);
    console.info('Outcome merger exact attribution scores', result);
    expect(result).toEqual({
      truePositives: 5,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });

    const movedResult = [...actual];
    movedResult[0] = { ...movedResult[0]!, prId: 'pr-elsewhere' };
    expect(score(expected, movedResult)).toEqual({
      truePositives: 4,
      falsePositives: 1,
      misses: 1,
      precision: 0.8,
      recall: 0.8,
    });
  });
});
