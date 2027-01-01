import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  BACKUP_EXCLUSION_COVERAGE_VERSION,
  reviewBackupExclusionCoverage,
  type BackupExclusionCoverageInput,
  type BackupCoverageStatus,
} from '../src/backup-exclusion-coverage.js';

type Observation = { caseId: string; kind: string; hostId: string; path: string };
type Case = {
  id: string;
  description: string;
  input: {
    requiredSources: BackupExclusionCoverageInput['requiredSources'];
    before: Omit<BackupExclusionCoverageInput, 'requiredSources'>;
    after: Omit<BackupExclusionCoverageInput, 'requiredSources'>;
  };
  expected: {
    newlyExcluded: { hostId: string; path: string }[];
    preexistingAbsent: { hostId: string; path: string }[];
    unavailable: {
      hostId: string;
      path: string;
      beforeStatus: BackupCoverageStatus;
      afterStatus: BackupCoverageStatus;
    }[];
  };
};
type Corpus = {
  schemaVersion: number;
  corpusId: string;
  checkerVersion: string;
  scope: string;
  cases: Case[];
};
type Score = {
  truePositives: number;
  falsePositives: number;
  falseNegatives: number;
  precisionDenominator: number;
  recallDenominator: number;
  precision: number | null;
  recall: number | null;
};

const corpusPath = fileURLToPath(
  new URL('./fixtures/evaluation/backup-exclusion-loss-corpus-v1/corpus.json', import.meta.url),
);

function key(observation: Observation): string {
  return JSON.stringify([
    observation.caseId,
    observation.kind,
    observation.hostId,
    observation.path,
  ]);
}

function scoreOneToOne(expected: readonly Observation[], actual: readonly Observation[]): Score {
  const remaining = expected.map(key);
  let truePositives = 0;
  for (const observation of actual) {
    const index = remaining.indexOf(key(observation));
    if (index < 0) continue;
    truePositives += 1;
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
    precisionDenominator,
    recallDenominator,
    precision: precisionDenominator > 0 ? truePositives / precisionDenominator : null,
    recall: recallDenominator > 0 ? truePositives / recallDenominator : null,
  };
}

function loadCorpus(): Corpus {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(corpus.schemaVersion).toBe(1);
  expect(corpus.corpusId).toBe('backup-exclusion-loss-corpus-v1');
  expect(corpus.checkerVersion).toBe(BACKUP_EXCLUSION_COVERAGE_VERSION);
  expect(corpus.scope).toMatch(/fictional.*no backup execution/i);
  expect(new Set(corpus.cases.map(({ id }) => id)).size).toBe(corpus.cases.length);
  return corpus;
}

function expectedKnown(entry: Case): Observation[] {
  return [
    ...entry.expected.newlyExcluded.map((source) => ({
      caseId: entry.id,
      kind: 'newly-excluded',
      ...source,
    })),
    ...entry.expected.preexistingAbsent.map((source) => ({
      caseId: entry.id,
      kind: 'preexisting-absent',
      ...source,
    })),
  ];
}

describe('backup exclusion loss corpus v1', () => {
  it('replays independent transition labels one to one and keeps uncertainty separate', () => {
    const corpus = loadCorpus();
    const expectedAll: Observation[] = [];
    const actualAll: Observation[] = [];
    const cleanControlIds: string[] = [];
    const unavailableIds: string[] = [];

    for (const entry of corpus.cases) {
      const before = reviewBackupExclusionCoverage({
        ...entry.input.before,
        requiredSources: entry.input.requiredSources,
      });
      const after = reviewBackupExclusionCoverage({
        ...entry.input.after,
        requiredSources: entry.input.requiredSources,
      });
      for (const report of [before, after]) {
        expect(report.checkerVersion).toBe(BACKUP_EXCLUSION_COVERAGE_VERSION);
        expect(report.evidenceLevel).toBe('model_inferred');
      }
      const beforeBySource = new Map(
        before.sources.map((source) => [`${source.hostId}\0${source.path}`, source]),
      );
      const afterBySource = new Map(
        after.sources.map((source) => [`${source.hostId}\0${source.path}`, source]),
      );
      const expected = expectedKnown(entry);
      const actual: Observation[] = [];
      const actualUnavailable: Case['expected']['unavailable'] = [];

      for (const required of entry.input.requiredSources) {
        const identity = `${required.hostId}\0${required.path}`;
        const prior = beforeBySource.get(identity)!;
        const current = afterBySource.get(identity)!;
        if (prior.status === 'covered' && current.status === 'excluded') {
          actual.push({
            caseId: entry.id,
            kind: 'newly-excluded',
            hostId: required.hostId,
            path: required.path,
          });
        }
        if (prior.status === 'absent' && current.status === 'absent') {
          actual.push({
            caseId: entry.id,
            kind: 'preexisting-absent',
            hostId: required.hostId,
            path: required.path,
          });
        }
        if (prior.status === 'covered' && current.status === 'covered') {
          cleanControlIds.push(`${entry.id}:${required.hostId}:${required.path}`);
        }
        if (prior.status === 'unknown' || current.status === 'unknown') {
          actualUnavailable.push({
            hostId: required.hostId,
            path: required.path,
            beforeStatus: prior.status,
            afterStatus: current.status,
          });
          unavailableIds.push(`${entry.id}:${required.hostId}:${required.path}`);
        }
      }
      expect(actualUnavailable, `${entry.id}: unavailable evidence`).toEqual(
        entry.expected.unavailable,
      );

      expect(scoreOneToOne(expected, actual), entry.id).toEqual({
        truePositives: expected.length,
        falsePositives: 0,
        falseNegatives: 0,
        precisionDenominator: expected.length,
        recallDenominator: expected.length,
        precision: expected.length ? 1 : null,
        recall: expected.length ? 1 : null,
      });
      expectedAll.push(...expected);
      actualAll.push(...actual);
    }

    const overall = scoreOneToOne(expectedAll, actualAll);
    console.info('backup-exclusion-loss-corpus-v1 scores', {
      overall,
      cleanControlIds,
      unavailableIds,
    });
    expect(cleanControlIds).toEqual([
      'alternate-disabled-host-a:host-a:/srv/data-wal',
      'alternate-disabled-host-a:host-b:/srv/data/wal',
    ]);
    expect(unavailableIds).toEqual([
      'partial-inventory-unavailable:host-d:/srv/archive',
      'unresolved-pattern-restored-alternate:host-e:/srv/db/wal',
    ]);
    expect(overall).toEqual({
      truePositives: 2,
      falsePositives: 0,
      falseNegatives: 0,
      precisionDenominator: 2,
      recallDenominator: 2,
      precision: 1,
      recall: 1,
    });
  });

  it('counts a perturbed source label as one extra and one miss', () => {
    const expected: Observation[] = [
      {
        caseId: 'label-perturbation',
        kind: 'newly-excluded',
        hostId: 'fictional-host',
        path: '/srv/db/wal',
      },
    ];
    const perturbedActual: Observation[] = [
      {
        caseId: 'label-perturbation',
        kind: 'newly-excluded',
        hostId: 'fictional-host',
        path: '/srv/db/wal-old',
      },
    ];
    expect(scoreOneToOne(expected, perturbedActual)).toEqual({
      truePositives: 0,
      falsePositives: 1,
      falseNegatives: 1,
      precisionDenominator: 1,
      recallDenominator: 1,
      precision: 0,
      recall: 0,
    });
  });
});
