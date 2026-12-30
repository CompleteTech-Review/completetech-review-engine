import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { evaluateSupplyShieldCi } from '../src/supply-shield-ci.js';

type Level = 'model_inferred' | 'static_tool' | 'test_reproduced' | 'runtime_verified';
type Finding = { id: string; evidenceLevel: Level };
type Promotion = { findingId: string; evidenceLevel: Level };
type Case = {
  id: string;
  scope: { installationId: number; repositoryId: number; headSha: string };
  change: { dependency: string; from: string; to: string };
  findings: Finding[];
  complete: boolean;
  evidence: {
    findingId: string;
    tier: 1 | 2;
    kind: 'cosign-verification' | 'built-image-scan';
    source: 'test' | 'runtime';
    outcome: 'reproduced' | 'not_reproduced';
  }[];
  expected: { availability: 'available' | 'unknown' | 'none'; promotions: Promotion[] };
};
type Score = {
  truePositives: number;
  falsePositives: number;
  misses: number;
  precision: number;
  recall: number;
};

const requiredCases = [
  'seeded-image-and-signature',
  'seeded-non-reproduction-and-unrelated-evidence',
  'incomplete-snapshot',
  'clean-control',
] as const;
const path = new URL(
  '../../../fixtures/evaluation/supply-shield-baseline-v1/corpus.json',
  import.meta.url,
);

function score(expected: Promotion[], actual: Promotion[]): Score {
  const remaining = [...expected];
  let truePositives = 0;
  let falsePositives = 0;
  for (const promotion of actual) {
    const index = remaining.findIndex(
      (label) =>
        label.findingId === promotion.findingId && label.evidenceLevel === promotion.evidenceLevel,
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
      truePositives + falsePositives ? truePositives / (truePositives + falsePositives) : 1,
    recall: truePositives + misses ? truePositives / (truePositives + misses) : 1,
  };
}

function evaluate(cases: Case[]) {
  if (cases.length === 0) throw new Error('Empty corpus');
  const ids = cases.map(({ id }) => id);
  if (new Set(ids).size !== ids.length || requiredCases.some((id) => !ids.includes(id))) {
    throw new Error('Missing or duplicate corpus case');
  }

  const expected: Promotion[] = [];
  const actual: Promotion[] = [];
  for (const entry of cases) {
    const snapshot = {
      scope: entry.scope,
      complete: entry.complete,
      evidence: entry.evidence.map((item) => ({ ...entry.scope, ...item })),
    };
    const availability = !entry.complete
      ? 'unknown'
      : entry.evidence.length === 0
        ? 'none'
        : 'available';
    if (availability !== entry.expected.availability) {
      throw new Error(`Availability label mismatch for ${entry.id}`);
    }
    expected.push(
      ...entry.expected.promotions.map((label) => ({
        ...label,
        findingId: `${entry.id}:${label.findingId}`,
      })),
    );
    for (const finding of entry.findings) {
      const result = evaluateSupplyShieldCi(
        entry.scope,
        { ...finding, headSha: entry.scope.headSha },
        snapshot,
      );
      const rank: Record<Level, number> = {
        model_inferred: 0,
        static_tool: 1,
        test_reproduced: 2,
        runtime_verified: 3,
      };
      if (rank[result.evidenceLevel] > rank[finding.evidenceLevel]) {
        actual.push({
          findingId: `${entry.id}:${finding.id}`,
          evidenceLevel: result.evidenceLevel,
        });
      }
      expect(result.card).toBe(
        availability === 'unknown'
          ? 'SupplyShield CI evidence availability is unknown.'
          : availability === 'none'
            ? 'No SupplyShield CI evidence is available.'
            : 'SupplyShield CI evidence is available.',
      );
      expect(result.summary).toBe(result.card);
    }
  }
  return score(expected, actual);
}

const cases = JSON.parse(readFileSync(path, 'utf8')) as Case[];
describe('SupplyShield baseline synthetic corpus v1', () => {
  it('matches independently labeled promotions by case, finding ID and resulting level', () => {
    const result = evaluate(cases);
    console.info('SupplyShield baseline corpus score:', JSON.stringify(result));
    expect(result).toEqual({
      truePositives: 3,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
  });

  it('rejects mismatched heads, missing cases, and changed labels', () => {
    const first = cases[0]!;
    expect(() =>
      evaluateSupplyShieldCi(
        first.scope,
        { ...first.findings[0]!, headSha: 'eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee' },
        { scope: first.scope, complete: true, evidence: [] },
      ),
    ).toThrow('CI evidence scope mismatch');
    expect(() => evaluate(cases.filter(({ id }) => id !== 'clean-control'))).toThrow(
      'Missing or duplicate corpus case',
    );
    const changed = structuredClone(cases);
    changed[0]!.expected.promotions[0]!.evidenceLevel = 'runtime_verified';
    expect(evaluate(changed)).toMatchObject({ falsePositives: 1, misses: 1 });
  });
});
