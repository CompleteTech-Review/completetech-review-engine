import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadScopingCorpus } from '../src/scoping-corpus.js';
import { compareScopingReleases } from '../src/scope-release-comparison.js';
import type { ScopeReleaseComparisonInput } from '../src/scope-release-comparison.js';
import type { ScopingReplay } from '../src/scoping-score.js';

const corpus = await loadScopingCorpus(resolve('../../fixtures/evaluation/scoping-v1/corpus.json'));
const outcome = (caseId: string): ScopingReplay['cases'][number] => ({
  caseId,
  completed: true,
  rounds: 4,
  requirements: [
    { requirementId: 'r1', answerIds: ['a3'], covered: true },
    { requirementId: 'r2', answerIds: ['a4'], covered: true },
  ],
  contradictions: [{ contradictionId: 'c1', answerIds: ['a1', 'a2'], caught: true }],
});
const replay = (): ScopingReplay => ({
  fixtureVersion: corpus.version,
  cases: corpus.cases.map((item) => outcome(item.id)),
});
const request = (): ScopeReleaseComparisonInput => ({
  baselineRelease: 'fictional-baseline',
  candidateRelease: 'fictional-candidate',
  rubricId: 'fictional-scope-rubric@1',
  corpus,
  baseline: replay(),
  candidate: replay(),
  tolerance: {
    version: 1,
    maxAdverseChange: {
      contradictionsCaught: 1 / 3,
      requirementCoverage: 1 / 6,
      roundsToCompletion: 1 / 3,
    },
  },
});

function adjacent(value: number, direction: -1 | 1): number {
  const buffer = new ArrayBuffer(8);
  const view = new DataView(buffer);
  view.setFloat64(0, value);
  let bits = view.getBigUint64(0);
  bits += value > 0 === direction > 0 ? 1n : -1n;
  view.setBigUint64(0, bits);
  return view.getFloat64(0);
}

describe('scoping release gate exact thresholds', () => {
  it('compares all three count-derived adverse changes at, below, and above tolerance', () => {
    const input = request();
    input.candidate.cases[0]!.contradictions[0]!.caught = false;
    input.candidate.cases[0]!.requirements[0]!.covered = false;
    input.candidate.cases[0]!.rounds = 5;

    const equal = compareScopingReleases(input);
    expect(equal.metrics.contradictionsCaught.change).toBe(2 / 3 - 1);
    expect(equal.metrics.requirementCoverage.change).toBe(5 / 6 - 1);
    expect(equal.metrics.roundsToCompletion.change).toBe(13 / 3 - 4);
    expect(equal.result).toBe('within-tolerance');

    input.tolerance.maxAdverseChange = {
      contradictionsCaught: adjacent(1 / 3, -1),
      requirementCoverage: adjacent(1 / 6, -1),
      roundsToCompletion: adjacent(1 / 3, -1),
    };
    const below = compareScopingReleases(input);
    expect(below.metrics.contradictionsCaught.result).toBe('regression');
    expect(below.metrics.requirementCoverage.result).toBe('regression');
    expect(below.metrics.roundsToCompletion.result).toBe('regression');
    expect(below.result).toBe('regression');

    input.tolerance.maxAdverseChange = {
      contradictionsCaught: adjacent(1 / 3, 1),
      requirementCoverage: adjacent(1 / 6, 1),
      roundsToCompletion: adjacent(1 / 3, 1),
    };
    const above = compareScopingReleases(input);
    expect(above.metrics.contradictionsCaught.result).toBe('within-tolerance');
    expect(above.metrics.requirementCoverage.result).toBe('within-tolerance');
    expect(above.metrics.roundsToCompletion.result).toBe('within-tolerance');
    expect(above.result).toBe('within-tolerance');
  });

  it('handles scientific notation tolerances using strict numeric comparison', () => {
    const input = request();
    input.candidate.cases[0]!.rounds = 5;
    input.tolerance.maxAdverseChange.roundsToCompletion = 3.333333333333332e-1;
    expect(compareScopingReleases(input).metrics.roundsToCompletion.result).toBe('regression');
    input.tolerance.maxAdverseChange.roundsToCompletion = 3.333333333333334e-1;
    expect(compareScopingReleases(input).metrics.roundsToCompletion.result).toBe(
      'within-tolerance',
    );
  });

  it('detects one extra round on large safe aggregate totals', () => {
    const input = request();
    input.baseline.cases.forEach((item) => (item.rounds = 3_000_000_000_000_000));
    input.candidate.cases.forEach((item) => (item.rounds = 3_000_000_000_000_000));
    input.candidate.cases[0]!.rounds = input.candidate.cases[0]!.rounds! + 1;
    input.tolerance.maxAdverseChange.roundsToCompletion = adjacent(1 / 3, -1);

    const result = compareScopingReleases(input);
    expect(result.metrics.roundsToCompletion.baseline.numerator).toBe(9_000_000_000_000_000);
    expect(result.metrics.roundsToCompletion.candidate.numerator).toBe(9_000_000_000_000_001);
    expect(result.metrics.roundsToCompletion.result).toBe('regression');
    expect(result.metrics.roundsToCompletion.change).toBe(0.5);
    expect(result.result).toBe('regression');
  });

  it('rejects unsafe aggregate round totals and preserves incomplete outcomes', () => {
    const overflow = request();
    overflow.baseline.cases.forEach((item) => (item.rounds = Number.MAX_SAFE_INTEGER));
    expect(() => compareScopingReleases(overflow)).toThrow('Invalid scoping replay');

    const incomplete = request();
    incomplete.candidate.cases[0]!.requirements.pop();
    const result = compareScopingReleases(incomplete);
    expect(result.metrics.requirementCoverage.result).toBe('incomparable');
    expect(result.metrics.requirementCoverage.change).toBeNull();
    expect(result.result).toBe('incomparable');
  });
});
