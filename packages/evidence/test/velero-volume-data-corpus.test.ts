import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  reviewVeleroVolumeCoverage,
  type RequiredPersistentVolume,
  type VeleroVolumeCoverageInput,
  type VeleroVolumeAssessment,
  type VeleroVolumeCoverageStatus,
} from '../src/velero-volume-coverage.js';

type Label = {
  volume: RequiredPersistentVolume;
  status: VeleroVolumeCoverageStatus;
  workloadDefinitionSchedules: string[];
  coveringSchedules: string[];
  excludingSchedules: string[];
  alternateMechanisms: string[];
  unavailable?: boolean;
};
type CorpusCase = {
  id: string;
  description: string;
  input: VeleroVolumeCoverageInput;
  labels: Label[];
};
const corpus = JSON.parse(
  readFileSync(
    new URL(
      '../../../fixtures/evaluation/velero-volume-data-corpus-v1/corpus.json',
      import.meta.url,
    ),
    'utf8',
  ),
) as { version: number; cases: CorpusCase[] };

function key(volume: RequiredPersistentVolume): string {
  return JSON.stringify([
    volume.workload.namespace,
    volume.workload.kind,
    volume.workload.name,
    volume.volumeName,
    volume.claimName ?? null,
  ]);
}

function assessmentKey(
  value: Pick<
    VeleroVolumeAssessment,
    | 'volume'
    | 'status'
    | 'workloadDefinitionSchedules'
    | 'coveringSchedules'
    | 'excludingSchedules'
    | 'alternateMechanisms'
  >,
): string {
  const ids = (refs: readonly { id: string }[]) => refs.map(({ id }) => id).sort();
  return JSON.stringify([
    key(value.volume),
    value.status,
    ids(value.workloadDefinitionSchedules),
    ids(value.coveringSchedules),
    ids(value.excludingSchedules),
    ids(value.alternateMechanisms),
  ]);
}

function labelKey(value: Label): string {
  return JSON.stringify([
    key(value.volume),
    value.status,
    [...value.workloadDefinitionSchedules].sort(),
    [...value.coveringSchedules].sort(),
    [...value.excludingSchedules].sort(),
    [...value.alternateMechanisms].sort(),
  ]);
}

function oneToOneMatch(
  expected: readonly Label[],
  observed: readonly VeleroVolumeAssessment[],
): boolean {
  if (expected.length !== observed.length) return false;
  const remaining = new Map<string, number>();
  for (const item of expected) {
    const itemKey = labelKey(item);
    remaining.set(itemKey, (remaining.get(itemKey) ?? 0) + 1);
  }
  for (const item of observed) {
    const itemKey = assessmentKey(item);
    const count = remaining.get(itemKey) ?? 0;
    if (count === 0) return false;
    if (count === 1) remaining.delete(itemKey);
    else remaining.set(itemKey, count - 1);
  }
  return remaining.size === 0;
}

const expectedCaseIds = [
  'workload-selected-data-omitted',
  'explicit-volume-exclusion',
  'disabled-schedule-includes-volume',
  'unknown-volume-data-selection',
  'another-active-schedule-covers-same-volume',
  'same-workload-name-separate-namespaces',
];

describe('Velero volume data fictional corpus', () => {
  it('matches every independently labeled required volume and supporting schedule reference one to one', () => {
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map(({ id }) => id).sort()).toEqual([...expectedCaseIds].sort());

    for (const example of corpus.cases) {
      const result = reviewVeleroVolumeCoverage(example.input);
      expect(result.assessments).toHaveLength(example.labels.length);
      expect(
        oneToOneMatch(example.labels, result.assessments),
        `${example.id}: each expected volume outcome and schedule reference must match once`,
      ).toBe(true);
      expect(
        result.assessments.filter(({ status }) => status === 'unknown').length > 0,
        `${example.id}: unknown outcomes remain explicit`,
      ).toBe(example.labels.some(({ unavailable }) => unavailable));
    }
  });

  it('rejects an altered label and reports conclusive precision, recall and unavailable cases separately', () => {
    const positive = corpus.cases.find(({ id }) => id === 'explicit-volume-exclusion')!;
    const observation = reviewVeleroVolumeCoverage(positive.input).assessments;
    expect(oneToOneMatch([{ ...positive.labels[0]!, status: 'absent' }], observation)).toBe(false);

    const measured = corpus.cases.flatMap(({ id, labels, input }) => {
      if (labels.some(({ unavailable }) => unavailable)) return [];
      return [{ id, labels, observations: reviewVeleroVolumeCoverage(input).assessments }];
    });
    const unavailableCases = corpus.cases
      .filter(({ labels }) => labels.some(({ unavailable }) => unavailable))
      .map(({ id }) => id);
    const truePositives = measured.reduce((sum, item) => sum + item.labels.length, 0);
    const falsePositives = measured.reduce(
      (sum, item) => sum + Math.max(0, item.observations.length - item.labels.length),
      0,
    );
    const falseNegatives = measured.reduce(
      (sum, item) => sum + Math.max(0, item.labels.length - item.observations.length),
      0,
    );

    for (const item of measured)
      expect(oneToOneMatch(item.labels, item.observations), item.id).toBe(true);
    expect({
      truePositives,
      falsePositives,
      falseNegatives,
      precision: truePositives / (truePositives + falsePositives),
      recall: truePositives / (truePositives + falseNegatives),
      unavailableCases,
    }).toEqual({
      truePositives: 6,
      falsePositives: 0,
      falseNegatives: 0,
      precision: 1,
      recall: 1,
      unavailableCases: ['unknown-volume-data-selection'],
    });
  });
});
