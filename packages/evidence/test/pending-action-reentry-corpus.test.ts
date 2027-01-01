import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { describe, expect, it } from 'vitest';
import {
  compareJourneyPendingRepeatActions,
  type JourneyPendingRepeatActionObservation,
  type JourneyPendingRepeatActionsInput,
} from '../src/journey-pending-repeat-actions.js';

type CorpusCase = JourneyPendingRepeatActionsInput & {
  id: string;
  category: 'seeded' | 'clean';
  expected: JourneyPendingRepeatActionObservation[];
};

const corpusPath = new URL(
  '../../../fixtures/evaluation/pending-action-reentry-corpus-v1/corpus.json',
  import.meta.url,
);
const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as {
  version: number;
  cases: CorpusCase[];
};

type Label = JourneyPendingRepeatActionObservation & { caseId: string };

function score(actual: readonly Label[], expected: readonly Label[]) {
  // Match the entire observation, including source and visible feedback, within its case.
  const remaining = [...expected];
  for (const observation of actual) {
    const index = remaining.findIndex((label) => isDeepStrictEqual(label, observation));
    if (index !== -1) remaining.splice(index, 1);
  }
  const truePositives = expected.length - remaining.length;
  return {
    truePositives,
    falsePositives: actual.length - truePositives,
    misses: remaining.length,
    precision: actual.length ? truePositives / actual.length : null,
    recall: expected.length ? truePositives / expected.length : null,
  };
}

function replay() {
  const actual: Label[] = [];
  const expected: Label[] = [];
  for (const { id, category, before, after, retainedActions, expected: labels } of corpus.cases) {
    const result = compareJourneyPendingRepeatActions({ before, after, retainedActions });
    expect(result.status, id).toBe('complete');
    expect(result.diagnostics, id).toEqual([]);
    expect(result.evidenceLevel, id).toBe('model_inferred');
    if (category === 'clean') {
      expect(labels, id).toEqual([]);
      expect(result.observations, id).toEqual([]);
    } else {
      expect(labels.length, id).toBeGreaterThan(0);
    }
    for (const observation of result.observations) {
      expect(observation.code, id).toBe('repeat-action-reenabled-while-pending');
      expect(observation.evidenceLevel, id).toBe('model_inferred');
      expect(observation.duplicateSubmissionConfirmed, id).toBe(false);
      actual.push({ ...observation, caseId: id });
    }
    expected.push(...labels.map((label) => ({ ...label, caseId: id })));
  }
  return { actual, expected };
}

describe('JourneyWise pending action reentry corpus v1', () => {
  it('scores every newly repeatable action in its case, flow and pending step', () => {
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map(({ id }) => id).sort()).toEqual([
      'both-actions',
      'protection-restored',
      'retry-already-enabled',
      'retry-only',
      'submit-only',
    ]);
    const { actual, expected } = replay();
    expect(score(actual, expected)).toEqual({
      truePositives: 4,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
  });

  it.each([
    { field: 'caseId', value: 'both-actions' },
    { field: 'flowId', value: 'renewal' },
    { field: 'stepId', value: 'reservation' },
    { field: 'actionId', value: 'retry' },
  ])('penalizes a submit observation attributed to the wrong $field', ({ field, value }) => {
    const { actual, expected } = replay();
    const scrambled = actual.map((item) =>
      item.caseId === 'submit-only' ? { ...item, [field]: value } : item,
    );
    expect(score(scrambled, expected)).toEqual({
      truePositives: 3,
      falsePositives: 1,
      misses: 1,
      precision: 0.75,
      recall: 0.75,
    });
  });

  it('cannot match the same label twice when submit is duplicated in place of retry', () => {
    const { actual, expected } = replay();
    const submit = actual.find(
      (item) => item.caseId === 'both-actions' && item.actionId === 'submit',
    )!;
    const duplicated = actual.map((item) =>
      item.caseId === 'both-actions' && item.actionId === 'retry' ? submit : item,
    );
    expect(score(duplicated, expected)).toEqual({
      truePositives: 3,
      falsePositives: 1,
      misses: 1,
      precision: 0.75,
      recall: 0.75,
    });
  });
});
