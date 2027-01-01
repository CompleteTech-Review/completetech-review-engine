import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  buildDependencyManifestFanout,
  type DependencyManifestFanoutGroup,
} from '../src/dependency-manifest-fanout.js';
import type {
  DependencyReviewBinding,
  DependencyReviewChange,
} from '../src/dependency-review-delta.js';

interface CorpusCase {
  readonly id: string;
  readonly description: string;
  readonly binding: DependencyReviewBinding;
  readonly complete: boolean;
  readonly changes: readonly DependencyReviewChange[];
  readonly expectedStatus: 'complete' | 'inconclusive';
  readonly expectedCompleteness: 'complete' | 'incomplete';
  readonly expectedGroups: readonly DependencyManifestFanoutGroup[];
}

interface Corpus {
  readonly version: number;
  readonly description: string;
  readonly cases: readonly CorpusCase[];
}

interface LabeledGroup {
  readonly caseId: string;
  readonly group: DependencyManifestFanoutGroup;
}

const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/manifest-fanout-corpus-v1/corpus.json', import.meta.url),
);

const groupKey = ({ caseId, group }: LabeledGroup): string =>
  JSON.stringify([
    caseId,
    group.ecosystem,
    group.packageName,
    group.version,
    group.action,
    group.source,
    group.manifests,
  ]);

function score(expected: readonly LabeledGroup[], actual: readonly LabeledGroup[]) {
  const unmatched = expected.map(groupKey);
  let truePositives = 0;

  for (const observation of actual.map(groupKey)) {
    const index = unmatched.indexOf(observation);
    if (index < 0) continue;
    unmatched.splice(index, 1);
    truePositives += 1;
  }

  const extras = actual.length - truePositives;
  const misses = unmatched.length;
  const precisionDenominator = truePositives + extras;
  const recallDenominator = truePositives + misses;

  return {
    truePositives,
    extras,
    misses,
    precision: precisionDenominator > 0 ? truePositives / precisionDenominator : null,
    recall: recallDenominator > 0 ? truePositives / recallDenominator : null,
  };
}

function loadCorpus(): Corpus {
  return JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
}

describe('dependency manifest fanout corpus v1', () => {
  it('replays all cases and scores exact group and manifest membership', () => {
    const corpus = loadCorpus();
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map(({ id }) => id).sort()).toEqual(
      [
        'coexisting-versions',
        'complete-empty-control',
        'different-sources',
        'opposing-actions',
        'partial-empty-observation',
        'partial-observation',
        'repeated-row-one-path',
        'same-name-different-ecosystems',
        'three-path-fanout',
      ].sort(),
    );

    const expected: LabeledGroup[] = [];
    const actual: LabeledGroup[] = [];
    let scoreableCases = 0;
    let inconclusiveCases = 0;
    let visibleInconclusiveGroups = 0;

    for (const item of corpus.cases) {
      const result = buildDependencyManifestFanout(item.binding, {
        binding: item.binding,
        complete: item.complete,
        changes: item.changes,
      });

      expect(result.binding, item.id).toEqual(item.binding);
      expect(result.completeness, item.id).toBe(item.expectedCompleteness);
      expect(result.status, item.id).toBe(item.expectedStatus);
      expect(result.groups, item.id).toEqual(item.expectedGroups);

      if (!item.complete) {
        inconclusiveCases += 1;
        visibleInconclusiveGroups += result.groups.length;
        expect(result.status, `${item.id}: partial input must not be scored as clean`).toBe(
          'inconclusive',
        );
        continue;
      }

      scoreableCases += 1;
      for (const group of item.expectedGroups) {
        expected.push({ caseId: item.id, group });
      }
      for (const group of result.groups) {
        actual.push({ caseId: item.id, group });
      }
    }

    const metrics = score(expected, actual);
    const totalCases = corpus.cases.length;
    const coverage = scoreableCases / totalCases;

    expect(metrics).toEqual({
      truePositives: 11,
      extras: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(scoreableCases).toBe(7);
    expect(inconclusiveCases).toBe(2);
    expect(visibleInconclusiveGroups).toBe(1);
    expect(coverage).toBeCloseTo(7 / 9, 10);

    // Exchanging a manifest path between two equal-count groups must fail exact scoring.
    const coexisting = actual.filter(({ caseId }) => caseId === 'coexisting-versions');
    expect(coexisting).toHaveLength(2);
    expect(coexisting[0]!.group.manifests).toHaveLength(1);
    expect(coexisting[1]!.group.manifests).toHaveLength(1);

    const firstManifests = coexisting[0]!.group.manifests;
    const secondManifests = coexisting[1]!.group.manifests;
    const swapped = actual.map((entry) => {
      if (entry === coexisting[0]) {
        return { ...entry, group: { ...entry.group, manifests: secondManifests } };
      }
      if (entry === coexisting[1]) {
        return { ...entry, group: { ...entry.group, manifests: firstManifests } };
      }
      return entry;
    });

    const swappedScore = score(expected, swapped);
    expect(swappedScore.misses).toBeGreaterThan(0);
    expect(swappedScore.extras).toBeGreaterThan(0);
    expect(swappedScore).toEqual({
      truePositives: 9,
      extras: 2,
      misses: 2,
      precision: 9 / 11,
      recall: 9 / 11,
    });
  });
});
