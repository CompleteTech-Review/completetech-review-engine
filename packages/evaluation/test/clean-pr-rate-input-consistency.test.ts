import { evaluationDocumentDigest as digest, type EvaluationCaseResult } from '@ctr/db';
import { describe, expect, it, vi } from 'vitest';
import {
  cleanPrBlockingRatesReport,
  type CleanPrBlockingRatesInput,
  type EvaluationCasePullRequestMapping,
} from '../src/clean-pr-blocking-rates.js';
import type { GroupedReceiptInput } from '../src/grouped-receipt-report.js';
import { aggregateEvaluationScores } from '../src/scoring.js';

type Verdict = 'clean' | 'blocked' | 'seeded';

function result(caseId: string, verdict: Verdict): EvaluationCaseResult {
  const seeded = Number(verdict === 'seeded');
  const blocked = Number(verdict === 'blocked');
  return {
    caseId,
    caseDigest: digest(caseId),
    headDigest: digest('head'),
    resultDigest: digest([caseId, verdict]),
    status: 'completed',
    truePositives: seeded,
    falsePositives: blocked,
    falseNegatives: 0,
    blockingTruePositives: 0,
    blockingFalsePositives: blocked,
    expectedFindings: seeded,
    actualFindings: seeded + blocked,
    clean: verdict !== 'seeded',
    falseBlock: verdict === 'blocked',
    inlineComments: seeded + blocked,
    elapsedMs: 10,
    inputTokens: 2,
    outputTokens: 1,
  };
}

function evaluation(id: number, first: Verdict, second: Verdict): GroupedReceiptInput {
  const configuration: GroupedReceiptInput['configuration'] = {
    mode: 'recorded-reference-v1',
    agent: 'reviewer',
    agentVersion: '1',
    preset: 'standard',
    presetVersion: '1',
    model: 'model',
    modelVersion: '1',
    perCaseTimeoutMs: 1000,
    totalTimeoutMs: 5000,
  };
  const results = [result('a', first), result('b', second)];
  const outcome = { status: 'completed' as const, metrics: aggregateEvaluationScores(results) };
  return {
    configuration,
    receipt: {
      runId: `00000000-0000-4000-8000-${String(id).padStart(12, '0')}`,
      corpusDigest: digest('corpus'),
      configuration,
      configurationDigest: digest(configuration),
      runtimeProvenance: {
        runnerVersion: 'ctr-eval/recorded-reference-v1',
        nodeVersion: 'v24',
        executableDigest: digest('runner'),
      },
      baselineRunId: null,
      epoch: '1',
      outcome,
      results,
      evidenceDigest: digest({ outcome, results }),
      replayed: false,
    },
  };
}

function mappingsFor({
  receipt,
  configuration,
}: GroupedReceiptInput): EvaluationCasePullRequestMapping[] {
  return receipt.results.map(({ caseId }) => ({
    evaluationRunId: receipt.runId,
    caseId,
    repository: caseId === 'a' ? ' Org/Repo ' : 'org/repo',
    pullRequestNumber: 42,
    preset: configuration.preset,
  }));
}

const invalidInput = 'Invalid clean PR blocking rates input';

describe('clean PR rate input consistency', () => {
  it('rejects an iterator that would replace a mixed PR with clean cases on a second pass', () => {
    const mixed = evaluation(1, 'blocked', 'seeded');
    const clean = evaluation(1, 'blocked', 'clean');
    const mappings = mappingsFor(mixed);
    const evaluations = [mixed];
    expect(cleanPrBlockingRatesReport({ evaluations, mappings }).groups[0]).toMatchObject({
      metrics: { cleanCases: 1, falseBlocks: 1 },
      excludedPullRequests: 1,
      falseBlockedPullRequests: 0,
      cleanPullRequestFalseBlockRate: null,
    });
    expect(cleanPrBlockingRatesReport({ evaluations: [clean], mappings }).groups[0]).toMatchObject({
      cleanPullRequestFalseBlockRate: 1,
    });

    let passes = 0;
    Object.defineProperty(evaluations, Symbol.iterator, {
      value: () => [++passes === 1 ? mixed : clean].values(),
    });
    expect(() => cleanPrBlockingRatesReport({ evaluations, mappings })).toThrow(invalidInput);
    expect(passes).toBe(0);
  });

  it.each(['evaluations', 'mappings'] as const)(
    'rejects getters on %s and its slots without reading them',
    (key) => {
      const row = evaluation(1, 'clean', 'clean');
      const input = { evaluations: [row], mappings: mappingsFor(row) };
      const field = vi.fn(() => input[key]);
      const accessor = Object.defineProperty({ ...input }, key, { get: field });
      expect(() => cleanPrBlockingRatesReport(accessor)).toThrow(invalidInput);
      expect(field).not.toHaveBeenCalled();

      const original = input[key][0];
      const entry = vi.fn(() => original);
      Object.defineProperty(input[key], '0', { get: entry });
      expect(() => cleanPrBlockingRatesReport(input)).toThrow(invalidInput);
      expect(entry).not.toHaveBeenCalled();
    },
  );

  it('rejects proxies, hidden fields and inherited collections', () => {
    const input = { evaluations: [], mappings: [] };
    const trap = vi.fn();
    for (const value of [
      new Proxy(input, { get: trap }),
      { ...input, evaluations: new Proxy([], { get: trap }) },
      { ...input, mappings: new Proxy([], { get: trap }) },
      Object.defineProperty({ ...input }, 'mappings', { enumerable: false }),
      Object.create(input) as CleanPrBlockingRatesInput,
    ]) {
      expect(() => cleanPrBlockingRatesReport(value)).toThrow(invalidInput);
    }
    expect(trap).not.toHaveBeenCalled();
  });

  it('requires dense bounded arrays with only enumerable index entries', () => {
    const row = evaluation(1, 'clean', 'clean');
    const mappings = mappingsFor(row);
    const sparse = mappings.slice();
    delete sparse[0];
    for (const value of [
      { evaluations: [row], mappings: sparse },
      { evaluations: new Array<GroupedReceiptInput>(1), mappings },
      { evaluations: [row], mappings: Object.assign(mappings.slice(), { tag: true }) },
      { evaluations: Object.defineProperty([row], '0', { enumerable: false }), mappings },
      {
        evaluations: [row],
        mappings: Object.defineProperty(mappings.slice(), Symbol.iterator, { value: [].values }),
      },
      { evaluations: Array<GroupedReceiptInput>(10_001).fill(row), mappings },
      {
        evaluations: [row],
        mappings: Array<EvaluationCasePullRequestMapping>(320_001).fill(mappings[0]!),
      },
    ]) {
      expect(() => cleanPrBlockingRatesReport(value)).toThrow(invalidInput);
    }
  });

  it('validates individual records before cloning and rejects malformed mappings', () => {
    const row = evaluation(1, 'clean', 'clean');
    const mappings = mappingsFor(row);
    const hook = vi.fn();
    const mapping = Object.defineProperty({ ...mappings[0]! }, 'repository', { get: hook });
    for (const input of [
      { evaluations: [new Proxy(row, {})], mappings },
      { evaluations: [{ ...row, toJSON: hook }], mappings },
      { evaluations: [row], mappings: [mapping] },
    ]) {
      expect(() => cleanPrBlockingRatesReport(input)).toThrow('Evaluation store invalid_input');
    }
    expect(hook).not.toHaveBeenCalled();
    expect(() =>
      cleanPrBlockingRatesReport({
        evaluations: [row],
        mappings: [null as unknown as EvaluationCasePullRequestMapping],
      }),
    ).toThrow('Invalid evaluation case pull-request mapping');
  });

  it('folds repository case within a run, deduplicates replays and counts the same PR again in another run', () => {
    const first = evaluation(1, 'blocked', 'blocked');
    const replay = { ...first, receipt: { ...first.receipt, replayed: true } };
    const second = evaluation(2, 'clean', 'clean');
    const report = cleanPrBlockingRatesReport({
      evaluations: [first, replay, second],
      mappings: [...mappingsFor(first), ...mappingsFor(second)],
    });
    expect(report.groups).toMatchObject([
      {
        completedRuns: 2,
        completedCases: 4,
        metrics: { cleanCases: 4, falseBlocks: 2 },
        cleanPullRequestCoverage: {
          completedCases: 4,
          mappedCases: 4,
          distinctPullRequests: 2,
          complete: true,
        },
        cleanPullRequests: 2,
        falseBlockedPullRequests: 1,
        cleanPullRequestFalseBlockRate: 0.5,
        cleanPullRequestFalseBlockRateStatus: 'measured',
      },
    ]);
  });

  it('withholds the rate until complete clean coverage establishes a measured zero', () => {
    const row = evaluation(1, 'clean', 'clean');
    const evaluations = [row];
    const mappings = mappingsFor(row);
    expect(
      cleanPrBlockingRatesReport({ evaluations, mappings: mappings.slice(0, 1) }).groups[0],
    ).toMatchObject({
      cleanPullRequestCoverage: { unmappedCases: 1, complete: false },
      cleanPullRequestFalseBlockRate: null,
      cleanPullRequestFalseBlockRateStatus: 'not_measured',
    });
    expect(cleanPrBlockingRatesReport({ evaluations, mappings }).groups[0]).toMatchObject({
      cleanPullRequestCoverage: { unmappedCases: 0, complete: true },
      cleanPullRequestFalseBlockRate: 0,
      cleanPullRequestFalseBlockRateStatus: 'measured',
    });
  });

  it('accepts valid batches even when each collection exceeds the single-document limit', () => {
    const evaluations = Array.from({ length: 600 }, (_, i) =>
      evaluation(i + 1, 'clean', 'blocked'),
    );
    const mappings = evaluations.flatMap(mappingsFor);
    expect(() => digest(evaluations)).toThrow('Evaluation store invalid_input');
    expect(() => digest(mappings)).toThrow('Evaluation store invalid_input');
    expect(cleanPrBlockingRatesReport({ evaluations, mappings }).groups[0]).toMatchObject({
      completedRuns: 600,
      completedCases: 1200,
      cleanPullRequests: 600,
      falseBlockedPullRequests: 600,
      cleanPullRequestFalseBlockRate: 1,
    });
  });
});
