import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import {
  evaluationDocumentDigest,
  type EvaluationCaseResult,
  type EvaluationReceipt,
} from '@ctr/db';
import { describe, expect, it } from 'vitest';
import { fullSuiteResults, type ExpectedSuiteRun } from '../src/full-suite-results.js';
import type { GroupedReceiptInput } from '../src/grouped-receipt-report.js';
import { aggregateEvaluationScores } from '../src/scoring.js';

const digest = (value: string) => evaluationDocumentDigest(value);
const configuration = (preset: string, model = 'model') => ({
  mode: 'recorded-reference-v1' as const,
  agent: 'reviewer',
  agentVersion: '1',
  preset,
  presetVersion: '1',
  model,
  modelVersion: '1',
  perCaseTimeoutMs: 1000,
  totalTimeoutMs: 5000,
});
const standard = configuration('standard');
const strict = configuration('strict');
const alternate = configuration('standard', 'model-b');
const expected = (corpus: string, config: typeof standard): ExpectedSuiteRun => ({
  corpusDigest: digest(corpus),
  configuration: config,
});

function result(caseId: string, clean = false): EvaluationCaseResult {
  return {
    caseId,
    caseDigest: digest(`${caseId}-case`),
    headDigest: digest(`${caseId}-head`),
    resultDigest: digest(`${caseId}-result`),
    status: 'completed',
    truePositives: clean ? 0 : 1,
    falsePositives: 0,
    falseNegatives: clean ? 0 : 1,
    blockingTruePositives: clean ? 0 : 1,
    blockingFalsePositives: 0,
    expectedFindings: clean ? 0 : 2,
    actualFindings: clean ? 0 : 1,
    clean,
    falseBlock: false,
    inlineComments: 0,
    elapsedMs: 12,
    inputTokens: 3,
    outputTokens: 2,
  };
}

function receipt(
  id: string,
  corpus: string,
  config: typeof standard,
  rows: EvaluationCaseResult[],
  state: 'completed' | 'failed' = 'completed',
): EvaluationReceipt {
  const outcome = {
    status: state,
    metrics: state === 'completed' ? aggregateEvaluationScores(rows) : null,
  } as const;
  return {
    runId: `00000000-0000-4000-8000-${id.padStart(12, '0')}`,
    corpusDigest: digest(corpus),
    configurationDigest: evaluationDocumentDigest(config),
    configuration: config,
    runtimeProvenance: {
      runnerVersion: 'ctr-eval/recorded-reference-v1',
      nodeVersion: 'v24',
      executableDigest: digest('runner'),
    },
    baselineRunId: null,
    epoch: '1',
    outcome,
    results: rows,
    evidenceDigest: evaluationDocumentDigest({ outcome, results: rows }),
    replayed: false,
  } as EvaluationReceipt;
}

const input = (value: EvaluationReceipt): GroupedReceiptInput => ({
  receipt: value,
  configuration: value.configuration as typeof standard,
});
const fixturePath = fileURLToPath(
  new URL(
    '../../../fixtures/evaluation/suite-dashboard-contract-v1/deliveries.json',
    import.meta.url,
  ),
);

describe('suite dashboard delivery contract', () => {
  it('generates the shared pre-release and partial nightly deliveries', async () => {
    const standardSlot = expected('corpus-a', standard);
    const strictSlot = expected('corpus-a', strict);
    const modelSlot = expected('corpus-a', alternate);
    const nightly = await fullSuiteResults({
      runKind: 'nightly',
      expected: [standardSlot, strictSlot, expected('corpus-b', standard)],
      receipts: [
        input(receipt('1', 'corpus-a', standard, [result('nightly-clean', true)])),
        input(receipt('2', 'corpus-a', strict, [result('nightly-duplicate')])),
        input(receipt('3', 'corpus-a', strict, [result('nightly-failed')], 'failed')),
      ],
      notifier: {
        notifyFailure: async () => {
          throw new Error('offline notification');
        },
      },
    });
    const preRelease = await fullSuiteResults({
      runKind: 'pre-release',
      expected: [standardSlot, modelSlot],
      receipts: [
        input(receipt('4', 'corpus-a', standard, [result('release-clean', true)])),
        input(receipt('5', 'corpus-a', alternate, [result('release-findings')])),
      ],
      notifier: {
        notifyFailure: async () => {
          throw new Error('must not notify');
        },
      },
    });
    const deliveries = [nightly, preRelease];
    if (process.env.UPDATE_SUITE_DASHBOARD_FIXTURE === '1') {
      await writeFile(fixturePath, `${JSON.stringify(deliveries, null, 2)}\n`);
    }
    const fixture = JSON.parse(await readFile(fixturePath, 'utf8')) as unknown;
    expect(deliveries).toEqual(fixture);
    expect(nightly).toMatchObject({
      notification: 'failed',
      report: {
        status: 'partial',
        completedRuns: 1,
        duplicate: [{ runIds: expect.any(Array) }],
        unfinished: [{ status: 'failed' }],
      },
    });
    expect(preRelease).toMatchObject({
      notification: 'not-needed',
      report: { status: 'complete' },
    });
  });
});
