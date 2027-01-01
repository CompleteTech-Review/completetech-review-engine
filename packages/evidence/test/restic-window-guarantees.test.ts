import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  compareResticRetentionDuration,
  RESTIC_RETENTION_DURATION_VERSION,
  type ResticRetentionDurationFinding,
  type ResticRetentionDurationInput,
} from '../src/restic-retention-duration.js';

type Label = Pick<
  ResticRetentionDurationFinding,
  | 'kind'
  | 'repository'
  | 'hostId'
  | 'groupId'
  | 'referencePoint'
  | 'beforeSeconds'
  | 'afterSeconds'
  | 'minimumSeconds'
  | 'sources'
>;
type CorpusCase = {
  id: string;
  requirements: ResticRetentionDurationInput['requirements'];
  before: ResticRetentionDurationInput['before'];
  after: ResticRetentionDurationInput['after'];
  expected: Label[];
};
const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/restic-window-guarantees-v1/corpus.json', import.meta.url),
);
const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as {
  schemaVersion: number;
  corpusId: string;
  checkerVersion: string;
  cases: CorpusCase[];
};

function key(item: Label): string {
  return JSON.stringify([
    item.repository,
    item.hostId,
    item.groupId,
    item.referencePoint,
    item.kind,
    item.beforeSeconds,
    item.afterSeconds,
    item.minimumSeconds,
    item.sources,
  ]);
}

function score(expected: readonly Label[], actual: readonly Label[]) {
  const remaining = expected.map(key);
  let truePositives = 0;
  for (const item of actual) {
    const index = remaining.indexOf(key(item));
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
    precision: precisionDenominator ? truePositives / precisionDenominator : null,
    recall: recallDenominator ? truePositives / recallDenominator : null,
  };
}

function replay(item: CorpusCase) {
  return compareResticRetentionDuration({
    requirements: item.requirements,
    before: item.before,
    after: item.after,
  });
}

function scoredFindings(findings: readonly ResticRetentionDurationFinding[]): Label[] {
  return findings
    .filter((finding) => finding.kind !== 'unknown')
    .map(
      ({
        kind,
        repository,
        hostId,
        groupId,
        referencePoint,
        beforeSeconds,
        afterSeconds,
        minimumSeconds,
        sources,
      }) => ({
        kind,
        repository,
        hostId,
        groupId,
        referencePoint,
        ...(beforeSeconds === undefined ? {} : { beforeSeconds }),
        ...(afterSeconds === undefined ? {} : { afterSeconds }),
        ...(minimumSeconds === undefined ? {} : { minimumSeconds }),
        sources,
      }),
    );
}

describe('RecoveryGuard restic keep-within corpus v1', () => {
  it('replays synthetic labeled cases and scores determinate findings one to one', () => {
    expect(corpus.schemaVersion).toBe(1);
    expect(corpus.corpusId).toBe('restic-window-guarantees-v1');
    expect(corpus.checkerVersion).toBe(RESTIC_RETENTION_DURATION_VERSION);
    expect(corpus.cases.map(({ id }) => id)).toEqual([
      'same-group-host-and-reference-isolation',
      'complete-inventory-removal',
      'equivalent-fixed-units-and-minimum-equality',
      'calendar-unresolved-and-count-only-uncertainty',
    ]);

    const expected: Label[] = [];
    const actual: Label[] = [];
    let indeterminateCount = 0;
    for (const item of corpus.cases) {
      const result = replay(item);
      const observed = scoredFindings(result.findings);
      expect(score(item.expected, observed), item.id).toMatchObject({
        truePositives: item.expected.length,
        falsePositives: 0,
        falseNegatives: 0,
        precision: item.expected.length ? 1 : null,
        recall: item.expected.length ? 1 : null,
      });
      expected.push(...item.expected);
      actual.push(...observed);
      indeterminateCount += result.findings.filter((finding) => finding.kind === 'unknown').length;
    }
    expect(score(expected, actual)).toEqual({
      truePositives: 2,
      falsePositives: 0,
      falseNegatives: 0,
      precisionDenominator: 2,
      recallDenominator: 2,
      precision: 1,
      recall: 1,
    });
    expect(indeterminateCount).toBe(3);
  });

  it('scores moving a loss label to a sibling reference point as one false positive and one miss', () => {
    const item = corpus.cases[0]!;
    const observed = scoredFindings(replay(item).findings);
    const misplaced = item.expected.map((label) => ({
      ...label,
      referencePoint: 'weekly-snapshot',
    }));
    expect(score(misplaced, observed)).toMatchObject({
      truePositives: 0,
      falsePositives: 1,
      falseNegatives: 1,
      precision: 0,
      recall: 0,
    });
  });
});
