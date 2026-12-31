import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  evaluateTestPilotPropertyFailures,
  type TestPilotPropertySnapshot,
} from '../src/testpilot-property-failures.js';

type EvidenceLevel = TestPilotPropertySnapshot['findings'][number]['evidenceLevel'];

const LEVEL_RANK: Record<EvidenceLevel, number> = {
  model_inferred: 0,
  static_tool: 1,
  test_reproduced: 2,
  runtime_verified: 3,
};

interface CleanCase {
  id: string;
  description: string;
  changedProgram: string;
  snapshot: TestPilotPropertySnapshot;
  expectedPromotedFindingIds: string[];
  preExistingStrongerFindingIds: string[];
}

interface RejectedCase {
  id: string;
  description: string;
  expectedErrorPattern: string;
  snapshot: unknown;
}

interface NegativeControl {
  description: string;
  caseId: string;
  removeFindingId: string;
  addFindingId: string;
}

interface PropertyCounterexampleCorpus {
  schemaVersion: number;
  corpusId: string;
  scope: TestPilotPropertySnapshot['scope'];
  cleanCases: CleanCase[];
  rejectedCases: RejectedCase[];
  negativeControl: NegativeControl;
}

interface AttributionScore {
  expectedCount: number;
  actualCount: number;
  truePositives: string[];
  misses: string[];
  falsePositives: string[];
  exactMatch: boolean;
}

function loadCorpus(): PropertyCounterexampleCorpus {
  const url = new URL(
    '../../../fixtures/evaluation/property-counterexample-corpus-v1/corpus.json',
    import.meta.url,
  );
  return JSON.parse(readFileSync(url, 'utf8')) as PropertyCounterexampleCorpus;
}

function scoreByCaseAndFinding(
  expectedByCase: ReadonlyMap<string, readonly string[]>,
  actualByCase: ReadonlyMap<string, readonly string[]>,
): AttributionScore {
  const expectedKeys = new Set<string>();
  const actualKeys = new Set<string>();

  for (const [caseId, findingIds] of expectedByCase) {
    for (const findingId of findingIds) {
      expectedKeys.add(`${caseId}:${findingId}`);
    }
  }
  for (const [caseId, findingIds] of actualByCase) {
    for (const findingId of findingIds) {
      actualKeys.add(`${caseId}:${findingId}`);
    }
  }

  const truePositives: string[] = [];
  const misses: string[] = [];
  const falsePositives: string[] = [];

  for (const key of expectedKeys) {
    if (actualKeys.has(key)) {
      truePositives.push(key);
    } else {
      misses.push(key);
    }
  }
  for (const key of actualKeys) {
    if (!expectedKeys.has(key)) {
      falsePositives.push(key);
    }
  }

  truePositives.sort();
  misses.sort();
  falsePositives.sort();

  return {
    expectedCount: expectedKeys.size,
    actualCount: actualKeys.size,
    truePositives,
    misses,
    falsePositives,
    exactMatch: misses.length === 0 && falsePositives.length === 0,
  };
}

function newlyPromotedFindingIds(
  snapshot: TestPilotPropertySnapshot,
  result: ReturnType<typeof evaluateTestPilotPropertyFailures>,
): string[] {
  const beforeById = new Map(
    snapshot.findings.map((finding) => [finding.id, finding.evidenceLevel]),
  );
  return result.findings
    .filter((finding) => {
      const before = beforeById.get(finding.id);
      return before !== undefined && LEVEL_RANK[finding.evidenceLevel] > LEVEL_RANK[before];
    })
    .map((finding) => finding.id)
    .sort();
}

const corpus = loadCorpus();

describe('TestPilot property counterexample corpus (v1)', () => {
  it('loads the versioned synthetic corpus with distinct clean and rejected cases', () => {
    expect(corpus.schemaVersion).toBe(1);
    expect(corpus.corpusId).toBe('property-counterexample-corpus-v1');
    expect(corpus.cleanCases).toHaveLength(10);
    expect(corpus.rejectedCases).toHaveLength(5);

    const allIds = [...corpus.cleanCases, ...corpus.rejectedCases].map((entry) => entry.id);
    expect(new Set(allIds).size).toBe(allIds.length);
  });

  it('scores newly earned promotions by case and finding with zero misses and zero false positives', () => {
    const expectedByCase = new Map<string, string[]>();
    const actualByCase = new Map<string, string[]>();

    for (const testCase of corpus.cleanCases) {
      const result = evaluateTestPilotPropertyFailures(testCase.snapshot);
      const promoted = newlyPromotedFindingIds(testCase.snapshot, result);

      expectedByCase.set(testCase.id, [...testCase.expectedPromotedFindingIds].sort());
      actualByCase.set(testCase.id, promoted);

      // Pre-existing stronger findings stay at their original level and earn no new credit.
      const beforeById = new Map(
        testCase.snapshot.findings.map((finding) => [finding.id, finding.evidenceLevel]),
      );
      const afterById = new Map(
        result.findings.map((finding) => [finding.id, finding.evidenceLevel]),
      );
      for (const strongerId of testCase.preExistingStrongerFindingIds) {
        expect(beforeById.get(strongerId)).toBeDefined();
        expect(afterById.get(strongerId)).toBe(beforeById.get(strongerId));
        expect(promoted).not.toContain(strongerId);
      }

      // Serialized outputs never contain forbidden example, seed or exception keys.
      const serialized = JSON.stringify(result);
      for (const key of ['example', 'examples', 'counterexample', 'seed', 'exception', 'error']) {
        expect(serialized).not.toContain(`"${key}"`);
      }
    }

    const score = scoreByCaseAndFinding(expectedByCase, actualByCase);
    expect(score.expectedCount).toBe(7);
    expect(score.actualCount).toBe(7);
    expect(score.truePositives).toHaveLength(7);
    expect(score.misses).toEqual([]);
    expect(score.falsePositives).toEqual([]);
    expect(score.exactMatch).toBe(true);
  });

  it('detects a transferred cross-suite promotion in the negative scoring control without changing total count', () => {
    const expectedByCase = new Map<string, string[]>();
    const actualByCase = new Map<string, string[]>();

    for (const testCase of corpus.cleanCases) {
      const result = evaluateTestPilotPropertyFailures(testCase.snapshot);
      expectedByCase.set(testCase.id, [...testCase.expectedPromotedFindingIds].sort());
      actualByCase.set(testCase.id, newlyPromotedFindingIds(testCase.snapshot, result));
    }

    const { caseId, removeFindingId, addFindingId } = corpus.negativeControl;
    const baseline = [...(actualByCase.get(caseId) ?? [])];
    expect(baseline).toContain(removeFindingId);
    expect(baseline).not.toContain(addFindingId);

    const perturbed = new Map(actualByCase);
    perturbed.set(
      caseId,
      baseline
        .filter((findingId) => findingId !== removeFindingId)
        .concat(addFindingId)
        .sort(),
    );

    const score = scoreByCaseAndFinding(expectedByCase, perturbed);
    expect(score.actualCount).toBe(score.expectedCount);
    expect(score.truePositives).toHaveLength(6);
    expect(score.misses).toEqual([`${caseId}:${removeFindingId}`]);
    expect(score.falsePositives).toEqual([`${caseId}:${addFindingId}`]);
    expect(score.exactMatch).toBe(false);
  });

  it('tracks rejected snapshots separately from clean results without mutating input', () => {
    const rejectedIds: string[] = [];

    for (const rejected of corpus.rejectedCases) {
      const before = JSON.stringify(rejected.snapshot);
      expect(() =>
        evaluateTestPilotPropertyFailures(rejected.snapshot as TestPilotPropertySnapshot),
      ).toThrow(new RegExp(rejected.expectedErrorPattern, 'iu'));
      expect(JSON.stringify(rejected.snapshot)).toBe(before);
      rejectedIds.push(rejected.id);
    }

    expect(rejectedIds).toHaveLength(corpus.rejectedCases.length);
  });
});
