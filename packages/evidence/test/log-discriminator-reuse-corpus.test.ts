import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  LOG_DISCRIMINATOR_COLLISIONS_VERSION,
  compareLogDiscriminatorCollisions,
  type LogDiscriminatorCollision,
  type LogDiscriminatorCollisionsInput,
  type LogDiscriminatorUncertainty,
} from '../src/log-discriminator-collisions.js';

type ExpectedOutcome = {
  status: 'complete' | 'inconclusive';
  collisions: LogDiscriminatorCollision[];
  uncertainties: LogDiscriminatorUncertainty[];
};

type CorpusCase = {
  id: string;
  input: LogDiscriminatorCollisionsInput;
  expected: ExpectedOutcome;
};

type Corpus = {
  version: number;
  cases: CorpusCase[];
};

const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/log-discriminator-reuse-v1/corpus.json', import.meta.url),
);

const collisionKey = (caseId: string, collision: LogDiscriminatorCollision) =>
  JSON.stringify([
    caseId,
    collision.streamId,
    collision.discriminatorField,
    collision.valueType,
    collision.value,
    collision.events.map((event) => [
      event.eventIdentity,
      event.eventName,
      event.locations.map((loc) => [loc.path, loc.line]),
    ]),
  ]);

const uncertaintyKey = (caseId: string, uncertainty: LogDiscriminatorUncertainty) =>
  JSON.stringify([
    caseId,
    uncertainty.reason,
    uncertainty.streamId ?? null,
    uncertainty.eventIdentity ?? null,
    uncertainty.eventName ?? null,
    uncertainty.location ? [uncertainty.location.path, uncertainty.location.line] : null,
  ]);

function score(expected: readonly string[], actual: readonly string[]) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const item of actual) {
    const index = remaining.indexOf(item);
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

describe('log discriminator reuse corpus v1', () => {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;

  it('replays every synthetic PR and scores collision attribution and uncertainties', () => {
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map((item) => item.id).sort()).toEqual(
      [
        'duplicate-input-rows',
        'dynamic-discriminator-uncertainty',
        'identical-literals-unrelated-streams',
        'newly-shared-tag-multiple-producers',
        'resolved-collision',
        'typed-numeric-and-string-tags',
      ].sort(),
    );

    const expectedCollisions: string[] = [];
    const actualCollisions: string[] = [];
    const expectedUncertainties: string[] = [];
    const actualUncertainties: string[] = [];

    for (const item of corpus.cases) {
      const result = compareLogDiscriminatorCollisions(item.input);
      expect(result.validatorVersion, item.id).toBe(LOG_DISCRIMINATOR_COLLISIONS_VERSION);
      expect(result.evidenceCeiling, item.id).toBe('static_tool');
      expect(result.beforeVersion, item.id).toBe(item.input.before.contract.version);
      expect(result.afterVersion, item.id).toBe(item.input.after.contract.version);
      expect(result.status, item.id).toBe(item.expected.status);
      expect(result.collisions, item.id).toEqual(item.expected.collisions);
      expect(result.uncertainties, item.id).toEqual(item.expected.uncertainties);

      expectedCollisions.push(
        ...item.expected.collisions.map((collision) => collisionKey(item.id, collision)),
      );
      actualCollisions.push(
        ...result.collisions.map((collision) => collisionKey(item.id, collision)),
      );
      expectedUncertainties.push(
        ...item.expected.uncertainties.map((uncertainty) => uncertaintyKey(item.id, uncertainty)),
      );
      actualUncertainties.push(
        ...result.uncertainties.map((uncertainty) => uncertaintyKey(item.id, uncertainty)),
      );
    }

    const collisionScore = score(expectedCollisions, actualCollisions);
    const uncertaintyScore = score(expectedUncertainties, actualUncertainties);
    console.info('Log discriminator reuse corpus scores', {
      collisions: collisionScore,
      uncertainties: uncertaintyScore,
    });

    expect(collisionScore).toEqual({
      truePositives: 2,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(uncertaintyScore).toEqual({
      truePositives: 1,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });

    const movedActual = [...actualCollisions];
    const sharedCase = corpus.cases.find(
      (item) => item.id === 'newly-shared-tag-multiple-producers',
    );
    expect(sharedCase).toBeDefined();
    const sharedCollision = sharedCase!.expected.collisions[0]!;
    const sharedKey = collisionKey(sharedCase!.id, sharedCollision);
    movedActual[movedActual.indexOf(sharedKey)] = collisionKey(
      'resolved-collision',
      sharedCollision,
    );

    expect(score(expectedCollisions, movedActual)).toEqual({
      truePositives: 1,
      falsePositives: 1,
      misses: 1,
      precision: 0.5,
      recall: 0.5,
    });
  });
});
