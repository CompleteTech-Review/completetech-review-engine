import { describe, expect, it } from 'vitest';
import {
  evaluationDocumentDigest,
  type EvaluationCaseResult,
  type EvaluationConfiguration,
  type EvaluationReceipt,
} from '@ctr/db';
import { aggregateEvaluationScores } from '../src/scoring.js';
import {
  fullSuiteResults,
  type ExpectedSuiteRun,
  type OwnerFailureNotification,
} from '../src/full-suite-results.js';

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
function receipt(id: string, corpus: string, completed: boolean): EvaluationReceipt {
  const results = [row];
  const outcome = {
    status: completed ? ('completed' as const) : ('failed' as const),
    metrics: completed ? aggregateEvaluationScores(results) : null,
  };
  return {
    runId: `00000000-0000-4000-8000-${id.padStart(12, '0')}`,
    corpusDigest: corpus,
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
    results,
    evidenceDigest: evaluationDocumentDigest({ outcome, results }),
    replayed: false,
  };
}
const input = (value: EvaluationReceipt) => ({
  receipt: value,
  configuration: value.configuration as RecordedConfiguration,
});
const expected = (corpus: string): ExpectedSuiteRun => ({
  corpusDigest: corpus,
  configuration: config,
});

function corrupt(notification: OwnerFailureNotification): void {
  const report = notification.report;
  Reflect.set(report, 'runIdentity', 'mutated identity');
  Reflect.set(report, 'status', 'complete');
  report.missing.splice(0, report.missing.length);
  report.duplicate[0]!.runIds.push('mutated run');
  report.unexpected[0]!.runId = 'mutated unexpected run';
  report.unfinished[0]!.status = 'completed';
  report.groups[0]!.metrics!.precision = 0;
  report.groups[0]!.configurationDigests.push(hash('mutated configuration'));
}

describe('full suite notifier isolation', () => {
  it.each(['resolve', 'reject'] as const)(
    'keeps the returned partial report authoritative when delivery %ss and after the call returns',
    async (delivery) => {
      const completedCorpus = hash('completed');
      const duplicateCorpus = hash('duplicate');
      const unfinishedCorpus = hash('unfinished');
      const unexpectedCorpus = hash('unexpected');
      const matrix = [
        expected(completedCorpus),
        expected(hash('missing')),
        expected(duplicateCorpus),
        expected(unfinishedCorpus),
      ];
      const receipts = [
        input(receipt('1', completedCorpus, true)),
        input(receipt('2', duplicateCorpus, true)),
        input(receipt('3', duplicateCorpus, true)),
        input(receipt('4', unfinishedCorpus, false)),
        input(receipt('5', unexpectedCorpus, true)),
      ];
      const pristine = await fullSuiteResults({
        runKind: 'nightly',
        expected: matrix,
        receipts,
        notifier: { notifyFailure: async () => undefined },
      });
      let retained: OwnerFailureNotification | undefined;
      const actual = await fullSuiteResults({
        runKind: 'nightly',
        expected: matrix,
        receipts,
        notifier: {
          notifyFailure: async (notification) => {
            retained = notification;
            corrupt(notification);
            if (delivery === 'reject') throw new Error('delivery failed');
          },
        },
      });

      expect(pristine.notification).toBe('sent');
      expect(actual.notification).toBe(delivery === 'resolve' ? 'sent' : 'failed');
      expect(actual.report).toEqual(pristine.report);
      expect(actual.report).toMatchObject({
        status: 'partial',
        completedRuns: 1,
        missing: [{ corpusDigest: hash('missing') }],
        duplicate: [
          {
            runIds: [
              receipt('2', duplicateCorpus, true).runId,
              receipt('3', duplicateCorpus, true).runId,
            ],
          },
        ],
        unfinished: [{ status: 'failed' }],
        groups: [{ metrics: { precision: 1 } }],
      });
      expect(retained?.runIdentity).toBe(pristine.report.runIdentity);
      expect(retained?.report).not.toBe(actual.report);

      if (!retained) throw new Error('Notifier was not called');
      corrupt(retained);
      expect(actual.report).toEqual(pristine.report);
      const retry = await fullSuiteResults({
        runKind: 'nightly',
        expected: matrix,
        receipts,
        notifier: { notifyFailure: async () => undefined },
      });
      expect(retry.report.runIdentity).toBe(actual.report.runIdentity);
    },
  );
});
