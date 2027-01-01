import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  DBT_SNAPSHOT_SOURCE_RETARGET_VERSION,
  reviewDbtSnapshotSourceRetargets,
  type DbtSnapshotSourceRetargetInput,
  type DbtSnapshotSourceRetargetStatus,
} from '../src/dbt-snapshot-source-retarget.js';

type ExpectedAssessment = {
  unique_id: string;
  status: DbtSnapshotSourceRetargetStatus;
  beforeDependencyId: string | null;
  afterDependencyId: string | null;
};

type RetargetLabel = {
  prId: string;
  unique_id: string;
  beforeDependencyId: string;
  afterDependencyId: string;
};

type CorpusCase = {
  id: string;
  input: DbtSnapshotSourceRetargetInput;
  expectedAssessments: ExpectedAssessment[];
  expectedRetargets: RetargetLabel[];
};

const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/snapshot-input-changes-v1/corpus.json', import.meta.url),
);

const expectedCaseIds = [
  'display-rename',
  'metadata-only-edit',
  'removed-snapshot',
  'same-name-source-retarget',
  'source-to-model-retarget',
];

const retargetKey = (label: RetargetLabel) =>
  JSON.stringify([label.prId, label.unique_id, label.beforeDependencyId, label.afterDependencyId]);

function score(expected: readonly string[], actual: readonly string[]) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const item of actual) {
    const index = remaining.indexOf(item);
    if (index < 0) continue;
    truePositives++;
    remaining.splice(index, 1);
  }
  const falsePositives = actual.length - truePositives;
  const misses = remaining.length;
  return {
    truePositives,
    falsePositives,
    misses,
    precision: actual.length ? truePositives / actual.length : null,
    recall: expected.length ? truePositives / expected.length : null,
  };
}

describe('snapshot input changes corpus v1', () => {
  it('replays every synthetic PR, checks full attribution, and rejects cross-PR credit', () => {
    const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as {
      version: number;
      cases: CorpusCase[];
    };
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map((item) => item.id).sort()).toEqual(expectedCaseIds);

    const expected: string[] = [];
    const actual: string[] = [];

    for (const item of corpus.cases) {
      const result = reviewDbtSnapshotSourceRetargets(item.input);
      expect(result.validatorVersion, item.id).toBe(DBT_SNAPSHOT_SOURCE_RETARGET_VERSION);
      expect(result.evidenceLevel, item.id).toBe('model_inferred');
      expect(
        result.assessments.map((assessment) => ({
          unique_id: assessment.unique_id,
          status: assessment.status,
          beforeDependencyId: assessment.beforeDependencyId,
          afterDependencyId: assessment.afterDependencyId,
        })),
        item.id,
      ).toEqual(item.expectedAssessments);
      expect(
        result.assessments.every((assessment) => assessment.evidenceLevel === 'model_inferred'),
        item.id,
      ).toBe(true);

      const retargets: RetargetLabel[] = result.assessments
        .filter((assessment) => assessment.status === 'retargeted')
        .map((assessment) => {
          expect(assessment.beforeDependencyId, item.id).not.toBeNull();
          expect(assessment.afterDependencyId, item.id).not.toBeNull();
          return {
            prId: item.id,
            unique_id: assessment.unique_id,
            beforeDependencyId: assessment.beforeDependencyId!,
            afterDependencyId: assessment.afterDependencyId!,
          };
        });

      expect(retargets, item.id).toEqual(item.expectedRetargets);
      expected.push(...item.expectedRetargets.map(retargetKey));
      actual.push(...retargets.map(retargetKey));
    }

    const result = score(expected, actual);
    console.info('Snapshot input changes corpus scores', result);
    expect(result).toEqual({
      truePositives: 2,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });

    const movedActual = [...actual];
    const movedLabel = corpus.cases.find((item) => item.id === 'source-to-model-retarget')
      ?.expectedRetargets[0];
    expect(movedLabel).toBeDefined();
    movedActual[movedActual.indexOf(retargetKey(movedLabel!))] = retargetKey({
      ...movedLabel!,
      prId: 'display-rename',
    });
    expect(score(expected, movedActual)).toEqual({
      truePositives: 1,
      falsePositives: 1,
      misses: 1,
      precision: 0.5,
      recall: 0.5,
    });
  });
});
