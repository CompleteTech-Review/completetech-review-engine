import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as ReviewModule from '@ctr/review';
import type * as CorpusModule from '../src/corpus.js';
import type * as ReadinessRuntimeModule from '../src/readiness-runtime.js';
import { EvaluationCorpusError } from '../src/corpus.js';
import { engineSmokeMain } from '../src/engine-smoke.js';

const mocks = vi.hoisted(() => ({
  loadEvaluationCorpus: vi.fn(),
  runMockReview: vi.fn(),
  evaluateReadinessCorpus: vi.fn(),
}));

const actuals = vi.hoisted(() => ({
  loadEvaluationCorpus: undefined as typeof CorpusModule.loadEvaluationCorpus | undefined,
  runMockReview: undefined as typeof ReviewModule.runMockReview | undefined,
  evaluateReadinessCorpus: undefined as
    typeof ReadinessRuntimeModule.evaluateReadinessCorpus | undefined,
}));

vi.mock('../src/corpus.js', async (importOriginal) => {
  const actual = await importOriginal<typeof CorpusModule>();
  actuals.loadEvaluationCorpus = actual.loadEvaluationCorpus;
  mocks.loadEvaluationCorpus.mockImplementation(actual.loadEvaluationCorpus);
  return {
    ...actual,
    loadEvaluationCorpus: (...args: Parameters<typeof actual.loadEvaluationCorpus>) =>
      mocks.loadEvaluationCorpus(...args),
  };
});

vi.mock('@ctr/review', async (importOriginal) => {
  const actual = await importOriginal<typeof ReviewModule>();
  actuals.runMockReview = actual.runMockReview;
  mocks.runMockReview.mockImplementation(actual.runMockReview);
  return {
    ...actual,
    runMockReview: (...args: Parameters<typeof actual.runMockReview>) =>
      mocks.runMockReview(...args),
  };
});

vi.mock('../src/readiness-runtime.js', async (importOriginal) => {
  const actual = await importOriginal<typeof ReadinessRuntimeModule>();
  actuals.evaluateReadinessCorpus = actual.evaluateReadinessCorpus;
  mocks.evaluateReadinessCorpus.mockImplementation(actual.evaluateReadinessCorpus);
  return {
    ...actual,
    evaluateReadinessCorpus: (...args: Parameters<typeof actual.evaluateReadinessCorpus>) =>
      mocks.evaluateReadinessCorpus(...args),
  };
});

const VALID_BUDGET_ARG = '--budget-ms=30000';
const PARTIAL_SCORE_KEYS = [
  'quality',
  'metrics',
  'behavioral',
  'markdown',
  'readiness',
  'elapsedMs',
  'falseNegatives',
  'truePositives',
] as const;

function restoreDefaults(): void {
  mocks.loadEvaluationCorpus.mockReset();
  mocks.runMockReview.mockReset();
  mocks.evaluateReadinessCorpus.mockReset();
  mocks.loadEvaluationCorpus.mockImplementation(actuals.loadEvaluationCorpus!);
  mocks.runMockReview.mockImplementation(actuals.runMockReview!);
  mocks.evaluateReadinessCorpus.mockImplementation(actuals.evaluateReadinessCorpus!);
}

async function runCli(): Promise<{ exitCode: number; chunks: string[] }> {
  const chunks: string[] = [];
  const exitCode = await engineSmokeMain([VALID_BUDGET_ARG], (text) => {
    chunks.push(text);
  });
  return { exitCode, chunks };
}

function expectFailureDocument(
  result: { exitCode: number; chunks: string[] },
  expectedReason: string,
  forbiddenText: readonly string[] = [],
): void {
  expect(result.exitCode).toBe(1);
  expect(result.chunks).toHaveLength(1);
  const raw = result.chunks[0]!;
  expect(raw.endsWith('\n')).toBe(true);
  const parsed: unknown = JSON.parse(raw);
  expect(parsed).toEqual({
    profile: 'offline-engine-smoke-v1',
    status: 'failed',
    error: expectedReason,
  });
  for (const key of PARTIAL_SCORE_KEYS) {
    expect(parsed).not.toHaveProperty(key);
    expect(raw).not.toContain(`"${key}"`);
  }
  for (const text of forbiddenText) {
    expect(raw).not.toContain(text);
  }
}

function expectCleanSuccess(result: { exitCode: number; chunks: string[] }): void {
  expect(result.exitCode).toBe(0);
  expect(result.chunks).toHaveLength(1);
  const raw = result.chunks[0]!;
  const parsed = JSON.parse(raw) as Record<string, unknown>;
  expect(parsed).toMatchObject({
    profile: 'offline-engine-smoke-v1',
    behavioral: { cases: { executed: 1, total: 1 } },
    markdown: { cases: { executed: 1, total: 1 } },
    quality: {
      cases: { executed: 2, total: 2 },
      metricAvailability: 'available',
    },
    readiness: { executed: 10, total: 10, mismatches: 0 },
    budgetMs: 30_000,
  });
  expect(parsed).not.toHaveProperty('status');
  expect(parsed).not.toHaveProperty('error');
}

describe('offline engine smoke failure paths', () => {
  beforeEach(() => {
    restoreDefaults();
  });

  afterEach(() => {
    restoreDefaults();
  });

  it('reports execution_failure for a missing quality corpus without leaking error details', async () => {
    mocks.loadEvaluationCorpus.mockRejectedValueOnce(new EvaluationCorpusError('unavailable'));

    const failed = await runCli();
    expectFailureDocument(failed, 'execution_failure', [
      'unavailable',
      'Evaluation corpus unavailable',
    ]);
    expect(mocks.runMockReview).not.toHaveBeenCalled();
    expect(mocks.evaluateReadinessCorpus).not.toHaveBeenCalled();

    restoreDefaults();
    expectCleanSuccess(await runCli());
  }, 30_000);

  it('reports unexecuted_cases when a quality corpus is empty', async () => {
    mocks.loadEvaluationCorpus.mockImplementationOnce(async (...args) => {
      const corpus = await actuals.loadEvaluationCorpus!(
        ...(args as Parameters<typeof CorpusModule.loadEvaluationCorpus>),
      );
      return { ...corpus, cases: [] };
    });

    const failed = await runCli();
    expectFailureDocument(failed, 'unexecuted_cases');
    expect(mocks.loadEvaluationCorpus).toHaveBeenCalledTimes(2);
    expect(mocks.evaluateReadinessCorpus).toHaveBeenCalledTimes(1);

    restoreDefaults();
    expectCleanSuccess(await runCli());
  }, 30_000);

  it('reports execution_failure when mock review throws after one successful case', async () => {
    const rawDetail = 'raw-mock-review-secret-after-case-1';
    let reviewCalls = 0;
    mocks.runMockReview.mockImplementation(async (...args) => {
      reviewCalls++;
      if (reviewCalls === 1) {
        return actuals.runMockReview!(...(args as Parameters<typeof ReviewModule.runMockReview>));
      }
      throw new Error(rawDetail);
    });

    const failed = await runCli();
    expectFailureDocument(failed, 'execution_failure', [rawDetail]);
    expect(reviewCalls).toBe(2);
    expect(mocks.evaluateReadinessCorpus).not.toHaveBeenCalled();

    restoreDefaults();
    expectCleanSuccess(await runCli());
  }, 30_000);

  it('reports unexecuted_cases when readiness returns fewer cases than totalCases', async () => {
    mocks.evaluateReadinessCorpus.mockImplementationOnce(async (path: string) => {
      const report = await actuals.evaluateReadinessCorpus!(path);
      return {
        ...report,
        cases: report.cases.slice(0, report.cases.length - 1),
      };
    });

    const failed = await runCli();
    expectFailureDocument(failed, 'unexecuted_cases');

    restoreDefaults();
    expectCleanSuccess(await runCli());
  }, 30_000);

  it('reports policy_mismatch when readiness policyFloor fails despite matched cases', async () => {
    mocks.evaluateReadinessCorpus.mockImplementationOnce(async (path: string) => {
      const report = await actuals.evaluateReadinessCorpus!(path);
      expect(report.cases.every((item) => item.policyTestcaseStatus === 'matched')).toBe(true);
      return {
        ...report,
        policyFloor: { ...report.policyFloor, status: 'failed' },
      };
    });

    const failed = await runCli();
    expectFailureDocument(failed, 'policy_mismatch');

    restoreDefaults();
    expectCleanSuccess(await runCli());
  }, 30_000);

  it('reports policy_mismatch when an individual readiness case mismatches despite passed floor', async () => {
    mocks.evaluateReadinessCorpus.mockImplementationOnce(async (path: string) => {
      const report = await actuals.evaluateReadinessCorpus!(path);
      return {
        ...report,
        policyFloor: { ...report.policyFloor, status: 'passed' },
        cases: report.cases.map((item, index) =>
          index === 0 ? { ...item, policyTestcaseStatus: 'mismatched' } : item,
        ),
      };
    });

    const failed = await runCli();
    expectFailureDocument(failed, 'policy_mismatch');

    restoreDefaults();
    expectCleanSuccess(await runCli());
  }, 30_000);
});
