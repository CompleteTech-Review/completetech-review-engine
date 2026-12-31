import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { compareHpaTargetInventory } from '../src/hpa-target-inventory.js';

type Label = {
  file: string;
  line: number;
  code: string;
  scalingSupport: string;
};
type Case = {
  id: string;
  headSha: string;
  clusterScope: string;
  changes: { file: string; line: number; manifest: unknown }[];
  inventory: {
    headSha: string;
    clusterScope: string;
    complete: boolean;
    targets: {
      namespace: string;
      apiVersion: string;
      kind: string;
      name: string;
      scaleSubresource?: 'supported' | 'unsupported' | 'unknown';
    }[];
  };
  expected: Label[];
};
type Score = {
  truePositives: number;
  falsePositives: number;
  misses: number;
  precision: number;
  recall: number;
};

const requiredCases = [
  'complete-present-support-known',
  'incomplete-coverage-and-identity-mismatch',
  'complete-confirmed-absence',
  'restored-worker-target',
  'conflict-and-unrelated-absent',
] as const;
const corpusPath = new URL(
  '../../../fixtures/evaluation/autoscaler-target-inventory-corpus-v1/corpus.json',
  import.meta.url,
);

function score(expected: Label[], actual: Label[]): Score {
  const remaining = [...expected];
  let truePositives = 0;
  let falsePositives = 0;
  for (const observation of actual) {
    const index = remaining.findIndex(
      (label) =>
        label.file === observation.file &&
        label.line === observation.line &&
        label.code === observation.code &&
        label.scalingSupport === observation.scalingSupport,
    );
    if (index < 0) falsePositives++;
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

function evaluate(cases: Case[]) {
  if (cases.length === 0) throw new Error('Empty corpus');
  const ids = cases.map(({ id }) => id);
  if (new Set(ids).size !== ids.length || requiredCases.some((id) => !ids.includes(id))) {
    throw new Error('Missing or duplicate corpus case');
  }

  const expected: Label[] = [];
  const actual: Label[] = [];
  for (const entry of cases) {
    const observations = compareHpaTargetInventory({
      headSha: entry.headSha,
      clusterScope: entry.clusterScope,
      changes: entry.changes,
      inventory: entry.inventory,
    }).observations;
    expected.push(
      ...entry.expected.map((label) => ({ ...label, file: `${entry.id}:${label.file}` })),
    );
    actual.push(
      ...observations.map((observation) => {
        expect(observation.headSha).toBe(entry.headSha);
        expect(observation.clusterScope).toBe(entry.clusterScope);
        expect(observation.evidenceLevel).toBe('model_inferred');
        if (observation.line === undefined)
          throw new Error('Corpus observation omitted source line');
        return {
          file: `${entry.id}:${observation.file}`,
          line: observation.line,
          code: observation.code,
          scalingSupport: observation.scalingSupport,
        };
      }),
    );
  }
  return score(expected, actual);
}

const cases = JSON.parse(readFileSync(corpusPath, 'utf8')) as Case[];

describe('autoscaler target inventory synthetic corpus v1', () => {
  it('replays decoded HPA manifests and matches independent labels one to one', () => {
    const result = evaluate(cases);
    console.info('Autoscaler target inventory corpus score:', JSON.stringify(result));
    expect(result).toEqual({
      truePositives: 15,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
  });

  it('scores wrong labels and duplicate observations as errors', () => {
    const changed = structuredClone(cases);
    changed[0]!.expected[0]!.code = 'target-absent';
    expect(evaluate(changed)).toMatchObject({ falsePositives: 1, misses: 1 });

    const label = {
      file: 'deploy/a.yaml',
      line: 1,
      code: 'target-absent',
      scalingSupport: 'unknown',
    };
    expect(score([label], [label, label])).toMatchObject({
      truePositives: 1,
      falsePositives: 1,
      misses: 0,
      precision: 0.5,
      recall: 1,
    });
    expect(() => evaluate([])).toThrow('Empty corpus');
    expect(() => evaluate(cases.filter(({ id }) => id !== 'complete-confirmed-absence'))).toThrow(
      'Missing or duplicate corpus case',
    );
  });

  it('refuses inventory head and cluster mismatches before scoring', () => {
    const entry = cases[0]!;
    expect(() =>
      compareHpaTargetInventory({
        headSha: entry.headSha,
        clusterScope: entry.clusterScope,
        changes: entry.changes,
        inventory: { ...entry.inventory, headSha: '9999999999999999999999999999999999999999' },
      }),
    ).toThrow(/headSha/i);
    expect(() =>
      compareHpaTargetInventory({
        headSha: entry.headSha,
        clusterScope: entry.clusterScope,
        changes: entry.changes,
        inventory: { ...entry.inventory, clusterScope: 'cluster-west' },
      }),
    ).toThrow(/clusterScope/i);
  });
});
