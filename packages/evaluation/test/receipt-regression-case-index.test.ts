import { describe, expect, it } from 'vitest';
import {
  evaluationDocumentDigest,
  type EvaluationCaseResult,
  type EvaluationConfiguration,
  type EvaluationReceipt,
} from '@ctr/db';
import { aggregateEvaluationScores } from '../src/scoring.js';
import { hasCaseParity, receiptRegressionReport } from '../src/receipt-regression-report.js';

type RecordedConfiguration = Extract<EvaluationConfiguration, { mode: 'recorded-reference-v1' }>;
type CaseResult = EvaluationReceipt['results'][number];

const hash = (value: string) => evaluationDocumentDigest(value);
const configuration: RecordedConfiguration = {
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
const policy = { version: 1 as const, maxPrecisionDecline: 0.1 };
const SHA256 = /^[0-9a-f]{64}$/;

function makeCase(id: string, tp = 1, fp = 0, fn = 0): EvaluationCaseResult {
  const expectedFindings = tp + fn;
  return {
    caseId: id,
    caseDigest: hash(`case:${id}`),
    headDigest: hash(`head:${id}`),
    resultDigest: hash(`result:${id}:${tp}:${fp}:${fn}`),
    status: 'completed',
    truePositives: tp,
    falsePositives: fp,
    falseNegatives: fn,
    blockingTruePositives: tp,
    blockingFalsePositives: fp,
    expectedFindings,
    actualFindings: tp + fp,
    clean: expectedFindings === 0,
    falseBlock: expectedFindings === 0 && fp > 0,
    inlineComments: tp + fp,
    elapsedMs: 10,
    inputTokens: 2,
    outputTokens: 1,
  };
}

function makeReceipt(
  id: string,
  rows: EvaluationCaseResult[],
  config = configuration,
): EvaluationReceipt {
  const sorted = [...rows].sort((a, b) => (a.caseId < b.caseId ? -1 : a.caseId > b.caseId ? 1 : 0));
  const outcome = {
    status: 'completed' as const,
    metrics: aggregateEvaluationScores(sorted),
  };
  return {
    runId: `00000000-0000-4000-8000-${id.padStart(12, '0')}`,
    corpusDigest: hash('corpus'),
    configurationDigest: evaluationDocumentDigest(config),
    configuration: config,
    runtimeProvenance: {
      runnerVersion: 'ctr-eval/recorded-reference-v1',
      nodeVersion: 'v24',
      executableDigest: hash('runner'),
    },
    baselineRunId: null,
    epoch: '1',
    outcome,
    results: rows,
    evidenceDigest: evaluationDocumentDigest({ outcome, results: sorted }),
    replayed: false,
  };
}

function makeRawReceipt(
  id: string,
  rows: EvaluationCaseResult[],
  metrics: EvaluationReceipt['outcome']['metrics'],
  config = configuration,
): EvaluationReceipt {
  const sorted = [...rows].sort((a, b) => (a.caseId < b.caseId ? -1 : a.caseId > b.caseId ? 1 : 0));
  const outcome = { status: 'completed' as const, metrics };
  return {
    runId: `00000000-0000-4000-8000-${id.padStart(12, '0')}`,
    corpusDigest: hash('corpus'),
    configurationDigest: evaluationDocumentDigest(config),
    configuration: config,
    runtimeProvenance: {
      runnerVersion: 'ctr-eval/recorded-reference-v1',
      nodeVersion: 'v24',
      executableDigest: hash('runner'),
    },
    baselineRunId: null,
    epoch: '1',
    outcome,
    results: rows,
    evidenceDigest: evaluationDocumentDigest({ outcome, results: sorted }),
    replayed: false,
  };
}

const side = (receipt: EvaluationReceipt, config = configuration) => ({
  receipt,
  configuration: config,
});

const pair = (identity: string, baseline: EvaluationReceipt, candidate: EvaluationReceipt) => ({
  identity,
  baseline: side(baseline),
  candidate: side(candidate),
});

/** Small independent reference matcher for differential parity checks. */
function referenceCaseParity(
  baseline: Pick<EvaluationReceipt, 'runId' | 'results'>,
  candidate: Pick<EvaluationReceipt, 'runId' | 'results'>,
): boolean {
  if (baseline.runId === candidate.runId || baseline.results.length !== candidate.results.length) {
    return false;
  }
  const baselineIds = new Set(baseline.results.map((entry) => entry.caseId));
  const candidateIds = new Set(candidate.results.map((entry) => entry.caseId));
  if (
    baselineIds.size !== baseline.results.length ||
    candidateIds.size !== candidate.results.length
  ) {
    return false;
  }
  return baseline.results.every((baselineCase) => {
    const matches = candidate.results.filter((entry) => entry.caseId === baselineCase.caseId);
    if (matches.length !== 1) return false;
    const candidateCase = matches[0]!;
    return (
      typeof baselineCase.caseDigest === 'string' &&
      SHA256.test(baselineCase.caseDigest) &&
      typeof baselineCase.headDigest === 'string' &&
      SHA256.test(baselineCase.headDigest) &&
      candidateCase.caseDigest === baselineCase.caseDigest &&
      candidateCase.headDigest === baselineCase.headDigest &&
      candidateCase.expectedFindings === baselineCase.expectedFindings &&
      candidateCase.clean === baselineCase.clean
    );
  });
}

function deterministicShuffle<T>(items: readonly T[], seed: number): T[] {
  const out = [...items];
  let state = seed >>> 0;
  for (let i = out.length - 1; i > 0; i--) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    const j = state % (i + 1);
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}

function makeCases(count: number): CaseResult[] {
  return Array.from({ length: count }, (_, i) =>
    makeCase(`case-${String(i).padStart(4, '0')}`, i % 3 === 0 ? 0 : 1, 0, 0),
  );
}

function countCandidateReads(
  baseline: Pick<EvaluationReceipt, 'runId' | 'results'>,
  candidate: Pick<EvaluationReceipt, 'runId' | 'results'>,
) {
  let reads = 0;
  const trackedResults = new Proxy(candidate.results, {
    get(target, prop, receiver) {
      if (typeof prop === 'string' && /^\d+$/.test(prop)) {
        reads++;
      }
      return Reflect.get(target, prop, receiver) as unknown;
    },
  });
  const matched = hasCaseParity(baseline, { runId: candidate.runId, results: trackedResults });
  return { matched, reads };
}

describe('receipt regression case index', () => {
  it('matches reversed and deterministically shuffled full 32-case corpora', () => {
    const cases = makeCases(32);
    const baseline = makeReceipt('1', cases);
    const reversedCandidate = makeReceipt('2', [...cases].reverse());
    const shuffledCandidate = makeReceipt('3', deterministicShuffle(cases, 42));
    const altOutputCandidate = makeReceipt(
      '4',
      deterministicShuffle(
        cases.map((entry) => ({ ...entry, resultDigest: hash(`alt:${entry.caseId}`) })),
        99,
      ),
    );

    const report = receiptRegressionReport(
      [
        pair('alt-output', baseline, altOutputCandidate),
        pair('reversed', baseline, reversedCandidate),
        pair('shuffled', baseline, shuffledCandidate),
      ],
      policy,
    );

    expect(report.comparisons.map(({ identity, status }) => [identity, status])).toEqual([
      ['alt-output', 'passed'],
      ['reversed', 'passed'],
      ['shuffled', 'passed'],
    ]);
    expect(report.status).toBe('passed');
    expect(referenceCaseParity(baseline, reversedCandidate)).toBe(true);
    expect(referenceCaseParity(baseline, shuffledCandidate)).toBe(true);
    expect(referenceCaseParity(baseline, altOutputCandidate)).toBe(true);
  });

  it('detects a late mismatch in each parity field and equal-length different members', () => {
    const cases = makeCases(32);
    const lastIndex = cases.length - 1;
    const lastCase = cases[lastIndex]!;
    const baseline = makeReceipt('1', cases);

    const replaceLast = (nextLast: CaseResult) => {
      const next = [...cases];
      next[lastIndex] = nextLast;
      return [...next].reverse();
    };

    const lateCaseDigest = makeReceipt(
      '2',
      replaceLast({ ...lastCase, caseDigest: hash('different-case-digest') }),
    );
    const lateHeadDigest = makeReceipt(
      '3',
      replaceLast({ ...lastCase, headDigest: hash('different-head-digest') }),
    );
    const lateExpectedFindings = makeReceipt(
      '4',
      replaceLast(makeCase(lastCase.caseId, lastCase.truePositives, lastCase.falsePositives, 1)),
    );
    const lateCleanFlag = makeReceipt('5', replaceLast(makeCase(lastCase.caseId, 0, 0, 0)));
    const differentMember = makeReceipt('6', replaceLast({ ...lastCase, caseId: 'case-9999' }));

    const entries = [
      pair('case-digest', baseline, lateCaseDigest),
      pair('clean-flag', baseline, lateCleanFlag),
      pair('different-member', baseline, differentMember),
      pair('expected-findings', baseline, lateExpectedFindings),
      pair('head-digest', baseline, lateHeadDigest),
    ];

    const report = receiptRegressionReport(entries, policy);
    for (const entry of entries) {
      expect(referenceCaseParity(entry.baseline.receipt, entry.candidate.receipt)).toBe(false);
    }
    expect(report.comparisons.map(({ identity, status }) => [identity, status])).toEqual([
      ['case-digest', 'not_comparable'],
      ['clean-flag', 'not_comparable'],
      ['different-member', 'not_comparable'],
      ['expected-findings', 'not_comparable'],
      ['head-digest', 'not_comparable'],
    ]);
    expect(report.status).toBe('not_comparable');
  });

  it('rejects duplicate case IDs in either baseline or candidate before comparison and in direct parity checks', () => {
    const duplicated = [makeCase('dup', 1, 0, 0), makeCase('dup', 1, 0, 0)];
    const valid = [makeCase('dup', 1, 0, 0), makeCase('other', 0, 0, 0)];
    const validBaseline = makeReceipt('1', valid);
    const validCandidate = makeReceipt('2', [...valid].reverse());
    const dupCandidate = makeRawReceipt('3', duplicated, validBaseline.outcome.metrics);
    const dupBaseline = makeRawReceipt('4', duplicated, validBaseline.outcome.metrics);

    expect(() =>
      receiptRegressionReport([pair('dup-candidate', validBaseline, dupCandidate)], policy),
    ).toThrow('Invalid receipt binding');
    expect(() =>
      receiptRegressionReport([pair('dup-baseline', dupBaseline, validCandidate)], policy),
    ).toThrow('Invalid receipt binding');

    expect(hasCaseParity(validBaseline, dupCandidate)).toBe(false);
    expect(hasCaseParity(dupBaseline, validCandidate)).toBe(false);
    expect(referenceCaseParity(validBaseline, dupCandidate)).toBe(false);
    expect(referenceCaseParity(dupBaseline, validCandidate)).toBe(false);
  });

  it('agrees with the independent reference matcher across mixed incomparable and regressed pairs', () => {
    const cases = makeCases(16);
    const baseline = makeReceipt('1', cases);
    const regressedCases = cases.map((entry, i) =>
      i < 6 && entry.expectedFindings > 0 ? makeCase(entry.caseId, 1, 1, 0) : entry,
    );
    const regressed = makeReceipt('2', [...regressedCases].reverse());
    const swappedMember = makeReceipt(
      '3',
      deterministicShuffle(
        cases.map((entry, i) => (i === 15 ? { ...entry, caseId: 'case-extra' } : entry)),
        7,
      ),
    );
    const sameRunReplay = baseline;
    const validPass = makeReceipt('4', deterministicShuffle(cases, 13));

    const roster = [
      pair('incomparable-member', baseline, swappedMember),
      pair('incomparable-replay', baseline, sameRunReplay),
      pair('pass', baseline, validPass),
      pair('regressed', baseline, regressed),
    ];

    const report = receiptRegressionReport(roster, policy);
    const byId = new Map(roster.map((entry) => [entry.identity, entry]));
    for (const comparison of report.comparisons) {
      const item = byId.get(comparison.identity)!;
      const expectedParity = referenceCaseParity(item.baseline.receipt, item.candidate.receipt);
      if (!expectedParity) {
        expect(comparison.status).toBe('not_comparable');
      }
    }
    expect(report.comparisons.map(({ identity, status }) => [identity, status])).toEqual([
      ['incomparable-member', 'not_comparable'],
      ['incomparable-replay', 'not_comparable'],
      ['pass', 'passed'],
      ['regressed', 'regressed'],
    ]);
    expect(report.status).toBe('regressed');
  });

  it('performs exactly one candidate element read per case on large reordered corpora', () => {
    for (const size of [64, 256, 1024]) {
      const cases = makeCases(size);
      const baseline = { runId: '00000000-0000-4000-8000-000000000001', results: cases };
      const reversed = {
        runId: '00000000-0000-4000-8000-000000000002',
        results: [...cases].reverse(),
      };
      const shuffled = {
        runId: '00000000-0000-4000-8000-000000000003',
        results: deterministicShuffle(cases, size),
      };

      const reversedRun = countCandidateReads(baseline, reversed);
      const shuffledRun = countCandidateReads(baseline, shuffled);

      expect(reversedRun).toEqual({ matched: true, reads: size });
      expect(shuffledRun).toEqual({ matched: true, reads: size });
    }
  });
});
