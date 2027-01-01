import { describe, expect, it, vi } from 'vitest';
import {
  evaluationDocumentDigest,
  type EvaluationConfiguration,
  type EvaluationReceipt,
} from '@ctr/db';
import { aggregateEvaluationScores } from '../src/scoring.js';
import { storedSuiteReadback } from '../src/stored-suite-readback.js';
import type { ExpectedSuiteRun } from '../src/full-suite-results.js';

type Config = Extract<EvaluationConfiguration, { mode: 'recorded-reference-v1' }>;
const hash = (value: string) => evaluationDocumentDigest(value);
const configuration: Config = {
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
const result = {
  caseId: 'recorded-case',
  caseDigest: hash('case'),
  headDigest: hash('head'),
  resultDigest: hash('result'),
  status: 'completed' as const,
  truePositives: 1,
  falsePositives: 0,
  falseNegatives: 0,
  blockingTruePositives: 1,
  blockingFalsePositives: 0,
  expectedFindings: 1,
  actualFindings: 1,
  clean: false,
  falseBlock: false,
  inlineComments: 1,
  elapsedMs: 10,
  inputTokens: 2,
  outputTokens: 3,
};
function recordedReceipt(
  id: string,
  status: 'completed' | 'failed' = 'completed',
): EvaluationReceipt {
  const results = [result];
  const outcome = {
    status,
    metrics: status === 'completed' ? aggregateEvaluationScores(results) : null,
  };
  return {
    runId: `10000000-0000-4000-8000-${id.padStart(12, '0')}`,
    corpusDigest: hash(`corpus-${id}`),
    configurationDigest: evaluationDocumentDigest(configuration),
    configuration,
    runtimeProvenance: {
      runnerVersion: 'ctr-eval/recorded-reference-v1',
      nodeVersion: 'v24',
      executableDigest: hash('runner'),
    },
    baselineRunId: null,
    epoch: '1',
    outcome,
    results,
    evidenceDigest: evaluationDocumentDigest({ outcome, results }),
    replayed: true,
  };
}
const expected = (corpus: string): ExpectedSuiteRun => ({
  corpusDigest: hash(corpus),
  configuration,
});
const tenantId = '20000000-0000-4000-8000-000000000001';

describe('stored suite readback', () => {
  it('reads a bounded tenant roster and reports terminal, absent and still-running entries against independent slots', async () => {
    const a = recordedReceipt('1');
    const failed = recordedReceipt('2', 'failed');
    const read = vi.fn(async ({ runId }: { tenantId: string; runId: string }) => {
      if (runId === a.runId) return a;
      if (runId === failed.runId) return failed;
      return undefined;
    });
    const response = await storedSuiteReadback({
      tenantId,
      runKind: 'nightly',
      expected: [expected('corpus-1'), expected('corpus-2'), expected('not-in-roster')],
      runs: [
        { runId: a.runId, configuration },
        { runId: failed.runId, configuration },
        { runId: '10000000-0000-4000-8000-000000000003', configuration },
      ],
      read,
      notifier: { notifyFailure: async () => undefined },
    });
    expect(read.mock.calls.map(([request]) => request)).toEqual([
      { tenantId, runId: a.runId },
      { tenantId, runId: failed.runId },
      { tenantId, runId: '10000000-0000-4000-8000-000000000003' },
    ]);
    expect(response.report).toMatchObject({
      status: 'partial',
      expectedRuns: 3,
      completedRuns: 1,
      missing: [
        {
          corpusDigest: hash('not-in-roster'),
          configurationDigest: evaluationDocumentDigest(configuration),
        },
      ],
      unfinished: [{ runId: failed.runId, status: 'failed' }],
    });
  });

  it('keeps results and notification identity stable when roster and expected inputs are reordered', async () => {
    const a = recordedReceipt('4');
    const b = recordedReceipt('5');
    const runs = [a, b].map((receipt) => ({ runId: receipt.runId, configuration }));
    const call = (reverse: boolean) =>
      storedSuiteReadback({
        tenantId,
        runKind: 'pre-release',
        expected: (reverse ? ['corpus-5', 'corpus-4'] : ['corpus-4', 'corpus-5']).map(expected),
        runs: reverse ? [...runs].reverse() : runs,
        read: async ({ runId }) => [a, b].find((receipt) => receipt.runId === runId),
        notifier: { notifyFailure: async () => undefined },
      });
    const left = await call(false);
    const right = await call(true);
    expect(left.report).toEqual(right.report);
    expect(left.report.status).toBe('complete');
  });

  it('rejects a store response with the wrong run identity before reporting', async () => {
    const run = recordedReceipt('6');
    await expect(
      storedSuiteReadback({
        tenantId,
        runKind: 'nightly',
        expected: [expected('corpus-6')],
        runs: [{ runId: run.runId, configuration }],
        read: async () => recordedReceipt('7'),
        notifier: { notifyFailure: async () => undefined },
      }),
    ).rejects.toThrow('different run ID');
  });

  it('propagates failed reads instead of treating them as missing and never notifies', async () => {
    const run = recordedReceipt('8');
    const notifyFailure = vi.fn(async () => undefined);
    await expect(
      storedSuiteReadback({
        tenantId,
        runKind: 'nightly',
        expected: [expected('corpus-8')],
        runs: [{ runId: run.runId, configuration }],
        read: async () => {
          throw new Error('store unavailable');
        },
        notifier: { notifyFailure },
      }),
    ).rejects.toThrow('store unavailable');
    expect(notifyFailure).not.toHaveBeenCalled();
  });

  it('preserves replay handling and returns a failed notifier separately from a partial report', async () => {
    const run = recordedReceipt('9');
    const response = await storedSuiteReadback({
      tenantId,
      runKind: 'nightly',
      expected: [expected('corpus-9'), expected('still-expected')],
      runs: [{ runId: run.runId, configuration }],
      read: async () => run,
      notifier: {
        notifyFailure: async () => {
          throw new Error('offline');
        },
      },
    });
    expect(response.report.status).toBe('partial');
    expect(response.report.completedRuns).toBe(1);
    expect(response.report.missing).toHaveLength(1);
    expect(response.notification).toBe('failed');
  });
});
