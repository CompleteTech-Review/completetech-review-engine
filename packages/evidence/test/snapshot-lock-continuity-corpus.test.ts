import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  LOCK_PROTECTED_SNAPSHOT_CONSISTENCY_VERSION,
  compareLockProtectedSnapshotConsistency,
  type LockProtectedSnapshotConsistencyInput,
  type LockProtectedSnapshotConsistencyReport,
} from '../src/lock-protected-snapshot-consistency.js';

type FindingLabel = {
  caseId: string;
  groupId: string;
  actorId: string;
  pathId: string;
  reason: string;
  individuallyProtected: boolean;
  beforeSharedAcquisitions: { lockId: string; acquisitionId: string }[];
  afterSharedLockIds: string[];
  evidenceLevel: string;
};
type InconclusiveLabel = {
  caseId: string;
  groupId: string;
  actorId: string;
  pathId: string;
  reason: string;
};
type Label = FindingLabel | InconclusiveLabel;
type CorpusCase = {
  id: string;
  description: string;
  input: LockProtectedSnapshotConsistencyInput;
  expected: { findings: FindingLabel[]; inconclusive: InconclusiveLabel[] };
};
type Corpus = {
  schemaVersion: number;
  corpusId: string;
  checkerVersion: string;
  cases: CorpusCase[];
};

const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/snapshot-lock-continuity-v1/corpus.json', import.meta.url),
);
const requiredCaseIds = [
  'individually-locked-composite-loss',
  'same-lock-reacquired',
  'outer-acquisition-survives',
  'actor-and-branch-isolation',
  'changed-read-site-inventory',
] as const;

function findingLabel(
  caseId: string,
  finding: LockProtectedSnapshotConsistencyReport['findings'][number],
): FindingLabel {
  return {
    caseId,
    groupId: finding.groupId,
    actorId: finding.actorId,
    pathId: finding.pathId,
    reason: finding.reason,
    individuallyProtected: finding.individuallyProtected,
    beforeSharedAcquisitions: finding.beforeSharedAcquisitions.map((lock) => ({ ...lock })),
    afterSharedLockIds: [...finding.afterSharedLockIds],
    evidenceLevel: finding.evidenceLevel,
  };
}

function inconclusiveLabel(
  caseId: string,
  entry: LockProtectedSnapshotConsistencyReport['inconclusive'][number],
): InconclusiveLabel {
  return {
    caseId,
    ...(entry.groupId === undefined ? {} : { groupId: entry.groupId }),
    ...(entry.actorId === undefined ? {} : { actorId: entry.actorId }),
    ...(entry.pathId === undefined ? {} : { pathId: entry.pathId }),
    reason: entry.reason,
  } as InconclusiveLabel;
}

function canonical(label: Label): string {
  return JSON.stringify(label);
}

function score(expected: readonly Label[], actual: readonly Label[]) {
  const remaining = expected.map(canonical);
  let truePositives = 0;
  for (const item of actual) {
    const index = remaining.indexOf(canonical(item));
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
    precision: actual.length ? truePositives / actual.length : null,
    recall: expected.length ? truePositives / expected.length : null,
  };
}

function expectedFor(entry: CorpusCase): Label[] {
  return [...entry.expected.findings, ...entry.expected.inconclusive];
}

describe('snapshot lock continuity corpus v1', () => {
  it('replays labeled PR snapshots and scores exact per-PR attribution', () => {
    const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
    expect(corpus.schemaVersion).toBe(1);
    expect(corpus.corpusId).toBe('snapshot-lock-continuity-v1');
    expect(corpus.checkerVersion).toBe(LOCK_PROTECTED_SNAPSHOT_CONSISTENCY_VERSION);
    const ids = corpus.cases.map((entry) => entry.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect([...ids].sort()).toEqual([...requiredCaseIds].sort());

    const expected: Label[] = [];
    const actual: Label[] = [];
    for (const entry of corpus.cases) {
      for (const label of expectedFor(entry)) expect(label.caseId, entry.id).toBe(entry.id);
      const report = compareLockProtectedSnapshotConsistency(entry.input);
      const actualFindings = report.findings.map((finding) => findingLabel(entry.id, finding));
      const actualInconclusive = report.inconclusive.map((item) =>
        inconclusiveLabel(entry.id, item),
      );
      expect(actualFindings, entry.id).toEqual(entry.expected.findings);
      expect(actualInconclusive, entry.id).toEqual(entry.expected.inconclusive);
      expected.push(...expectedFor(entry));
      actual.push(...actualFindings, ...actualInconclusive);
    }

    expect(score(expected, actual)).toEqual({
      truePositives: 4,
      falsePositives: 0,
      falseNegatives: 0,
      precision: 1,
      recall: 1,
    });

    const moved = [...actual];
    const findingIndex = moved.findIndex((label) => 'beforeSharedAcquisitions' in label);
    expect(findingIndex).toBeGreaterThanOrEqual(0);
    const correct = moved[findingIndex] as FindingLabel;
    moved[findingIndex] = { ...correct, caseId: 'outer-acquisition-survives' };
    expect(score(expected, moved)).toEqual({
      truePositives: 3,
      falsePositives: 1,
      falseNegatives: 1,
      precision: 0.75,
      recall: 0.75,
    });
  });
});
