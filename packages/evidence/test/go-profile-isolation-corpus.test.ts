import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  compareGoBuildProfileCycles,
  type GoBuildProfileCycle,
  type GoProfileObservation,
} from '../src/go-build-profile-cycles.js';
import type { ImportCycle } from '../src/import-cycle-delta.js';

type CycleLabel = { profile: GoBuildProfileCycle['profile'] } & ImportCycle;
type CorpusCase = {
  id: string;
  description: string;
  base: GoProfileObservation[];
  head: GoProfileObservation[];
  expected: GoBuildProfileCycle[];
  labels: CycleLabel[];
  unresolved?: string[];
};
type Corpus = {
  schemaVersion: number;
  corpusId: string;
  checkerVersion: string;
  scope: string;
  cases: CorpusCase[];
};

const corpusPath = fileURLToPath(
  new URL(
    '../../../fixtures/evaluation/go-profile-isolation-corpus-v1/corpus.json',
    import.meta.url,
  ),
);

function cycleKey(item: CycleLabel): string {
  return JSON.stringify([
    item.profile.targetOS,
    item.profile.architecture,
    [...item.profile.buildTags].sort(),
    item.status,
    [...item.modules].sort(),
    item.witness,
  ]);
}

function scoreOneToOne(expected: readonly CycleLabel[], actual: readonly CycleLabel[]) {
  const remaining = expected.map(cycleKey);
  let truePositives = 0;
  for (const item of actual) {
    const index = remaining.indexOf(cycleKey(item));
    if (index < 0) continue;
    truePositives++;
    remaining.splice(index, 1);
  }
  const falsePositives = actual.length - truePositives;
  const falseNegatives = remaining.length;
  return {
    truePositives,
    falsePositives,
    falseNegatives,
    precision: truePositives / (truePositives + falsePositives),
    recall: truePositives / (truePositives + falseNegatives),
  };
}

function loadCorpus(): Corpus {
  const value = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(value.schemaVersion).toBe(1);
  expect(value.corpusId).toBe('go-profile-isolation-corpus-v1');
  expect(value.checkerVersion).toBe('1.0.0');
  expect(value.cases.map(({ id }) => id)).toEqual([
    'linux-cycle-with-complementary-profile-edge',
    'corrected-cycle-revision',
    'clean-profile-and-tag-permutation',
    'conflicting-duplicate-profile',
    'missing-counterpart-profile',
  ]);
  return value;
}

describe('Go build profile isolation evaluation corpus v1', () => {
  it('replays exact normalized profiles and cycle members for every case', () => {
    const value = loadCorpus();
    for (const example of value.cases) {
      const result = compareGoBuildProfileCycles(example);
      expect(result.evidenceCeiling, example.id).toBe('static_tool');
      expect(result.profiles, example.id).toEqual(example.expected);
    }
    const seeded = value.cases[0]!;
    expect(seeded.expected.map(({ profile, cycles }) => [profile, cycles])).toEqual([
      [{ targetOS: 'darwin', architecture: 'arm64', buildTags: ['fast'] }, []],
      [
        { targetOS: 'linux', architecture: 'amd64', buildTags: ['fast'] },
        [
          {
            status: 'new',
            modules: ['example/a', 'example/b'],
            witness: ['example/a', 'example/b', 'example/a'],
          },
        ],
      ],
    ]);
  });

  it('scores exact profile and cycle labels one to one and treats wrong attribution as a miss and an extra', () => {
    const value = loadCorpus();
    const expected = value.cases.flatMap(({ labels }) => labels);
    const actual = value.cases.flatMap((example) =>
      compareGoBuildProfileCycles(example).profiles.flatMap((entry) =>
        entry.status === 'complete'
          ? entry.cycles!.map((cycle) => ({ profile: entry.profile, ...cycle }))
          : [],
      ),
    );
    expect(scoreOneToOne(expected, actual)).toEqual({
      truePositives: 1,
      falsePositives: 0,
      falseNegatives: 0,
      precision: 1,
      recall: 1,
    });

    const wrongProfile = expected.map((item) => ({
      ...item,
      profile: { ...item.profile, targetOS: 'darwin' },
    }));
    expect(scoreOneToOne(wrongProfile, actual)).toEqual({
      truePositives: 0,
      falsePositives: 1,
      falseNegatives: 1,
      precision: 0,
      recall: 0,
    });
  });

  it('keeps incomplete profile outcomes out of the measured score', () => {
    const value = loadCorpus();
    const unresolved = value.cases.filter((example) => example.unresolved);
    expect(unresolved.map(({ id }) => id)).toEqual([
      'conflicting-duplicate-profile',
      'missing-counterpart-profile',
    ]);
    for (const example of unresolved) {
      expect(
        compareGoBuildProfileCycles(example).profiles.some((entry) => entry.status !== 'complete'),
        example.id,
      ).toBe(true);
    }
    expect(unresolved.flatMap(({ unresolved: ids }) => ids)).toEqual([
      'conflicting-duplicate-profile',
      'missing-counterpart-profile',
    ]);
  });
});
