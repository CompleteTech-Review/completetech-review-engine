import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { evaluatePipelineGuardEvidence } from '../src/pipeline-guard-evidence.js';

type Level = 'model_inferred' | 'static_tool' | 'test_reproduced' | 'runtime_verified';
type Finding = { id: string; fingerprint: string; evidenceLevel: Level };
type Promotion = { findingId: string; fingerprint: string; evidenceLevel: Level };
type Case = {
  id: string;
  scope: { installationId: number; repositoryId: number; headSha: string };
  complete: boolean;
  findings: Finding[];
  evidence: {
    fingerprint: string;
    tier: 1 | 2;
    source: 'test' | 'runtime';
    reproduced: boolean;
  }[];
  expected: { availability: 'available' | 'none' | 'unknown'; promotions: Promotion[] };
};
type Score = {
  truePositives: number;
  falsePositives: number;
  misses: number;
  precision: number;
  recall: number;
};

const requiredCases = [
  'two-fingerprints-one-head',
  'clean-revision',
  'empty-snapshot',
  'incomplete-snapshot',
] as const;
const path = new URL(
  '../../../fixtures/evaluation/pipeline-reproduction-corpus-v1/corpus.json',
  import.meta.url,
);

function score(expected: Promotion[], actual: Promotion[]): Score {
  const remaining = [...expected];
  let truePositives = 0;
  let falsePositives = 0;
  for (const promotion of actual) {
    const index = remaining.findIndex(
      (label) =>
        label.findingId === promotion.findingId &&
        label.fingerprint === promotion.fingerprint &&
        label.evidenceLevel === promotion.evidenceLevel,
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
  const rank: Record<Level, number> = {
    model_inferred: 0,
    static_tool: 1,
    test_reproduced: 2,
    runtime_verified: 3,
  };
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
      const result = evaluatePipelineGuardEvidence(
        snapshot,
        {
          fingerprint: finding.fingerprint,
          headSha: entry.scope.headSha,
          evidenceLevel: finding.evidenceLevel,
        },
        entry.scope,
      );
      expect(result.ciEvidence).toBe(availability);
      if (finding.id === 'already-strong') {
        expect(result.evidenceLevel).toBe('runtime_verified');
      }
      if (rank[result.evidenceLevel] > rank[finding.evidenceLevel]) {
        actual.push({
          findingId: `${entry.id}:${finding.id}`,
          fingerprint: finding.fingerprint,
          evidenceLevel: result.evidenceLevel,
        });
      }
    }
  }
  return score(expected, actual);
}

const cases = JSON.parse(readFileSync(path, 'utf8')) as Case[];
describe('PipelineGuard reproduction attribution synthetic corpus v1', () => {
  it('matches independently labeled promotions by case, fingerprint and level', () => {
    expect(evaluate(cases)).toEqual({
      truePositives: 2,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
  });

  it('rejects a different head, missing cases, and changed labels', () => {
    const seeded = cases.find(({ id }) => id === 'two-fingerprints-one-head')!;
    const finding = seeded.findings[0]!;
    expect(() =>
      evaluatePipelineGuardEvidence(
        {
          scope: seeded.scope,
          complete: true,
          evidence: seeded.evidence.map((item) => ({ ...seeded.scope, ...item })),
        },
        {
          fingerprint: finding.fingerprint,
          evidenceLevel: finding.evidenceLevel,
          headSha: 'e'.repeat(40),
        },
        seeded.scope,
      ),
    ).toThrow('CI evidence scope mismatch');
    expect(() => evaluate(cases.filter(({ id }) => id !== 'clean-revision'))).toThrow(
      'Missing or duplicate corpus case',
    );
    const changed = structuredClone(cases);
    changed[0]!.expected.promotions[0]!.evidenceLevel = 'runtime_verified';
    expect(evaluate(changed)).toMatchObject({ falsePositives: 1, misses: 1 });
  });
});
