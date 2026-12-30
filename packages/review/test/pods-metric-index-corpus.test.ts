import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { assessHpaPodsMetricTargets } from '../src/hpa-pods-metric-targets.js';

type Label = {
  file: string;
  line?: number;
  metricIndex: number;
  code: string;
  reason: string;
};
type Case = {
  id: string;
  headSha: string;
  changes: { file: string; line?: number; manifest: unknown }[];
  expected: Label[];
};
type Score = {
  truePositives: number;
  falsePositives: number;
  misses: number;
  precision: number;
  recall: number;
};

const path = new URL(
  '../../../fixtures/evaluation/pods-metric-index-corpus-v1/corpus.json',
  import.meta.url,
);
const cases = JSON.parse(readFileSync(path, 'utf8')) as Case[];
const requiredCases = ['interleaved-baseline', 'same-failure-moved', 'corrected-revision'];

function key(caseId: string, label: Omit<Label, 'reason'>): string {
  return JSON.stringify([caseId, label.file, label.line ?? null, label.metricIndex, label.code]);
}

function score(expected: string[], actual: string[]): Score {
  const remaining = [...expected];
  let truePositives = 0;
  let falsePositives = 0;
  for (const observation of actual) {
    const index = remaining.indexOf(observation);
    if (index === -1) falsePositives++;
    else {
      truePositives++;
      remaining.splice(index, 1);
    }
  }
  const misses = remaining.length;
  return {
    truePositives,
    falsePositives,
    misses,
    precision:
      truePositives + falsePositives === 0 ? 1 : truePositives / (truePositives + falsePositives),
    recall: truePositives + misses === 0 ? 1 : truePositives / (truePositives + misses),
  };
}

function evaluate(input: Case[]) {
  if (input.length === 0) throw new Error('Empty corpus');
  const ids = input.map(({ id }) => id);
  if (new Set(ids).size !== ids.length || requiredCases.some((id) => !ids.includes(id))) {
    throw new Error('Missing or duplicate corpus case');
  }
  const expected: string[] = [];
  const actual: string[] = [];
  for (const entry of input) {
    expected.push(...entry.expected.map((label) => key(entry.id, label)));
    const observations = assessHpaPodsMetricTargets({
      headSha: entry.headSha,
      changes: entry.changes,
    }).observations;
    actual.push(
      ...observations
        .filter(({ code }) => code !== 'valid-average-value')
        .map(({ file, line, metricIndex, code }) =>
          key(entry.id, { file, ...(line === undefined ? {} : { line }), metricIndex, code }),
        ),
    );
  }
  return score(expected, actual);
}

describe('ScaleArchitect Pods metric index synthetic corpus v1', () => {
  it('matches independently authored defect labels one to one by case and source position', () => {
    const result = evaluate(cases);
    console.info('Pods metric index corpus score:', JSON.stringify(result));
    expect(result).toEqual({
      truePositives: 12,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
  });

  it('makes a wrong label and duplicate observation count against the score', () => {
    const changed = structuredClone(cases);
    changed[0]!.expected[0]!.metricIndex = 2;
    expect(evaluate(changed)).toMatchObject({
      truePositives: 11,
      falsePositives: 1,
      misses: 1,
    });
    expect(
      score(
        ['case|deploy/hpa.yaml|21|2|nonpositive-average-value'],
        [
          'case|deploy/hpa.yaml|21|2|nonpositive-average-value',
          'case|deploy/hpa.yaml|21|2|nonpositive-average-value',
        ],
      ),
    ).toMatchObject({ truePositives: 1, falsePositives: 1, misses: 0, precision: 0.5 });
  });
});
