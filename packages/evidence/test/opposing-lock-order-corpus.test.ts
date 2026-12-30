import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  findLockOrderInversions,
  type LockOrderObservation,
} from '../src/lock-order-inversions.js';

type Witness = { actor: string; path: string; line: number };
type Label = {
  firstLock: string;
  secondLock: string;
  forward: Witness;
  reverse: Witness;
  evidenceLevel: 'model_inferred';
};
type CorpusCase = {
  id: string;
  description: string;
  complete: boolean;
  observations: LockOrderObservation[];
  expected: Label[];
  unavailable: boolean;
};

const corpus = JSON.parse(
  readFileSync(
    new URL(
      '../../../fixtures/evaluation/opposing-lock-order-corpus-v1/corpus.json',
      import.meta.url,
    ),
    'utf8',
  ),
) as { version: number; cases: CorpusCase[] };

function labelKey(label: Label): string {
  return JSON.stringify([
    label.firstLock,
    label.secondLock,
    label.forward.actor,
    label.forward.path,
    label.forward.line,
    label.reverse.actor,
    label.reverse.path,
    label.reverse.line,
    label.evidenceLevel,
  ]);
}

function score(expected: readonly string[], actual: readonly string[]) {
  const unmatched = [...expected];
  let truePositives = 0;
  for (const observation of actual) {
    const index = unmatched.indexOf(observation);
    if (index >= 0) {
      unmatched.splice(index, 1);
      truePositives++;
    }
  }
  const falsePositives = actual.length - truePositives;
  const misses = unmatched.length;
  return {
    truePositives,
    falsePositives,
    misses,
    precision: truePositives / (truePositives + falsePositives) || 0,
    recall: truePositives / (truePositives + misses) || 0,
  };
}

function observedLabels(observations: readonly LockOrderObservation[]): Label[] {
  return findLockOrderInversions({ complete: true, observations }).findings.map((finding) => ({
    firstLock: finding.firstLock,
    secondLock: finding.secondLock,
    forward: {
      actor: finding.forward.actor,
      path: finding.forward.location.path,
      line: finding.forward.location.line,
    },
    reverse: {
      actor: finding.reverse.actor,
      path: finding.reverse.location.path,
      line: finding.reverse.location.line,
    },
    evidenceLevel: finding.evidenceLevel,
  }));
}

const expectedCaseIds = [
  'corrected-acquisition-order',
  'incomplete-inventory-with-opposing-orders',
  'multiple-forward-witnesses-and-repeats',
  'single-actor-takes-both-orders',
];

describe('RaceWatch opposing lock order synthetic corpus v1', () => {
  it('requires stable cases and matches independently authored pair and witness labels', () => {
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map(({ id }) => id).sort()).toEqual([...expectedCaseIds].sort());

    for (const example of corpus.cases) {
      const result = findLockOrderInversions({
        complete: example.complete,
        observations: example.observations,
      });
      expect(result.complete, example.id).toBe(example.complete);
      expect(result.evidenceLevel, example.id).toBe('model_inferred');
      expect(
        result.findings.map((finding) => finding.evidenceLevel),
        example.id,
      ).toEqual(example.expected.map(() => 'model_inferred'));
      expect(
        result.findings.map((finding) =>
          labelKey({
            firstLock: finding.firstLock,
            secondLock: finding.secondLock,
            forward: {
              actor: finding.forward.actor,
              path: finding.forward.location.path,
              line: finding.forward.location.line,
            },
            reverse: {
              actor: finding.reverse.actor,
              path: finding.reverse.location.path,
              line: finding.reverse.location.line,
            },
            evidenceLevel: finding.evidenceLevel,
          }),
        ),
        `${example.id}: exact pair and source witnesses`,
      ).toEqual(example.expected.map(labelKey));

      const reordered = findLockOrderInversions({
        complete: example.complete,
        observations: [...example.observations].reverse(),
      });
      expect(reordered.findings, `${example.id}: input order stability`).toEqual(result.findings);
    }
  });

  it('scores complete cases one to one and keeps incomplete inventories separate', () => {
    const expected: string[] = [];
    const actual: string[] = [];
    const unavailableCases: string[] = [];
    for (const example of corpus.cases) {
      if (example.unavailable) {
        unavailableCases.push(example.id);
        expect(example.complete, example.id).toBe(false);
        expect(
          findLockOrderInversions({
            complete: example.complete,
            observations: example.observations,
          }).summary,
          example.id,
        ).toMatch(/inventory is incomplete/);
        continue;
      }
      expect(example.complete, example.id).toBe(true);
      expected.push(...example.expected.map(labelKey));
      actual.push(...observedLabels(example.observations).map(labelKey));
    }

    expect(score(expected, actual)).toEqual({
      truePositives: 1,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(unavailableCases).toEqual(['incomplete-inventory-with-opposing-orders']);

    const changedLabel = [...actual];
    changedLabel[0] = labelKey({
      ...corpus.cases[0]!.expected[0]!,
      firstLock: 'lock:wrong',
    });
    expect(score(expected, changedLabel)).toEqual({
      truePositives: 0,
      falsePositives: 1,
      misses: 1,
      precision: 0,
      recall: 0,
    });
  });
});
