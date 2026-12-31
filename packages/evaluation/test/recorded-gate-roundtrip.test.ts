import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import type * as DB from '@ctr/db';
import {
  evaluationDocumentDigest,
  type EvaluationBeginRequest,
  type EvaluationFinishRequest,
  type EvaluationReceipt,
  type EvaluationRuntimeProvenance,
  type TenantDatabase,
} from '@ctr/db';
import { composeConsolidatedReview, runMockReview } from '@ctr/review';
import {
  evaluationHeadSha,
  type LoadedEvaluationCase,
  type LoadedEvaluationCorpus,
} from '../src/corpus.js';
import {
  evaluateManifestRegressionMatrix,
  type ManifestRegressionMatrixInput,
} from '../src/manifest-regression-matrix.js';
import type { RecordedEvaluationOutput } from '../src/recorded-replay.js';

interface Claim {
  readonly request: EvaluationBeginRequest;
  readonly epoch: string;
}

const store = vi.hoisted(() => {
  const pending = new Map<string, Claim>();
  let epoch = 0;
  const begin = vi.fn(async (request: EvaluationBeginRequest) => {
    epoch += 1;
    const value = String(epoch);
    pending.set(request.runId, { request: structuredClone(request), epoch: value });
    return { kind: 'claimed' as const, epoch: value };
  });
  const finish = vi.fn(async (request: EvaluationFinishRequest): Promise<EvaluationReceipt> => {
    const claim = pending.get(request.runId);
    if (!claim || claim.epoch !== request.epoch) throw new Error('Missing local claim');
    const results = [...request.results].sort((a, b) => a.caseId.localeCompare(b.caseId));
    return {
      runId: request.runId,
      corpusDigest: claim.request.corpusDigest,
      configurationDigest: claim.request.configurationDigest,
      configuration: claim.request.configuration,
      runtimeProvenance: claim.request.runtimeProvenance,
      baselineRunId: null,
      epoch: request.epoch,
      outcome: request.outcome,
      results,
      evidenceDigest: evaluationDocumentDigest({ outcome: request.outcome, results }),
      replayed: false,
    };
  });
  return { begin, finish };
});

vi.mock('@ctr/db', async (original) => ({
  ...(await original<typeof DB>()),
  openEvaluationStore: () => ({ begin: store.begin, finish: store.finish }),
}));

import { runRecordedEvaluation } from '../src/recorded-run.js';

const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const tenantId = '10000000-0000-4000-8000-000000000001';
const runIds = {
  baseline: '10000000-0000-4000-8000-000000000101',
  candidate: '10000000-0000-4000-8000-000000000102',
  wrongHead: '10000000-0000-4000-8000-000000000103',
};
const config = {
  mode: 'recorded-reference-v1',
  agent: 'reviewer-a',
  agentVersion: '1',
  preset: 'standard',
  presetVersion: '1',
  model: 'synthetic-model',
  modelVersion: '1',
  perCaseTimeoutMs: 1000,
  totalTimeoutMs: 10000,
} as const;
const runtimeProvenance: EvaluationRuntimeProvenance = {
  runnerVersion: 'ctr-eval/recorded-reference-v1',
  nodeVersion: process.version,
  executableDigest: hash('roundtrip-test-runner'),
};
const cases: LoadedEvaluationCase[] = [
  {
    id: 'clean-case',
    caseDigest: hash('case:clean'),
    baseDigest: hash('base:clean'),
    headDigest: hash('head:clean'),
    diffDigest: hash('diff:clean'),
    repository: 'synthetic/synthetic-review-example',
    path: 'src/clean.ts',
    headContent: 'export const clean = true;',
    expected: [],
  },
  {
    id: 'blocker-case',
    caseDigest: hash('case:blocker'),
    baseDigest: hash('base:blocker'),
    headDigest: hash('head:blocker'),
    diffDigest: hash('diff:blocker'),
    repository: 'synthetic/synthetic-review-example',
    path: 'src/blocker.ts',
    headContent: 'eval(input);',
    expected: [
      {
        file: 'src/blocker.ts',
        severity: 'blocker',
        title: 'Avoid eval() on untrusted input',
        line: 1,
      },
    ],
  },
];
const corpus: LoadedEvaluationCorpus = {
  id: 'manifest-gate-corpus',
  revision: '1',
  cases,
  provenance: {
    id: 'manifest-gate-corpus',
    revision: '1',
    format: 'companion-v1+exact-matchers/v1',
    manifestDigest: hash('manifest-gate-corpus:v1'),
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
const configurationDigest = evaluationDocumentDigest(config);
const db = {} as TenantDatabase;

async function record(
  item: LoadedEvaluationCase,
  source: string,
): Promise<RecordedEvaluationOutput> {
  const result = await runMockReview({
    tenantId,
    repository: item.repository,
    pullRequestNumber: 1,
    headSha: evaluationHeadSha(item.headDigest),
    files: [{ path: item.path, content: source }],
    reviewEventPolicy: 'state_driven',
  });
  return {
    caseId: item.id,
    caseDigest: item.caseDigest,
    headDigest: item.headDigest,
    corpusDigest,
    configurationDigest,
    result: { ...result, findings: result.findings.map((finding) => ({ ...finding, line: 1 })) },
    publication: composeConsolidatedReview(result),
    elapsedMs: 10,
  };
}

function matrix(
  baseline: EvaluationReceipt,
  candidate: EvaluationReceipt,
): ManifestRegressionMatrixInput {
  const candidateProvenanceDigest = hash('manifest-revision:2');
  return {
    changedKeys: [
      {
        key: 'reviewer-a',
        agentId: 'reviewer-a',
        baselineVersion: 'manifest-1',
        candidateVersion: 'manifest-2',
      },
    ],
    candidates: [
      {
        key: 'reviewer-a',
        agentId: 'reviewer-a',
        version: 'manifest-2',
        agentVersion: '1',
        provenanceDigest: candidateProvenanceDigest,
      },
    ],
    conformance: [{ key: 'reviewer-a', version: 'manifest-2', passed: true }],
    evaluations: [{ key: 'reviewer-a', baseline, candidate }],
    bindings: [
      {
        key: 'reviewer-a',
        agentId: 'reviewer-a',
        baselineVersion: 'manifest-1',
        candidateVersion: 'manifest-2',
        baselineAgentVersion: '1',
        candidateAgentVersion: '1',
        baselineReceiptDigest: evaluationDocumentDigest(baseline),
        candidateReceiptDigest: evaluationDocumentDigest(candidate),
        candidateProvenanceDigest,
      },
    ],
    policy: { version: 1, maxPrecisionDecline: 0.01 },
  };
}

describe('recorded manifest gate roundtrip', () => {
  it('passes real recorded scoring receipts for independently bound manifest revisions', async () => {
    const expectedRecords = await Promise.all([
      record(cases[0]!, 'export const clean = true;'),
      record(cases[1]!, 'eval(input);'),
    ]);
    const baseline = await runRecordedEvaluation(
      {
        tenantId,
        runId: runIds.baseline,
        corpus,
        configuration: config,
        runtimeProvenance,
        records: expectedRecords,
      },
      db,
    );
    const candidate = await runRecordedEvaluation(
      {
        tenantId,
        runId: runIds.candidate,
        corpus,
        configuration: config,
        runtimeProvenance,
        records: expectedRecords,
      },
      db,
    );
    expect(baseline.runId).not.toBe(candidate.runId);
    expect(baseline.configurationDigest).toBe(candidate.configurationDigest);
    expect(evaluateManifestRegressionMatrix(matrix(baseline, candidate)).status).toBe('passed');
  });

  it('fails the decline, changed head evidence, missing pair, and failed conformance paths', async () => {
    const baselineRecords = [
      await record(cases[0]!, 'export const clean = true;'),
      await record(cases[1]!, 'eval(input);'),
    ];
    const candidateRecords = [
      await record(cases[0]!, 'eval(input);'),
      await record(cases[1]!, 'eval(input);'),
    ];
    const baseline = await runRecordedEvaluation(
      {
        tenantId,
        runId: runIds.baseline,
        corpus,
        configuration: config,
        runtimeProvenance,
        records: baselineRecords,
      },
      db,
    );
    const candidate = await runRecordedEvaluation(
      {
        tenantId,
        runId: runIds.candidate,
        corpus,
        configuration: config,
        runtimeProvenance,
        records: candidateRecords,
      },
      db,
    );
    expect(candidate.outcome.metrics!.falsePositives).toBeGreaterThan(
      baseline.outcome.metrics!.falsePositives,
    );
    const input = matrix(baseline, candidate);
    expect(evaluateManifestRegressionMatrix(input)).toMatchObject({
      status: 'failed',
      entries: [{ status: 'regressed' }],
    });
    expect(evaluateManifestRegressionMatrix({ ...input, evaluations: [] }).status).toBe('failed');
    expect(
      evaluateManifestRegressionMatrix({
        ...input,
        conformance: [{ key: 'reviewer-a', version: 'manifest-2', passed: false }],
      }).entries[0]?.status,
    ).toBe('conformance_failed');

    const changedHeadRecords = [...baselineRecords];
    changedHeadRecords[0] = { ...changedHeadRecords[0]!, headDigest: hash('different-head') };
    await expect(
      runRecordedEvaluation(
        {
          tenantId,
          runId: runIds.wrongHead,
          corpus,
          configuration: config,
          runtimeProvenance,
          records: changedHeadRecords,
        },
        db,
      ),
    ).rejects.toThrow();
    expect(store.begin).toHaveBeenCalledTimes(2);
  });
});
