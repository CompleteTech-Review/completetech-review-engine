import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  reviewVeleroRestoreVolumeFit,
  type VeleroRestoreVolumeFitInput,
  type VeleroRestoreVolumeFitStatus,
} from '../src/velero-restore-volume-fit.js';

type Label = {
  namespace: string;
  kind: string;
  name: string;
  claimName: string | null;
  volumeName: string;
  status: VeleroRestoreVolumeFitStatus;
};
type Case = { id: string; input: VeleroRestoreVolumeFitInput; labels: Label[] };
type Observation = Label & { caseId: string };
type Reason = 'missing-source-data' | 'excluded-by-restore';

const corpus = JSON.parse(
  readFileSync(
    new URL(
      '../../../fixtures/evaluation/restore-volume-selection-corpus-v1/corpus.json',
      import.meta.url,
    ),
    'utf8',
  ),
) as { version: number; cases: Case[] };

function replay({ id, input, labels }: Case) {
  const report = reviewVeleroRestoreVolumeFit(input);
  const actual = report.assessments.map(({ volume, status }) => ({
    caseId: id,
    ...volume.workload,
    claimName: volume.claimName ?? null,
    volumeName: volume.volumeName,
    status,
  }));
  return { id, input, report, actual, expected: labels.map((label) => ({ ...label, caseId: id })) };
}

const results = corpus.cases.map(replay);

function resultFor(caseId: string) {
  const result = results.find(({ id }) => id === caseId);
  if (!result) throw new Error(`Missing corpus case ${caseId}`);
  return result;
}

function key({ caseId, namespace, kind, name, claimName, volumeName, status }: Observation) {
  return JSON.stringify([caseId, namespace, kind, name, claimName, volumeName, status]);
}

function score(expected: Observation[], actual: Observation[], reason?: Reason) {
  const include = ({ status }: Observation) =>
    reason
      ? status === reason
      : status === 'missing-source-data' || status === 'excluded-by-restore';
  const remaining = expected.filter(include).map(key);
  const observations = actual.filter(include);
  let truePositives = 0;
  for (const observation of observations) {
    const index = remaining.indexOf(key(observation));
    if (index < 0) continue;
    remaining.splice(index, 1);
    truePositives++;
  }
  const falsePositives = observations.length - truePositives;
  const falseNegatives = remaining.length;
  const recallDenominator = truePositives + falseNegatives;
  return {
    truePositives,
    falsePositives,
    falseNegatives,
    precision: observations.length ? truePositives / observations.length : null,
    recall: recallDenominator ? truePositives / recallDenominator : null,
  };
}

describe('Velero restore volume selection corpus v1', () => {
  it('checks each scoped outcome, including clean and unavailable controls', () => {
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map(({ id }) => id).sort()).toEqual([
      'complete-selection',
      'metadata-only',
      'repaired-selection',
      'split-defects',
      'unknown-capture',
    ]);
    for (const { id, input, report, actual, expected } of results) {
      expect(report.evidenceLevel).toBe('model_inferred');
      expect(report.selectedBackup).toEqual(input.selectedBackup);
      expect(actual, id).toHaveLength(input.requiredVolumes.length);
      expect(actual.map(key).sort(), id).toEqual(expected.map(key).sort());
    }
    for (const id of ['complete-selection', 'repaired-selection']) {
      expect(
        resultFor(id).actual.map(({ status }) => status),
        id,
      ).toEqual(['fits', 'fits']);
    }
  });

  it('distinguishes metadata without data from uncertain capture', () => {
    const metadata = { workloadMetadataPresent: true, selectedForRestore: true };
    expect(resultFor('metadata-only').report.assessments).toMatchObject([
      { ...metadata, sourceDataPresent: false, status: 'missing-source-data' },
    ]);
    const unknown = resultFor('unknown-capture');
    expect(unknown.report.assessments).toMatchObject([
      { ...metadata, sourceDataPresent: 'unknown', status: 'unknown' },
    ]);
    expect(score(unknown.expected, unknown.actual)).toEqual({
      truePositives: 0,
      falsePositives: 0,
      falseNegatives: 0,
      precision: null,
      recall: null,
    });
  });

  it('repairs both defects by changing the selected backup and explicitly including both volumes', () => {
    const seeded = resultFor('split-defects').input;
    const repaired = resultFor('repaired-selection').input;
    const [east, west] = seeded.requiredVolumes;
    expect(east!.workload.namespace).toBe('east');
    expect(west).toEqual({ ...east, workload: { ...east!.workload, namespace: 'west' } });
    expect(seeded.backups).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ ...seeded.selectedBackup, volumeData: [west] }),
        expect.objectContaining({ ...repaired.selectedBackup, volumeData: [east, west] }),
      ]),
    );
    expect(seeded.restoreSelection).toMatchObject({
      kind: 'explicit',
      included: [east],
      excluded: [west],
    });
    expect(repaired.requiredVolumes).toEqual(seeded.requiredVolumes);
    expect(repaired.backups).toEqual(seeded.backups);
    expect(repaired.selectedBackup).not.toEqual(seeded.selectedBackup);
    expect(repaired.restoreSelection).toMatchObject({
      kind: 'explicit',
      included: [east, west],
      excluded: [],
    });
  });

  it('measures each defect reason independently and keeps fits and unknown out of the totals', () => {
    const expected = results.flatMap((result) => result.expected);
    const actual = results.flatMap((result) => result.actual);
    const perfect = { falsePositives: 0, falseNegatives: 0, precision: 1, recall: 1 };
    expect(score(expected, actual, 'missing-source-data')).toEqual({
      ...perfect,
      truePositives: 2,
    });
    expect(score(expected, actual, 'excluded-by-restore')).toEqual({
      ...perfect,
      truePositives: 1,
    });
    expect(score(expected, actual)).toEqual({ ...perfect, truePositives: 3 });
  });

  it('counts two misses when the same two reasons are assigned to the opposite namespaces', () => {
    const { expected, actual } = resultFor('split-defects');
    const [first, second] = actual;
    const swapped = [
      { ...first!, status: second!.status },
      { ...second!, status: first!.status },
    ];
    const reasons = (items: Observation[]) => items.map(({ status }) => status).sort();
    expect(reasons(swapped)).toEqual(reasons(expected));
    const miss = {
      truePositives: 0,
      falsePositives: 1,
      falseNegatives: 1,
      precision: 0,
      recall: 0,
    };
    expect(score(expected, swapped, 'missing-source-data')).toEqual(miss);
    expect(score(expected, swapped, 'excluded-by-restore')).toEqual(miss);
    expect(score(expected, swapped)).toEqual({ ...miss, falsePositives: 2, falseNegatives: 2 });
  });

  it('never reuses a label or borrows a match from another case, workload, claim or volume', () => {
    const { expected, actual } = resultFor('metadata-only');
    expect(score(expected, [...actual, ...actual])).toMatchObject({
      truePositives: 1,
      falsePositives: 1,
    });
    for (const field of ['caseId', 'namespace', 'kind', 'name', 'claimName', 'volumeName']) {
      expect(score(expected, [{ ...actual[0]!, [field]: 'other' }]), field).toMatchObject({
        truePositives: 0,
        falsePositives: 1,
        falseNegatives: 1,
      });
    }
  });
});
