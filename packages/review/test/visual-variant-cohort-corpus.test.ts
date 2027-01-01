import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  assessVisualSnapshotMatrix,
  type VisualSnapshotOutcome,
  type VisualSnapshotVariant,
} from '../src/visual-snapshot-matrix.js';

type Level = 'model_inferred' | 'static_tool' | 'test_reproduced' | 'runtime_verified';
type Variant = VisualSnapshotVariant;
type Finding = { fingerprint: string; evidenceLevel: Level };
type Promotion = {
  variant: [string, string, string, string];
  fingerprint: string;
  evidenceLevel: Level;
};
type Case = {
  id: string;
  headSha: string;
  findings: Finding[];
  expected: Variant[];
  outcomes: VisualSnapshotOutcome[];
  expectedResult: {
    complete: boolean;
    variants: string[];
    promotions: Promotion[];
  };
};
type Score = {
  truePositives: number;
  falsePositives: number;
  misses: number;
  precision: number;
  recall: number;
};

const requiredCases = [
  'shared-failure-and-browser-namesake',
  'stale-only',
  'missing-variant',
  'conflicting-duplicate-baselines',
  'clean-matrix',
  'theme-failure-dark',
  'theme-failure-light',
] as const;
const path = new URL(
  '../../../fixtures/evaluation/visual-variant-cohort-corpus-v1/corpus.json',
  import.meta.url,
);
const rank: Record<Level, number> = {
  model_inferred: 0,
  static_tool: 1,
  test_reproduced: 2,
  runtime_verified: 3,
};
const variantKey = (variant: Variant) =>
  JSON.stringify([variant.story, variant.viewport, variant.theme, variant.browser]);
const promotionKey = (promotion: Promotion) =>
  JSON.stringify([promotion.variant, promotion.fingerprint, promotion.evidenceLevel]);

function score(expected: Promotion[], actual: Promotion[]): Score {
  const remaining = [...expected];
  let truePositives = 0;
  let falsePositives = 0;
  for (const promotion of actual) {
    const index = remaining.findIndex((label) => promotionKey(label) === promotionKey(promotion));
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
  const expectedPromotions: Promotion[] = [];
  const actualPromotions: Promotion[] = [];
  for (const entry of cases) {
    const assessment = assessVisualSnapshotMatrix({
      currentHeadSha: entry.headSha,
      expected: entry.expected,
      outcomes: entry.outcomes,
      findings: entry.findings.map((finding) => ({ ...finding, headSha: entry.headSha })),
    });
    expect(assessment.complete, `${entry.id} completeness`).toBe(entry.expectedResult.complete);
    expect(
      assessment.variants.map(({ status, baseline }) => `${status}:${baseline}`),
      `${entry.id} per-variant result`,
    ).toEqual(entry.expectedResult.variants);

    const promotedLevels = new Map(
      entry.findings.map((finding, index) => [
        finding.fingerprint,
        assessment.evidence.findings[index]!.evidenceLevel,
      ]),
    );
    for (const label of entry.expectedResult.promotions) {
      expectedPromotions.push({
        ...label,
        variant: [...label.variant] as Promotion['variant'],
        fingerprint: `${entry.id}:${label.fingerprint}`,
      });
    }
    for (const variant of assessment.variants) {
      if (variant.status !== 'failed' || variant.baseline !== 'verified') continue;
      const source = entry.outcomes.find(
        (outcome) =>
          outcome.headSha === entry.headSha && variantKey(outcome) === variantKey(variant),
      );
      if (!source) continue;
      for (const fingerprint of new Set(source.findingFingerprints)) {
        const initial = entry.findings.find((finding) => finding.fingerprint === fingerprint);
        const resultingLevel = promotedLevels.get(fingerprint);
        if (initial && resultingLevel && rank[resultingLevel] > rank[initial.evidenceLevel]) {
          actualPromotions.push({
            variant: [variant.story, variant.viewport, variant.theme, variant.browser],
            fingerprint: `${entry.id}:${fingerprint}`,
            evidenceLevel: resultingLevel,
          });
        }
      }
    }
  }
  return score(expectedPromotions, actualPromotions);
}

const cases = JSON.parse(readFileSync(path, 'utf8')) as Case[];
describe('VisualGuard visual variant cohort corpus v1', () => {
  it('replays per-variant labels and scores exact case, variant and fingerprint promotions', () => {
    const result = evaluate(cases);
    console.info('VisualGuard visual variant cohort corpus score:', JSON.stringify(result));
    expect(result).toEqual({
      truePositives: 5,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
  });

  it('keeps equal aggregate promotion counts from hiding a theme attribution error', () => {
    const changed = structuredClone(cases);
    const dark = changed.find(({ id }) => id === 'theme-failure-dark')!;
    dark.expectedResult.promotions[0]!.variant[2] = 'light';
    const result = evaluate(changed);
    expect(result).toMatchObject({ truePositives: 4, falsePositives: 1, misses: 1 });
    expect(result.precision).toBe(4 / 5);
    expect(result.recall).toBe(4 / 5);
  });

  it('rejects missing cases and keeps a verified clean matrix promotion-free', () => {
    expect(() => evaluate(cases.filter(({ id }) => id !== 'clean-matrix'))).toThrow(
      'Missing or duplicate corpus case',
    );
    const clean = cases.find(({ id }) => id === 'clean-matrix')!;
    expect(clean.expectedResult.promotions).toEqual([]);
    expect(clean.expectedResult.complete).toBe(true);
  });
});
