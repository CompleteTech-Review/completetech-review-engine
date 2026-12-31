import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  reviewDbtSnapshotDeletionCoverage,
  type DbtSnapshotDeletionAssessment,
  type DbtSnapshotDeletionCoverageInput,
  type DbtSnapshotDeletionStatus,
} from '../src/dbt-snapshot-deletion-coverage.js';

type Variant = {
  id: string;
  observations: DbtSnapshotDeletionCoverageInput['observations'];
  expected: Pick<DbtSnapshotDeletionAssessment, 'unique_id' | 'paths' | 'sources'> & {
    complete: DbtSnapshotDeletionStatus;
    incomplete: DbtSnapshotDeletionStatus;
  };
};
type Label = DbtSnapshotDeletionAssessment & { caseId: string };

const fixture = new URL(
  '../../../fixtures/evaluation/snapshot-deletion-evidence-corpus-v1/corpus.json',
  import.meta.url,
);
const corpus = JSON.parse(readFileSync(fixture, 'utf8')) as {
  version: number;
  requirements: DbtSnapshotDeletionCoverageInput['requirements'];
  alpha: Variant[];
  beta: Variant[];
};

function score(expected: Label[], actual: Label[]) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const observation of actual) {
    const index = remaining.findIndex((label) => isDeepStrictEqual(label, observation));
    if (index < 0) continue;
    remaining.splice(index, 1);
    truePositives++;
  }
  return {
    truePositives,
    falsePositives: actual.length - truePositives,
    misses: remaining.length,
    precision: actual.length ? truePositives / actual.length : null,
    recall: expected.length ? truePositives / expected.length : null,
  };
}

function isGap({ status }: Label) {
  return status === 'missing-path' || status === 'current-only' || status === 'no-current-coverage';
}

function replay() {
  const expected: Label[] = [];
  const actual: Label[] = [];
  const { requirements } = corpus;
  for (const alpha of corpus.alpha) {
    for (const beta of corpus.beta) {
      const observations = [...alpha.observations, ...beta.observations];
      for (const inventory of ['complete', 'incomplete'] as const) {
        const caseId = [inventory, alpha.id, beta.id].join('/');
        const assessments = [alpha, beta].map(({ expected: label }) => ({
          unique_id: label.unique_id,
          status: label[inventory],
          paths: label.paths,
          sources: label.sources,
          evidenceLevel: 'model_inferred' as const,
        }));
        const input = { requirements, observations, evidenceComplete: inventory === 'complete' };
        const report = reviewDbtSnapshotDeletionCoverage(input);
        expect(report, caseId).toStrictEqual({
          validatorVersion: '1.0.0',
          evidenceLevel: 'model_inferred',
          assessments,
        });
        // Reverse each list independently so two order-sensitive mistakes cannot cancel.
        for (const reversed of [
          { requirements: requirements.toReversed() },
          { observations: observations.toReversed() },
          { requirements: requirements.toReversed(), observations: observations.toReversed() },
        ]) {
          expect(
            reviewDbtSnapshotDeletionCoverage({ ...input, ...reversed }),
            caseId,
          ).toStrictEqual(report);
        }
        expected.push(...assessments.map((item) => ({ caseId, ...item })));
        actual.push(...report.assessments.map((item) => ({ caseId, ...item })));
      }
    }
  }
  return { expected, actual };
}

describe('snapshot deletion evidence corpus v1', () => {
  it('pins both packages and the independent variants of their customers snapshots', () => {
    expect(corpus.version).toBe(1);
    expect(corpus.requirements).toEqual([
      { unique_id: 'snapshot.alpha.customers' },
      { unique_id: 'snapshot.beta.customers' },
    ]);
    for (const variants of [corpus.alpha, corpus.beta]) {
      expect(variants.map(({ id }) => id).sort()).toEqual([
        'clean',
        'clean-duplicate',
        'conflict',
        'seeded-absent',
        'seeded-current-only',
        'seeded-no-current',
        'unknown-history',
      ]);
    }
  });

  let results: ReturnType<typeof replay>;
  beforeAll(() => {
    results = replay();
  });

  it('matches all input orders and scores each assessment and confirmed gap once', () => {
    const { expected, actual } = results;
    const assessments = score(expected, actual);
    const gaps = score(expected.filter(isGap), actual.filter(isGap));
    console.info('Snapshot deletion evidence v1', { assessments, gaps });
    expect(assessments).toEqual({
      truePositives: 196,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(gaps).toEqual({
      truePositives: 42,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
  });

  it('penalizes swapped sources and package IDs even when both statuses are unchanged', () => {
    const expected = results.expected.filter(isGap);
    const actual = results.actual.filter(isGap);
    const seeded = 'complete/seeded-current-only/seeded-current-only';
    const labels = expected.filter((item) => item.caseId === seeded);
    const pair = actual.filter((item) => item.caseId === seeded);
    expect(pair.map(({ status }) => status)).toEqual(['current-only', 'current-only']);
    const otherGaps = actual.filter((item) => item.caseId !== seeded);
    for (const field of ['sources', 'paths', 'unique_id'] as const) {
      const scrambled = pair.map((item, index) => ({ ...item, [field]: pair[1 - index]![field] }));
      expect(score(expected, [...otherGaps, ...scrambled]), field).toEqual({
        truePositives: 40,
        falsePositives: 2,
        misses: 2,
        precision: 40 / 42,
        recall: 40 / 42,
      });
    }
    expect(score(labels, [pair[0]!, pair[0]!])).toEqual({
      truePositives: 1,
      falsePositives: 1,
      misses: 1,
      precision: 0.5,
      recall: 0.5,
    });
  });
});
