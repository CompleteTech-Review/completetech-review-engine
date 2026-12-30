import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { assessHpaContainerTargets } from '../src/hpa-container-targets.js';

type Label = {
  file: string;
  code: string;
  container?: string;
  resource?: 'cpu' | 'memory';
};
type Case = {
  id: string;
  headSha: string;
  inventory: unknown;
  changes: { file: string; line?: number; manifest: unknown }[];
  expected: Label[];
  reject?: 'head-mismatch';
};
type Score = {
  truePositives: number;
  falsePositives: number;
  misses: number;
  precision: number;
  recall: number;
};
const requiredCases = [
  'several-containers-renamed-sidecar',
  'same-workload-name-other-namespace',
  'incomplete-roster-unavailable',
  'duplicate-name-ambiguous',
  'wrong-head-inventory-rejected',
] as const;
const corpusPath = new URL(
  '../../../fixtures/evaluation/container-scaling-corpus-v1/corpus.json',
  import.meta.url,
);
const cases = JSON.parse(readFileSync(corpusPath, 'utf8')) as Case[];

const key = (caseId: string, label: Label) =>
  JSON.stringify([caseId, label.file, label.code, label.container ?? null, label.resource ?? null]);

function score(expected: string[], actual: string[]): Score {
  const remaining = [...expected];
  let truePositives = 0;
  let falsePositives = 0;
  for (const observation of actual) {
    const match = remaining.indexOf(observation);
    if (match < 0) falsePositives++;
    else {
      truePositives++;
      remaining.splice(match, 1);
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

function replay(entries: Case[]) {
  if (entries.length === 0) throw new Error('Empty corpus');
  const ids = entries.map(({ id }) => id);
  if (new Set(ids).size !== ids.length || requiredCases.some((id) => !ids.includes(id))) {
    throw new Error('Missing or duplicate corpus case');
  }
  const expected: string[] = [];
  const actual: string[] = [];
  for (const entry of entries) {
    if (entry.reject) {
      expect(() =>
        assessHpaContainerTargets({
          headSha: entry.headSha,
          changes: entry.changes,
          inventory: entry.inventory,
        }),
      ).toThrow(/headSha/i);
      continue;
    }
    const observations = assessHpaContainerTargets({
      headSha: entry.headSha,
      changes: entry.changes,
      inventory: entry.inventory,
    }).observations;
    expected.push(...entry.expected.map((label) => key(entry.id, label)));
    actual.push(
      ...observations.map(({ file, code, container, resource }) =>
        key(entry.id, {
          file,
          code,
          ...(container === undefined ? {} : { container }),
          ...(resource === undefined ? {} : { resource }),
        }),
      ),
    );
    expect(observations.every(({ evidenceLevel }) => evidenceLevel === 'model_inferred')).toBe(
      true,
    );
  }
  return score(expected, actual);
}

describe('HPA container scaling synthetic corpus v1', () => {
  it('matches independently labeled metric and container observations one to one', () => {
    const result = replay(cases);
    console.info('HPA container scaling corpus scores:', JSON.stringify(result));
    expect(result).toEqual({
      truePositives: 6,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
  });

  it('counts a deliberately wrong label as a false positive and a miss', () => {
    const changed = structuredClone(cases);
    changed.find(({ id }) => id === 'several-containers-renamed-sidecar')!.expected[0]!.resource =
      'memory';
    expect(replay(changed)).toMatchObject({ truePositives: 5, falsePositives: 1, misses: 1 });
  });
});
