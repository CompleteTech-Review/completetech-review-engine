import { describe, expect, it } from 'vitest';
import {
  evaluationDocumentDigest,
  type EvaluationCaseResult,
  type EvaluationConfiguration,
  type EvaluationReceipt,
} from '@ctr/db';
import { aggregateEvaluationScores } from '../src/scoring.js';
import { fullSuiteResults, type ExpectedSuiteRun } from '../src/full-suite-results.js';

type RecordedConfiguration = Extract<EvaluationConfiguration, { mode: 'recorded-reference-v1' }>;
const hash = (value: string) => evaluationDocumentDigest(value);
const config: RecordedConfiguration = {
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
const row: EvaluationCaseResult = {
  caseId: 'case-a',
  caseDigest: hash('case-a'),
  headDigest: hash('head'),
  resultDigest: hash('result'),
  status: 'completed',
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
  elapsedMs: 12,
  inputTokens: 3,
  outputTokens: 2,
};
function receipt(
  id: string,
  corpus = hash('corpus'),
  configuration = config,
  completed = true,
  results = [row],
): EvaluationReceipt {
  const outcome = {
    status: completed ? ('completed' as const) : ('failed' as const),
    metrics: completed ? aggregateEvaluationScores(results) : null,
  };
  return {
    runId: `00000000-0000-4000-8000-${id.padStart(12, '0')}`,
    corpusDigest: corpus,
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
    replayed: false,
  };
}
const input = (value: EvaluationReceipt) => ({
  receipt: value,
  configuration: value.configuration as RecordedConfiguration,
});
const expected = (corpus = hash('corpus'), configuration = config): ExpectedSuiteRun => ({
  corpusDigest: corpus,
  configuration,
});

describe('full suite results', () => {
  it('reports complete expected matrices with bounded grouped quality metrics', async () => {
    const first = expected();
    const secondConfig = { ...config, preset: 'strict' };
    const second = expected(hash('corpus-2'), secondConfig);
    const result = await fullSuiteResults({
      runKind: 'nightly',
      expected: [first, second],
      receipts: [input(receipt('1')), input(receipt('2', second.corpusDigest, secondConfig))],
      notifier: {
        notifyFailure: async () => {
          throw new Error('must not notify');
        },
      },
    });
    expect(result.notification).toBe('not-needed');
    expect(result.report).toMatchObject({
      status: 'complete',
      expectedRuns: 2,
      completedRuns: 2,
      groups: [
        { completedCases: 1, metrics: { precision: 1 } },
        { completedCases: 1, metrics: { precision: 1 } },
      ],
    });
    expect(result.report.groups[0]).not.toHaveProperty('configuration');
  });

  it('detects missing, duplicate, unexpected and unfinished slots without claiming completion', async () => {
    const otherCorpus = hash('unexpected');
    const expectedSlots = [expected(), expected(hash('missing')), expected(hash('unfinished'))];
    const calls: string[] = [];
    const response = await fullSuiteResults({
      runKind: 'pre-release',
      expected: expectedSlots,
      receipts: [
        input(receipt('1')),
        input(receipt('2')),
        input(receipt('3', hash('unfinished'), config, false)),
        input(receipt('4', otherCorpus)),
      ],
      notifier: {
        notifyFailure: async ({ runIdentity, runKind }) => {
          calls.push(`${runKind}:${runIdentity}`);
        },
      },
    });
    expect(response.report.status).toBe('partial');
    expect(response.report.missing).toHaveLength(1);
    expect(response.report.duplicate).toHaveLength(1);
    expect(response.report.unexpected).toHaveLength(1);
    expect(response.report.unfinished).toHaveLength(1);
    expect(response.report.completedRuns).toBe(0);
    expect(response.notification).toBe('sent');
    expect(calls).toEqual([`pre-release:${response.report.runIdentity}`]);
  });

  it('tracks unfinished expected runs and keeps notification failure separate from evaluation status', async () => {
    const failedRun = receipt('8', hash('corpus'), config, false);
    const notify = async () => {
      throw new Error('offline sink');
    };
    const response = await fullSuiteResults({
      runKind: 'nightly',
      expected: [expected()],
      receipts: [input(failedRun)],
      notifier: { notifyFailure: notify },
    });
    expect(response).toMatchObject({
      notification: 'failed',
      report: {
        status: 'partial',
        completedRuns: 0,
        unfinished: [{ runId: failedRun.runId, status: 'failed' }],
        groups: [],
      },
    });
  });

  it('handles empty expected and receipt input as incomplete and reports delivery', async () => {
    const response = await fullSuiteResults({
      runKind: 'nightly',
      expected: [],
      receipts: [],
      notifier: { notifyFailure: async () => undefined },
    });
    expect(response).toMatchObject({
      notification: 'sent',
      report: { status: 'partial', expectedRuns: 0, completedRuns: 0, groups: [] },
    });
  });

  it('counts an unexpected receipt replay once when the expected matrix is empty', async () => {
    const run = receipt('11', hash('outside-matrix'));
    const replay = { ...run, replayed: true };
    const response = await fullSuiteResults({
      runKind: 'nightly',
      expected: [],
      receipts: [input(run), input(replay)],
      notifier: { notifyFailure: async () => undefined },
    });
    expect(response.report.unexpected).toEqual([
      {
        runId: run.runId,
        corpusDigest: run.corpusDigest,
        configurationDigest: run.configurationDigest,
      },
    ]);
  });

  it('keeps unavailable quality ratios null in the bounded summary', async () => {
    const cleanCase: EvaluationCaseResult = {
      ...row,
      caseId: 'clean',
      caseDigest: hash('clean'),
      resultDigest: hash('clean-result'),
      truePositives: 0,
      falsePositives: 0,
      falseNegatives: 0,
      blockingTruePositives: 0,
      blockingFalsePositives: 0,
      expectedFindings: 0,
      actualFindings: 0,
      clean: true,
      inlineComments: 0,
    };
    const response = await fullSuiteResults({
      runKind: 'nightly',
      expected: [expected()],
      receipts: [input(receipt('10', hash('corpus'), config, true, [cleanCase]))],
      notifier: { notifyFailure: async () => undefined },
    });
    expect(response.report.groups[0]?.metrics).toMatchObject({
      precision: null,
      recall: null,
      blockingPrecision: null,
      falseBlockRate: 0,
    });
  });

  it('keeps run kind in retry identity, deduplicates replay records, and rejects conflicting receipts', async () => {
    const run = receipt('9');
    const replay = { ...run, replayed: true };
    const deliver = { notifyFailure: async () => undefined };
    const nightly = await fullSuiteResults({
      runKind: 'nightly',
      expected: [expected()],
      receipts: [input(run), input(replay)],
      notifier: deliver,
    });
    const release = await fullSuiteResults({
      runKind: 'pre-release',
      expected: [expected()],
      receipts: [input(run)],
      notifier: deliver,
    });
    expect(nightly.report.status).toBe('complete');
    expect(nightly.report.runIdentity).not.toBe(release.report.runIdentity);
    await expect(
      fullSuiteResults({
        runKind: 'nightly',
        expected: [expected()],
        receipts: [input(run), input(receipt('9', hash('other')))],
        notifier: deliver,
      }),
    ).rejects.toThrow();
  });
});
