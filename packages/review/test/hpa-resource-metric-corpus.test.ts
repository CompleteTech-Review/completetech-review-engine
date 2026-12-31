import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { assessHpaResourceMetrics } from '../src/hpa-resource-metrics.js';

type Label = {
  file: string;
  metricIndex: number;
  resourceName?: string;
  reason: string;
};
type CorpusCase = {
  id: string;
  headSha: string;
  changes: { file: string; line?: number; manifest: unknown }[];
  labels: Label[];
};
type ScoredLabel = Label & { caseId: string };
const requiredCases = ['seeded-defects', 'corrected-revision', 'independent-clean-revision'];
const corpusPath = new URL(
  '../../../fixtures/evaluation/hpa-resource-metric-corpus-v1/corpus.json',
  import.meta.url,
);
const cases = JSON.parse(readFileSync(corpusPath, 'utf8')) as CorpusCase[];

function sameLabel(left: ScoredLabel, right: ScoredLabel): boolean {
  return (
    left.caseId === right.caseId &&
    left.file === right.file &&
    left.metricIndex === right.metricIndex &&
    left.resourceName === right.resourceName &&
    left.reason === right.reason
  );
}

function score(expected: ScoredLabel[], actual: ScoredLabel[]) {
  const remaining = [...expected];
  let truePositives = 0;
  let falsePositives = 0;
  for (const observation of actual) {
    const index = remaining.findIndex((label) => sameLabel(label, observation));
    if (index < 0) falsePositives += 1;
    else {
      truePositives += 1;
      remaining.splice(index, 1);
    }
  }
  const misses = remaining.length;
  return {
    truePositives,
    falsePositives,
    misses,
    precision:
      truePositives + falsePositives ? truePositives / (truePositives + falsePositives) : 1,
    recall: truePositives + misses ? truePositives / (truePositives + misses) : 1,
  };
}

function evaluate(entries: CorpusCase[]) {
  if (entries.length === 0) throw new Error('Empty corpus');
  const ids = entries.map(({ id }) => id);
  if (new Set(ids).size !== ids.length || requiredCases.some((id) => !ids.includes(id))) {
    throw new Error('Missing or duplicate corpus case');
  }

  const expected: ScoredLabel[] = [];
  const actual: ScoredLabel[] = [];
  const unscored: ScoredLabel[] = [];
  for (const entry of entries) {
    expected.push(...entry.labels.map((label) => ({ ...label, caseId: entry.id })));
    const observations = assessHpaResourceMetrics({
      headSha: entry.headSha,
      changes: entry.changes,
    }).observations;
    for (const observation of observations) {
      const label: ScoredLabel = {
        caseId: entry.id,
        file: observation.file,
        metricIndex: observation.metricIndex ?? -1,
        ...(observation.resourceName === undefined
          ? {}
          : { resourceName: observation.resourceName }),
        reason: observation.code,
      };
      if (observation.status === 'invalid') actual.push(label);
      if (observation.status === 'unknown') unscored.push(label);
    }
  }
  return { score: score(expected, actual), unscored };
}

describe('HPA Resource metric synthetic corpus v1', () => {
  it('matches independently authored defect labels one to one and leaves unknowns unscored', () => {
    const result = evaluate(cases);
    const report = {
      ...result.score,
      unscored: result.unscored.length,
      unscoredCases: result.unscored.map(({ caseId, file, metricIndex, resourceName, reason }) => ({
        caseId,
        file,
        metricIndex,
        resourceName,
        reason,
      })),
    };
    console.info('HPA Resource metric corpus local scores:', JSON.stringify(report));
    expect(result.score).toMatchObject({
      truePositives: 5,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(result.unscored).toHaveLength(2);
    expect(result.unscored[0]).toMatchObject({
      caseId: 'seeded-defects',
      file: 'deploy/team-a/api-hpa.yaml',
      metricIndex: 2,
      resourceName: 'memory',
      reason: 'quantity-syntax-unknown',
    });
    expect(result.unscored[1]).toMatchObject({
      caseId: 'seeded-defects',
      file: 'deploy/team-b/api-hpa.yaml',
      metricIndex: 2,
      resourceName: 'memory',
      reason: 'unsupported-target-type',
    });
    expect(cases.map(({ id }) => id)).toEqual(requiredCases);
  });

  it('detects a perturbed independent label and counts duplicate observations separately', () => {
    const changed = structuredClone(cases);
    changed[0]!.labels[0]!.reason = 'missing-average-utilization';
    expect(evaluate(changed).score).toMatchObject({ falsePositives: 1, misses: 1 });

    const label: ScoredLabel = {
      caseId: 'seeded-defects',
      file: 'deploy/team-a/api-hpa.yaml',
      metricIndex: 0,
      resourceName: 'cpu',
      reason: 'invalid-average-utilization',
    };
    expect(score([label], [label, label])).toMatchObject({ truePositives: 1, falsePositives: 1 });
    expect(() => evaluate([])).toThrow('Empty corpus');
    expect(() => evaluate(cases.filter(({ id }) => id !== 'corrected-revision'))).toThrow(
      'Missing or duplicate corpus case',
    );
  });
});
