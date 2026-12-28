import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { assessHpaBaseline } from '../src/hpa-baseline.js';

type Label = { file: string; code: string };
type Case = {
  id: string;
  headSha: string;
  changes: { file: string; line?: number; manifest: unknown }[];
  expected: { actionable: Label[]; uncertainty: Label[] };
};
type Score = {
  truePositives: number;
  falsePositives: number;
  misses: number;
  precision: number;
  recall: number;
};
const requiredCases = ['inverted-head', 'corrected-head', 'two-inversions'] as const;
const path = new URL(
  '../../../fixtures/evaluation/scale-architect-baseline-v1/corpus.json',
  import.meta.url,
);

function score(expected: Label[], actual: Label[]): Score {
  const remaining = [...expected];
  let truePositives = 0;
  let falsePositives = 0;
  for (const diagnostic of actual) {
    const index = remaining.findIndex(
      (label) => label.file === diagnostic.file && label.code === diagnostic.code,
    );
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

function evaluate(cases: Case[]) {
  if (cases.length === 0) throw new Error('Empty corpus');
  const ids = cases.map((entry) => entry.id);
  if (new Set(ids).size !== ids.length || requiredCases.some((id) => !ids.includes(id))) {
    throw new Error('Missing or duplicate corpus case');
  }
  const totals = {
    actionable: { expected: [] as Label[], actual: [] as Label[] },
    uncertainty: { expected: [] as Label[], actual: [] as Label[] },
  };
  for (const entry of cases) {
    const actual = assessHpaBaseline({
      headSha: entry.headSha,
      changes: entry.changes,
    }).observations;
    for (const group of ['actionable', 'uncertainty'] as const) {
      // Include the case ID to prevent a diagnostic from matching a different head.
      totals[group].expected.push(
        ...entry.expected[group].map((label) => ({ ...label, file: `${entry.id}:${label.file}` })),
      );
      totals[group].actual.push(
        ...actual
          .filter(
            (observation) =>
              (observation.code === 'target-unverified') === (group === 'uncertainty'),
          )
          .map(({ file, code }) => ({ file: `${entry.id}:${file}`, code })),
      );
    }
  }
  return {
    actionable: score(totals.actionable.expected, totals.actionable.actual),
    uncertainty: score(totals.uncertainty.expected, totals.uncertainty.actual),
  };
}

const cases = JSON.parse(readFileSync(path, 'utf8')) as Case[];
describe('ScaleArchitect baseline synthetic corpus v1', () => {
  it('matches each independently labeled diagnostic by case, file and code', () => {
    const result = evaluate(cases);
    console.info('ScaleArchitect baseline corpus scores:', JSON.stringify(result));
    for (const group of [result.actionable, result.uncertainty]) {
      expect(group.falsePositives).toBe(0);
      expect(group.misses).toBe(0);
      expect(group.precision).toBe(1);
      expect(group.recall).toBe(1);
    }
    expect(result.actionable.truePositives).toBeGreaterThan(0);
    expect(result.uncertainty.truePositives).toBeGreaterThan(0);
  });

  it('detects a perturbed label, unexpected duplicates, and missing or empty cases', () => {
    const changed = structuredClone(cases);
    changed[0]!.expected.actionable[0]!.code = 'invalid-max';
    expect(evaluate(changed).actionable).toMatchObject({ falsePositives: 1, misses: 1 });
    expect(
      score(
        [{ file: 'a', code: 'inverted-bounds' }],
        [
          { file: 'a', code: 'inverted-bounds' },
          { file: 'a', code: 'inverted-bounds' },
        ],
      ),
    ).toMatchObject({ truePositives: 1, falsePositives: 1 });
    expect(() => evaluate([])).toThrow('Empty corpus');
    expect(() => evaluate(cases.filter((entry) => entry.id !== 'corrected-head'))).toThrow(
      'Missing or duplicate corpus case',
    );
  });
});
