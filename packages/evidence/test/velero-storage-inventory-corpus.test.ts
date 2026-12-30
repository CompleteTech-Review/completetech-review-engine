import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  reviewVeleroStorageCoverage,
  type VeleroStorageCoverageAssessment,
  type VeleroStorageCoverageInput,
} from '../src/velero-storage-coverage.js';

type Label = {
  schedule: { namespace: string; name: string };
  status: VeleroStorageCoverageAssessment['status'];
  paused: VeleroStorageCoverageAssessment['paused'];
  location?: { namespace: string; name: string };
  reason?: VeleroStorageCoverageAssessment['reason'];
};
type Case = VeleroStorageCoverageInput & { id: string; expected: Label[]; unscored?: string };
type Corpus = { schemaVersion: number; corpusId: string; cases: Case[] };

const corpusPath = fileURLToPath(
  new URL(
    '../../../fixtures/evaluation/velero-storage-inventory-corpus-v1/corpus.json',
    import.meta.url,
  ),
);
const requiredIds = [
  'seeded-r17',
  'corrected-r18',
  'independent-clean-r31',
  'partial-discovery-r41',
  'inventory-unavailable-r42',
  'revision-mismatch-r43',
] as const;

function label(item: VeleroStorageCoverageAssessment, input: VeleroStorageCoverageInput): Label {
  const sourceSchedule = input.schedules.find(
    (schedule) =>
      schedule.namespace === item.schedule.namespace && schedule.name === item.schedule.name,
  );
  const location =
    item.location ??
    (sourceSchedule?.storageLocationName
      ? { namespace: item.schedule.namespace, name: sourceSchedule.storageLocationName }
      : undefined);
  return {
    schedule: { namespace: item.schedule.namespace, name: item.schedule.name },
    status: item.status,
    paused: item.paused,
    ...(location ? { location } : {}),
    ...(item.reason ? { reason: item.reason } : {}),
  };
}

function key(item: Label): string {
  return JSON.stringify([
    item.schedule.namespace,
    item.schedule.name,
    item.status,
    item.paused,
    item.location?.namespace ?? null,
    item.location?.name ?? null,
    item.reason ?? null,
  ]);
}

function score(expected: readonly Label[], actual: readonly Label[]) {
  const remaining = expected.map(key);
  let truePositives = 0;
  for (const item of actual) {
    const index = remaining.indexOf(key(item));
    if (index < 0) continue;
    truePositives++;
    remaining.splice(index, 1);
  }
  const falsePositives = actual.length - truePositives;
  const falseNegatives = remaining.length;
  const precisionDenominator = truePositives + falsePositives;
  const recallDenominator = truePositives + falseNegatives;
  return {
    truePositives,
    falsePositives,
    falseNegatives,
    precision: precisionDenominator ? truePositives / precisionDenominator : null,
    recall: recallDenominator ? truePositives / recallDenominator : null,
  };
}

function loadCorpus(): Corpus {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(corpus.schemaVersion).toBe(1);
  expect(corpus.corpusId).toBe('velero-storage-inventory-corpus-v1');
  const ids = corpus.cases.map(({ id }) => id);
  expect(new Set(ids).size).toBe(ids.length);
  expect([...ids].sort()).toEqual([...requiredIds].sort());
  return corpus;
}

describe('Velero storage inventory corpus v1', () => {
  it('matches independently written labels one to one for seeded, corrected, and clean revisions', () => {
    const corpus = loadCorpus();
    const scoreable = corpus.cases.filter((item) => !item.unscored);
    let expected: Label[] = [];
    let actual: Label[] = [];

    for (const item of scoreable) {
      const report = reviewVeleroStorageCoverage(item);
      const observed = report.assessments.map((assessment) => label(assessment, item));
      expect(score(item.expected, observed), item.id).toMatchObject({
        falsePositives: 0,
        falseNegatives: 0,
      });
      expected = [...expected, ...item.expected];
      actual = [...actual, ...observed];
    }

    expect(score(expected, actual)).toEqual({
      truePositives: 5,
      falsePositives: 0,
      falseNegatives: 0,
      precision: 1,
      recall: 1,
    });
  });

  it('keeps unknown states unscored and outside measured successes and failures', () => {
    const corpus = loadCorpus();
    const unscored = corpus.cases.filter((item) => item.unscored);
    expect(unscored.map(({ id }) => id).sort()).toEqual([
      'inventory-unavailable-r42',
      'partial-discovery-r41',
      'revision-mismatch-r43',
    ]);
    for (const item of unscored) {
      const report = reviewVeleroStorageCoverage(item);
      expect(
        report.assessments.map((assessment) => label(assessment, item)),
        item.id,
      ).toEqual(item.expected);
      expect(report.assessments.every(({ status }) => status === 'unknown')).toBe(true);
    }
    expect(score([], [])).toEqual({
      truePositives: 0,
      falsePositives: 0,
      falseNegatives: 0,
      precision: null,
      recall: null,
    });
  });

  it('fails a perturbed label and never reuses one expected label', () => {
    const item = loadCorpus().cases.find(({ id }) => id === 'seeded-r17')!;
    const actual = reviewVeleroStorageCoverage(item).assessments.map((assessment) =>
      label(assessment, item),
    );
    expect(score(item.expected, [...actual, ...actual])).toMatchObject({
      truePositives: 2,
      falsePositives: 2,
      falseNegatives: 0,
    });
    const perturbed: Label[] = [
      { ...item.expected[0]!, schedule: { namespace: 'team-b', name: 'nightly' } },
    ];
    expect(score(perturbed, [actual[0]!])).toMatchObject({
      truePositives: 0,
      falsePositives: 1,
      falseNegatives: 1,
      precision: 0,
      recall: 0,
    });
  });
});
