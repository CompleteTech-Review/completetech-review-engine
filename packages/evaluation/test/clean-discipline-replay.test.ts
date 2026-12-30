import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  evaluationDocumentDigest,
  type EvaluationConfiguration,
  type EvaluationReceipt,
} from '@ctr/db';
import { composeConsolidatedReview, renderDryRunPayload, runMockReview } from '@ctr/review';
import { evaluationHeadSha, type LoadedEvaluationCase } from '../src/corpus.js';
import { disciplineReceipts } from '../src/discipline-receipts.js';
import { replayRecordedEvaluation } from '../src/recorded-replay.js';
import type { RecordedEvaluationOutput } from '../src/recorded-replay.js';
import { aggregateEvaluationScores } from '../src/scoring.js';

type RecordedConfiguration = Extract<EvaluationConfiguration, { mode: 'recorded-reference-v1' }>;

const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const configuration: RecordedConfiguration = {
  mode: 'recorded-reference-v1',
  agent: 'mock-reviewer',
  agentVersion: '1.0.0',
  preset: 'm1-synthetic',
  presetVersion: '1',
  model: 'ctr-mock',
  modelVersion: '1',
  perCaseTimeoutMs: 1000,
  totalTimeoutMs: 10000,
};

const fixtureInventory = [
  {
    id: 'threat-clean',
    discipline: 'ThreatSentinel',
    path: 'src/threat.tsx',
    content: 'export const safe = 1;',
  },
  {
    id: 'supply-clean',
    discipline: 'SupplyShield',
    path: 'src/supply.tsx',
    content: 'export const safe = 2;',
  },
  {
    id: 'pipeline-clean',
    discipline: 'PipelineGuard',
    path: 'src/pipeline.tsx',
    content: 'export const safe = 3;',
  },
  {
    id: 'test-clean',
    discipline: 'TestPilot',
    path: 'src/test.tsx',
    content: 'export const safe = 4;',
  },
  {
    id: 'shipready-clean',
    discipline: 'ShipReady',
    path: 'src/shipready.tsx',
    content: 'export const safe = 5;',
  },
  {
    id: 'supply-advisory',
    discipline: 'SupplyShield',
    path: 'src/plain.ts',
    content: 'export const safe = 6;',
  },
  {
    id: 'pipeline-block',
    discipline: 'PipelineGuard',
    path: 'src/blocker.tsx',
    content: 'eval(input);',
  },
] as const;

const cases: LoadedEvaluationCase[] = fixtureInventory.map(({ id, path, content }) => ({
  id,
  caseDigest: hash(`case:${id}`),
  baseDigest: hash(`base:${id}`),
  headDigest: hash(`head:${id}`),
  diffDigest: hash(`diff:${id}`),
  repository: 'synthetic/synthetic-review-example',
  path,
  headContent: content,
  expected: [],
}));
const corpus = {
  id: 'm1-clean-discipline-synthetic',
  revision: 'v1',
  cases,
  provenance: {
    id: 'm1-clean-discipline-synthetic',
    revision: 'v1',
    format: 'companion-v1+exact-matchers/v1' as const,
    manifestDigest: hash('m1-clean-discipline-synthetic:v1'),
    cases: cases.map(({ id, caseDigest, baseDigest, headDigest, diffDigest, expected }) => ({
      id,
      caseDigest,
      baseDigest,
      headDigest,
      diffDigest,
      expectedFindings: expected.length,
    })),
  },
};
const corpusDigest = evaluationDocumentDigest(corpus.provenance);
const assignments = fixtureInventory.map(({ id, discipline }) => ({ caseId: id, discipline }));

async function buildRecords(): Promise<RecordedEvaluationOutput[]> {
  const records: RecordedEvaluationOutput[] = [];
  for (const item of cases) {
    const result = await runMockReview({
      tenantId: '00000000-0000-4000-8000-000000000001',
      repository: item.repository,
      pullRequestNumber: 1,
      headSha: evaluationHeadSha(item.headDigest),
      files: [{ path: item.path, content: item.headContent }],
    });
    records.push({
      caseId: item.id,
      caseDigest: item.caseDigest,
      headDigest: item.headDigest,
      corpusDigest,
      configurationDigest: evaluationDocumentDigest(configuration),
      result,
      publication:
        item.id === 'pipeline-block'
          ? renderDryRunPayload(result)
          : composeConsolidatedReview(result),
      elapsedMs: 1,
    });
  }
  return records;
}

function makeReceipt(
  runId: string,
  results: ReturnType<typeof replayRecordedEvaluation>['results'],
  outcome: EvaluationReceipt['outcome'],
): EvaluationReceipt {
  const ordered = [...results].sort((a, b) => a.caseId.localeCompare(b.caseId));
  return {
    runId,
    corpusDigest,
    configurationDigest: evaluationDocumentDigest(configuration),
    configuration,
    runtimeProvenance: {
      runnerVersion: 'ctr-eval/recorded-reference-v1',
      nodeVersion: 'v24',
      executableDigest: hash('synthetic-m1-replay'),
    },
    baselineRunId: null,
    epoch: '1',
    outcome,
    results: ordered,
    evidenceDigest: evaluationDocumentDigest({ outcome, results: ordered }),
    replayed: false,
  };
}

describe('clean M1 discipline replay receipts', () => {
  it('measures hand-counted clean denominators, isolates disciplines, deduplicates replay, and separates failure', async () => {
    const records = await buildRecords();
    const replay = replayRecordedEvaluation(corpus, configuration, records);
    expect(replay.outcome.status).toBe('completed');

    const scored = new Map(replay.results.map((result) => [result.caseId, result]));
    expect(scored.get('threat-clean')).toMatchObject({
      clean: true,
      falseBlock: false,
      falsePositives: 0,
    });
    expect(scored.get('supply-advisory')).toMatchObject({
      clean: true,
      falseBlock: false,
      falsePositives: 1,
    });
    expect(scored.get('pipeline-block')).toMatchObject({
      clean: true,
      falseBlock: true,
      blockingFalsePositives: 1,
    });

    const receipt = makeReceipt(
      '10000000-0000-4000-8000-000000000101',
      replay.results,
      replay.outcome,
    );
    const failedOutcome = { status: 'failed', metrics: null } as const;
    const failedReceipt = makeReceipt(
      '10000000-0000-4000-8000-000000000102',
      replay.results,
      failedOutcome,
    );
    const report = disciplineReceipts({
      corpus: { id: corpus.id, revision: corpus.revision, digest: corpusDigest },
      assignments,
      runs: [
        { receipt, configuration },
        { receipt: { ...receipt, replayed: true }, configuration },
        { receipt: failedReceipt, configuration },
      ],
    });

    expect(
      report.rows.map(({ discipline, cleanCases, falseBlocks, falseBlockRate }) => [
        discipline,
        cleanCases,
        falseBlocks,
        falseBlockRate,
      ]),
    ).toEqual([
      ['PipelineGuard', 2, 1, 0.5],
      ['ShipReady', 1, 0, 0],
      ['SupplyShield', 2, 0, 0],
      ['TestPilot', 1, 0, 0],
      ['ThreatSentinel', 1, 0, 0],
    ]);
    expect(report.rows).toHaveLength(5);
    expect(report.incompleteRuns).toEqual([
      { runId: failedReceipt.runId, status: 'failed', configuration },
    ]);
    expect(aggregateEvaluationScores(replay.results).cleanCases).toBe(7);
  });
});
