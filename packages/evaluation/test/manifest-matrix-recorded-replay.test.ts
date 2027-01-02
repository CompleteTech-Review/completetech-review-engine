import { beforeAll, describe, expect, it, vi } from 'vitest';
import type * as DB from '@ctr/db';
import {
  evaluationDocumentDigest,
  type EvaluationBeginRequest,
  type EvaluationFinishRequest,
  type EvaluationReceipt,
  type TenantDatabase,
} from '@ctr/db';
import {
  buildReviewRequest,
  composeConsolidatedReview,
  definePromptFixtures,
  FixtureReviewGateway,
  MockProviderAdapter,
  runMockReview,
} from '@ctr/review';
import {
  evaluationHeadSha,
  type LoadedEvaluationCase,
  type LoadedEvaluationCorpus,
} from '../src/corpus.js';
import {
  evaluateManifestRegressionMatrix,
  type ManifestRegressionMatrixInput,
  type ManifestRegressionMatrixEntry,
} from '../src/manifest-regression-matrix.js';
import { replayRecordedEvaluation } from '../src/recorded-replay.js';
import { runRecordedEvaluation, type RecordedRunRequest } from '../src/recorded-run.js';

// One fresh claim per run. Only the storage boundary is replaced.
vi.mock('@ctr/db', async (original) => ({
  ...(await original<typeof DB>()),
  openEvaluationStore() {
    let claim: EvaluationBeginRequest | undefined;
    return {
      async begin(request: EvaluationBeginRequest) {
        claim = structuredClone(request);
        return { kind: 'claimed', epoch: '1' };
      },
      async finish(request: EvaluationFinishRequest): Promise<EvaluationReceipt> {
        if (
          !claim ||
          claim.runId !== request.runId ||
          claim.tenantId !== request.tenantId ||
          request.epoch !== '1'
        )
          throw new Error('Unclaimed recording');
        const { corpusDigest, configurationDigest, configuration, runtimeProvenance } = claim;
        claim = undefined;
        const { runId, epoch, outcome } = request;
        const results = request.results.toSorted((a, b) => a.caseId.localeCompare(b.caseId));
        return {
          runId,
          epoch,
          corpusDigest,
          configurationDigest,
          configuration,
          runtimeProvenance,
          baselineRunId: null,
          replayed: false,
          results,
          outcome,
          evidenceDigest: evaluationDocumentDigest({ outcome, results }),
        };
      },
    };
  },
}));

const policy = { version: 1, maxPrecisionDecline: 0.01 } as const;
const changes = [
  {
    key: 'alpha',
    agentId: 'reviewer-a',
    baselineVersion: 'manifest-2',
    candidateVersion: 'manifest-3',
  },
  {
    key: 'beta',
    agentId: 'reviewer-b',
    baselineVersion: 'manifest-7',
    candidateVersion: 'manifest-9',
  },
] as const;
const releases = { alpha: '1.0.0', beta: '4.1.0' };
const tenantId = '10000000-0000-4000-8000-000000000001';
const runtimeProvenance = {
  runnerVersion: 'ctr-eval/recorded-reference-v1',
  nodeVersion: process.version,
  executableDigest: evaluationDocumentDigest('synthetic-matrix-runner'),
} as const;

const cases: LoadedEvaluationCase[] = ['clean', 'defect'].map((id) => {
  const path = `src/${id}.ts`;
  const headContent = id === 'clean' ? 'export const retries = 3;' : 'export const retries = -1;';
  return {
    id,
    path,
    headContent,
    repository: 'synthetic/synthetic-review-example',
    caseDigest: evaluationDocumentDigest({ id, path, headContent }),
    baseDigest: evaluationDocumentDigest(`base-${id}`),
    headDigest: evaluationDocumentDigest(headContent),
    diffDigest: evaluationDocumentDigest(`diff-${id}`),
    expected:
      id === 'clean' ? [] : [{ file: path, severity: 'medium', title: 'Negative retry count' }],
  };
});
const corpus: LoadedEvaluationCorpus = {
  id: 'synthetic-retries',
  revision: 'v1',
  cases,
  provenance: {
    id: 'synthetic-retries',
    revision: 'v1',
    format: 'companion-v1+exact-matchers/v1',
    manifestDigest: evaluationDocumentDigest(cases),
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

async function record(
  item: LoadedEvaluationCase,
  reportFinding: boolean,
  configurationDigest: string,
) {
  const files = [{ path: item.path, content: item.headContent }];
  const finding = {
    rule: 'retry/count',
    scope: 'file',
    discriminator: 'retries',
    file: item.path,
    title: 'Negative retry count',
    body: 'Use a nonnegative retry count.',
    severity: 'medium',
    source: 'model',
    confidence: 0.9,
  };
  const fixtures = definePromptFixtures([
    {
      request: buildReviewRequest(files),
      fixture: {
        outcome: 'success',
        text: JSON.stringify({ findings: reportFinding ? [finding] : [] }),
        usage: { inputTokens: 20, outputTokens: 10 },
      },
    },
  ]);
  const result = await runMockReview(
    {
      tenantId,
      repository: item.repository,
      pullRequestNumber: item.id === 'clean' ? 1 : 2,
      headSha: evaluationHeadSha(item.headDigest),
      files,
      reviewEventPolicy: 'state_driven',
    },
    new FixtureReviewGateway(new MockProviderAdapter({ fixtures })),
  );
  return {
    caseId: item.id,
    caseDigest: item.caseDigest,
    headDigest: item.headDigest,
    corpusDigest,
    configurationDigest,
    result,
    publication: composeConsolidatedReview(result),
    elapsedMs: 10,
  };
}

// Pin the expected document directly from the planned run and trusted recordings,
// before the store or any matrix inputs can supply a receipt.
function expectedDigest({ runId, configuration, records }: RecordedRunRequest) {
  const replay = replayRecordedEvaluation(corpus, configuration, records);
  const { outcome } = replay;
  const results = replay.results.toSorted((a, b) => a.caseId.localeCompare(b.caseId));
  return evaluationDocumentDigest({
    runId,
    configuration,
    configurationDigest: evaluationDocumentDigest(configuration),
    corpusDigest,
    runtimeProvenance,
    epoch: '1',
    baselineRunId: null,
    replayed: false,
    results,
    outcome,
    evidenceDigest: evaluationDocumentDigest({ outcome, results }),
  } satisfies EvaluationReceipt);
}

type Recording = 'accurate' | 'extra' | 'silent';

async function evaluate(change: (typeof changes)[number], version: string, recording: Recording) {
  const { key, agentId } = change;
  const configuration = {
    mode: 'recorded-reference-v1',
    agent: agentId,
    agentVersion: releases[key],
    model: 'synthetic',
    modelVersion: '1',
    preset: 'standard',
    presetVersion: '1',
    perCaseTimeoutMs: 1000,
    totalTimeoutMs: 10000,
  } as const;
  const configurationDigest = evaluationDocumentDigest(configuration);
  const runId =
    '10000000-0000-4000-8000-' + evaluationDocumentDigest({ key, version, recording }).slice(-12);
  const records = [];
  for (const item of cases) {
    const report = recording === 'extra' || (recording === 'accurate' && item.id === 'defect');
    records.push(await record(item, report, configurationDigest));
  }
  const request = { tenantId, runId, corpus, runtimeProvenance, configuration, records };
  const digest = expectedDigest(request);
  const receipt = await runRecordedEvaluation(
    { ...request, records: records.toReversed() },
    {} as TenantDatabase,
  );
  return { digest, receipt };
}

async function recordedRuns() {
  const [alpha, beta] = changes;
  return {
    alpha: {
      baseline: await evaluate(alpha, alpha.baselineVersion, 'accurate'),
      accurate: await evaluate(alpha, alpha.candidateVersion, 'accurate'),
      extra: await evaluate(alpha, alpha.candidateVersion, 'extra'),
      silent: await evaluate(alpha, alpha.candidateVersion, 'silent'),
    },
    beta: {
      baseline: await evaluate(beta, beta.baselineVersion, 'accurate'),
      accurate: await evaluate(beta, beta.candidateVersion, 'accurate'),
    },
  };
}

let runs: Awaited<ReturnType<typeof recordedRuns>>;
beforeAll(async () => {
  runs = await recordedRuns();
});

function matrix(alphaRecording: Recording = 'accurate'): ManifestRegressionMatrixInput {
  const selected = {
    alpha: { baseline: runs.alpha.baseline, candidate: runs.alpha[alphaRecording] },
    beta: { baseline: runs.beta.baseline, candidate: runs.beta.accurate },
  };
  return {
    policy,
    changedKeys: changes,
    candidates: changes.map(({ key, agentId, candidateVersion: version }) => ({
      key,
      agentId,
      version,
      agentVersion: releases[key],
      provenanceDigest: evaluationDocumentDigest({ key, agentId, version }),
    })),
    conformance: changes.map(({ key, candidateVersion: version }) => ({
      key,
      version,
      passed: true,
    })),
    bindings: changes.map((change) => {
      const { key, agentId, candidateVersion: version } = change;
      return {
        ...change,
        baselineAgentVersion: releases[key],
        candidateAgentVersion: releases[key],
        baselineReceiptDigest: selected[key].baseline.digest,
        candidateReceiptDigest: selected[key].candidate.digest,
        candidateProvenanceDigest: evaluationDocumentDigest({ key, agentId, version }),
      };
    }),
    evaluations: changes.map(({ key }) => ({
      key,
      baseline: selected[key].baseline.receipt,
      candidate: selected[key].candidate.receipt,
    })),
  };
}

function checkMatrix(
  input: ManifestRegressionMatrixInput,
  status: ManifestRegressionMatrixEntry['status'],
  betaStatus: 'passed' | 'missing_evidence' = 'passed',
) {
  const result = evaluateManifestRegressionMatrix(input);
  expect(result).toEqual({
    status: status === 'passed' && betaStatus === 'passed' ? 'passed' : 'failed',
    entries: [
      {
        key: 'alpha',
        agentId: 'reviewer-a',
        candidateVersion: 'manifest-3',
        status,
        comparison:
          status === 'missing_evidence' || status === 'conformance_failed'
            ? null
            : { status, policy },
      },
      {
        key: 'beta',
        agentId: 'reviewer-b',
        candidateVersion: 'manifest-9',
        status: betaStatus,
        comparison: betaStatus === 'passed' ? { status: 'passed', policy } : null,
      },
    ],
  });
  for (const field of [
    'changedKeys',
    'candidates',
    'conformance',
    'evaluations',
    'bindings',
  ] as const) {
    expect(
      evaluateManifestRegressionMatrix({ ...input, [field]: input[field].toReversed() }),
    ).toEqual(result);
  }
}

describe('manifest matrix with two recorded agents', () => {
  it('passes four distinct completed runs with comparable configurations on one corpus', () => {
    const input = matrix();
    const receipts = input.evaluations.flatMap(({ baseline, candidate }) => [baseline, candidate]);
    expect(new Set(receipts.map((run) => run.runId)).size).toBe(4);
    for (const run of receipts) {
      expect(run.corpusDigest).toBe(corpusDigest);
      expect(run.outcome).toMatchObject({
        status: 'completed',
        metrics: { truePositives: 1, falsePositives: 0, precision: 1 },
      });
    }
    for (const { baseline, candidate } of input.evaluations)
      expect(candidate.configurationDigest).toBe(baseline.configurationDigest);
    checkMatrix(input, 'passed');
  });

  it('regresses when alpha also reports the clean case', () => {
    const input = matrix('extra');
    const { baseline, candidate } = input.evaluations[0]!;
    expect(baseline.outcome.metrics?.precision).toBe(1);
    expect(candidate.results).toMatchObject([
      { caseId: 'clean', clean: true, falsePositives: 1 },
      { caseId: 'defect', truePositives: 1 },
    ]);
    expect(candidate.outcome.metrics).toMatchObject({
      truePositives: 1,
      falsePositives: 1,
      precision: 0.5,
    });
    checkMatrix(input, 'regressed');
  });

  it('withholds a pass when a completed candidate has no precision measurement', () => {
    const input = matrix('silent');
    expect(input.evaluations[0]!.candidate.outcome).toMatchObject({
      status: 'completed',
      metrics: { truePositives: 0, falsePositives: 0, falseNegatives: 1, precision: null },
    });
    checkMatrix(input, 'not_comparable');
  });

  it('requires a pair for every changed manifest', () => {
    const input = matrix();
    checkMatrix({ ...input, evaluations: input.evaluations.slice(1) }, 'missing_evidence');
    checkMatrix(
      { ...input, evaluations: input.evaluations.slice(0, 1) },
      'passed',
      'missing_evidence',
    );
  });

  it('withholds a pass on failed conformance even with passing precision', () => {
    const input = matrix();
    checkMatrix(
      {
        ...input,
        conformance: input.conformance.map((row) => ({ ...row, passed: row.key !== 'alpha' })),
      },
      'conformance_failed',
    );
  });

  it.each(['other agent', 'same agent'] as const)(
    'rejects a substituted candidate from the %s under the original binding',
    (source) => {
      const input = matrix();
      const replacement = source === 'other agent' ? runs.beta.accurate : runs.alpha.extra;
      checkMatrix(
        {
          ...input,
          evaluations: input.evaluations.map((pair) =>
            pair.key === 'alpha' ? { ...pair, candidate: replacement.receipt } : pair,
          ),
        },
        'missing_evidence',
      );
    },
  );
});
