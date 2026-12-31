import { describe, expect, it } from 'vitest';
import { assessModelGuardEvaluationDatasetBinding } from '../src/modelguard-evaluation-dataset-binding.js';

const scope = { installationId: 11, repositoryId: 22, headSha: 'a'.repeat(40) };
const finding = {
  id: 'finding-1',
  headSha: scope.headSha,
  evidenceLevel: 'model_inferred' as const,
};
const result = {
  datasetVersionId: 'dataset-v1',
  caseRevisionId: 'case-rev-1',
  caseId: 'case-1',
  evaluatorRevision: 'eval-rev-1',
  metricId: 'answer-relevance',
  direction: 'higher_is_better' as const,
  threshold: 0.8,
  score: 0.7,
  status: 'completed' as const,
};
const association = {
  ...scope,
  datasetVersionId: result.datasetVersionId,
  caseRevisionId: result.caseRevisionId,
  caseId: result.caseId,
  evaluatorRevision: result.evaluatorRevision,
  metricId: result.metricId,
  direction: result.direction,
  threshold: result.threshold,
  findingId: finding.id,
  source: 'test' as const,
  evidenceRef: 'opaque-run-ref-1',
};
const input = () => ({
  scope,
  finding,
  complete: true,
  results: [result],
  associations: [association],
});

describe('ModelGuard evaluation dataset binding', () => {
  it('promotes a failing result with matching dataset and case revision identities', () => {
    expect(assessModelGuardEvaluationDatasetBinding(input())).toMatchObject({
      evidenceLevel: 'test_reproduced',
      evidenceRefs: ['opaque-run-ref-1'],
    });
  });

  it('rejects retained case and evaluator IDs when the case revision changed', () => {
    const changedCase = { ...result, caseRevisionId: 'case-rev-2' };
    const assessed = assessModelGuardEvaluationDatasetBinding({
      ...input(),
      results: [changedCase],
    });
    expect(assessed.evidenceLevel).toBe('model_inferred');
    expect(assessed.evidenceRefs).toEqual([]);
  });

  it('does not let an identical case in another dataset contaminate the bound result', () => {
    const unrelatedDataset = { ...result, datasetVersionId: 'dataset-other', score: 0.99 };
    const assessed = assessModelGuardEvaluationDatasetBinding({
      ...input(),
      results: [unrelatedDataset, result],
    });
    expect(assessed.evidenceLevel).toBe('test_reproduced');
    expect(assessed.evidenceRefs).toEqual(['opaque-run-ref-1']);
  });

  it('quarantines duplicate conflicting rows that share the exact version binding', () => {
    const assessed = assessModelGuardEvaluationDatasetBinding({
      ...input(),
      results: [result, { ...result, score: 0.95 }],
    });
    expect(assessed.evidenceLevel).toBe('model_inferred');
    expect(assessed.evidenceRefs).toEqual([]);
  });

  it('keeps a valid below-threshold case when an unrelated dataset has a failing row', () => {
    const unrelatedFailure = { ...result, datasetVersionId: 'dataset-other', score: 0.1 };
    const assessed = assessModelGuardEvaluationDatasetBinding({
      ...input(),
      results: [result, unrelatedFailure],
    });
    expect(assessed.evidenceLevel).toBe('test_reproduced');
    expect(assessed.evidenceRefs).toEqual(['opaque-run-ref-1']);
  });

  it('requires version metadata and rejects stale repository or head scope', () => {
    const { datasetVersionId: _datasetVersionId, ...missingVersion } = result;
    expect(() =>
      assessModelGuardEvaluationDatasetBinding({ ...input(), results: [missingVersion] }),
    ).toThrow();
    for (const change of [{ repositoryId: 23 }, { headSha: 'b'.repeat(40) }]) {
      expect(() =>
        assessModelGuardEvaluationDatasetBinding({
          ...input(),
          associations: [{ ...association, ...change }],
        }),
      ).toThrow();
    }
  });

  it('reports absent evidence and preserves stronger existing findings', () => {
    const empty = assessModelGuardEvaluationDatasetBinding({
      ...input(),
      results: [],
      associations: [],
    });
    expect(empty.card).toMatch(/No CI evidence/);
    expect(empty.summary).toBe(empty.card);
    const runtimeFinding = { ...finding, evidenceLevel: 'runtime_verified' as const };
    expect(
      assessModelGuardEvaluationDatasetBinding({ ...input(), finding: runtimeFinding })
        .evidenceLevel,
    ).toBe('runtime_verified');
  });
});
