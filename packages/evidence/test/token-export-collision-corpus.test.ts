import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  compareDesignTokenNameCollisions,
  DESIGN_TOKEN_NAME_COLLISIONS_VERSION,
  type DesignTokenNameCollisionDiagnostic,
  type DesignTokenNameCollisionInput,
} from '../src/design-token-name-collisions.js';

type CorpusCase = DesignTokenNameCollisionInput & {
  id: string;
  description: string;
  labels: {
    conclusive: boolean;
    observations: DesignTokenNameCollisionDiagnostic[];
  };
};

const corpus = JSON.parse(
  readFileSync(
    new URL(
      '../../../fixtures/evaluation/visualguard-token-name-collision-v1/corpus.json',
      import.meta.url,
    ),
    'utf8',
  ),
) as {
  schemaVersion: number;
  corpusId: string;
  comparatorVersion: string;
  cases: CorpusCase[];
};

function observationKey(value: DesignTokenNameCollisionDiagnostic): string {
  return JSON.stringify({
    theme: value.theme,
    scope: value.scope,
    emittedName: value.emittedName,
    key: value.key,
    conflictsWith: value.conflictsWith,
    locations: [...value.locations].sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line),
    conflictsWithLocations: [...value.conflictsWithLocations].sort(
      (a, b) => a.file.localeCompare(b.file) || a.line - b.line,
    ),
  });
}

function score(
  expected: readonly DesignTokenNameCollisionDiagnostic[],
  observed: readonly DesignTokenNameCollisionDiagnostic[],
) {
  const remaining = new Map<string, number>();
  for (const item of expected) {
    const key = observationKey(item);
    remaining.set(key, (remaining.get(key) ?? 0) + 1);
  }
  let truePositives = 0;
  let falsePositives = 0;
  for (const item of observed) {
    const key = observationKey(item);
    const count = remaining.get(key) ?? 0;
    if (count === 0) falsePositives++;
    else {
      truePositives++;
      if (count === 1) remaining.delete(key);
      else remaining.set(key, count - 1);
    }
  }
  const falseNegatives = [...remaining.values()].reduce((sum, count) => sum + count, 0);
  return { truePositives, falsePositives, falseNegatives };
}

const expectedCaseIds = [
  'rename-three-keys-collide-with-controls',
  'fixed-export-removes-new-conflicts',
  'incomplete-after-inventory',
];

describe('VisualGuard token export collision fictional corpus', () => {
  it('replays every versioned case and checks exact labeled observations and completeness', () => {
    expect(corpus.schemaVersion).toBe(1);
    expect(corpus.corpusId).toBe('visualguard-token-name-collision-v1');
    expect(corpus.comparatorVersion).toBe(DESIGN_TOKEN_NAME_COLLISIONS_VERSION);
    expect(corpus.cases.map(({ id }) => id).sort()).toEqual([...expectedCaseIds].sort());

    for (const example of corpus.cases) {
      const result = compareDesignTokenNameCollisions(example);
      expect(result.conclusive, example.id).toBe(example.labels.conclusive);
      if (!result.conclusive) {
        expect(result.diagnostics, example.id).toEqual([]);
        continue;
      }
      expect(
        score(example.labels.observations, result.diagnostics),
        `${example.id}: exact observation, including attribution, matching`,
      ).toEqual({
        truePositives: example.labels.observations.length,
        falsePositives: 0,
        falseNegatives: 0,
      });
    }
  });

  it('scores extras and misses and excludes incomplete inventories from cleanliness metrics', () => {
    const measured = corpus.cases.filter(({ labels }) => labels.conclusive);
    const unavailable = corpus.cases.filter(({ labels }) => !labels.conclusive);
    let truePositives = 0;
    let falsePositives = 0;
    let falseNegatives = 0;
    for (const example of measured) {
      const result = compareDesignTokenNameCollisions(example);
      const counts = score(example.labels.observations, result.diagnostics);
      truePositives += counts.truePositives;
      falsePositives += counts.falsePositives;
      falseNegatives += counts.falseNegatives;
    }
    expect({
      truePositives,
      falsePositives,
      falseNegatives,
      precision: truePositives / (truePositives + falsePositives),
      recall: truePositives / (truePositives + falseNegatives),
      unavailableCaseIds: unavailable.map(({ id }) => id),
    }).toEqual({
      truePositives: 3,
      falsePositives: 0,
      falseNegatives: 0,
      precision: 1,
      recall: 1,
      unavailableCaseIds: ['incomplete-after-inventory'],
    });

    const incomplete = compareDesignTokenNameCollisions(unavailable[0]!);
    expect(incomplete.conclusive).toBe(false);
    expect(incomplete.diagnostics).toEqual([]);

    const positive = measured[0]!;
    const observed = compareDesignTokenNameCollisions(positive).diagnostics;
    const intentionallyWrong = [
      ...positive.labels.observations.slice(1),
      { ...positive.labels.observations[0]!, emittedName: '--wrong-label' },
    ];
    expect(score(intentionallyWrong, observed)).toEqual({
      truePositives: 2,
      falsePositives: 1,
      falseNegatives: 1,
    });
  });
});
