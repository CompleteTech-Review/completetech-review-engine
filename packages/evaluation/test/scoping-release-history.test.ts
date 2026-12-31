import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadScopingCorpus } from '../src/scoping-corpus.js';
import { buildScopingReleaseHistory } from '../src/scoping-release-history.js';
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
const request = () => ({
  rubricId: 'scope-rubric@2.1.0',
  corpus,
  tolerance: {
    version: 1 as const,
    maxAdverseChange: {
      contradictionsCaught: 0,
      requirementCoverage: 0,
      roundsToCompletion: 0,
    },
  },
  releases: [
    { release: 'v2', replay: replay() },
    { release: 'v10', replay: replay() },
    { release: 'v3', replay: replay() },
  ],
});

describe('scoping release history', () => {
  it('retains supplied nonlexical order and compares regression then recovery adjacently', () => {
    const input = request();
    input.releases[1]!.replay.cases[0]!.requirements[0]!.covered = false;
    const report = buildScopingReleaseHistory(input);
    expect(report.releases.map(({ release }) => release)).toEqual(['v2', 'v10', 'v3']);
    expect(
      report.comparisons.map(({ baselineRelease, candidateRelease, result }) => [
        baselineRelease,
        candidateRelease,
        result,
      ]),
    ).toEqual([
      ['v2', 'v10', 'regression'],
      ['v10', 'v3', 'within-tolerance'],
    ]);
    expect(report.releases[0]!.metrics.requirementCoverage).toEqual({
      score: 1,
      numerator: 6,
      denominator: 6,
    });
    expect(report.releases[1]!.metrics.requirementCoverage).toEqual({
      score: 5 / 6,
      numerator: 5,
      denominator: 6,
    });
    expect(report.comparisons[0]!.metrics.requirementCoverage.change).toBeCloseTo(-1 / 6);
    expect(report.comparisons[0]!.metrics.requirementCoverage.result).toBe('regression');
  });

  it('preserves an incomplete middle release and does not bridge across it', () => {
    const input = request();
    input.releases[1]!.replay.cases.pop();
    const report = buildScopingReleaseHistory(input);
    expect(report.releases[1]!.metrics.requirementCoverage.score).toBeNull();
    expect(
      report.comparisons.map(({ baselineRelease, candidateRelease, result }) => [
        baselineRelease,
        candidateRelease,
        result,
      ]),
    ).toEqual([
      ['v2', 'v10', 'incomparable'],
      ['v10', 'v3', 'incomparable'],
    ]);
  });

  it('rejects duplicate release identities', () => {
    const input = request();
    input.releases[2]!.release = input.releases[0]!.release;
    expect(() => buildScopingReleaseHistory(input)).toThrow('Invalid scoping release history');
  });

  it('retains a zero contradiction denominator as a null measured score', () => {
    const input = request();
    const noContradictions = {
      ...corpus,
      cases: corpus.cases.map((item) => ({ ...item, contradictions: [] })),
    };
    input.corpus = noContradictions;
    input.releases.forEach(({ replay: item }) => {
      item.cases.forEach((entry) => (entry.contradictions = []));
    });
    const report = buildScopingReleaseHistory(input);
    expect(report.releases[0]!.metrics.contradictionsCaught).toEqual({
      score: null,
      numerator: 0,
      denominator: 0,
    });
    expect(report.comparisons[0]!.metrics.contradictionsCaught.result).toBe('incomparable');
  });

  it('requires a bounded sequence and an explicit valid tolerance', () => {
    const tooMany = request();
    tooMany.releases = Array.from({ length: 101 }, (_, index) => ({
      release: `release-${index}`,
      replay: replay(),
    }));
    expect(() => buildScopingReleaseHistory(tooMany)).toThrow('Invalid scoping release history');
    const badTolerance = request();
    badTolerance.tolerance.maxAdverseChange.roundsToCompletion = -1;
    expect(() => buildScopingReleaseHistory(badTolerance)).toThrow(
      'Invalid scoping release comparison',
    );
  });
});
