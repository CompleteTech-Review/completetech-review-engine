import { createHash } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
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
import type { RecordedEvaluationOutput } from '../src/recorded-replay.js';
import {
  MAX_RECORDED_MATRIX_RUNS,
  preflightRecordedMatrix,
  RecordedMatrixPreflightError,
  type RecordedMatrixExpectedRun,
} from '../src/recorded-matrix-preflight.js';

type RecordedEvaluationConfiguration = Extract<
  DB.EvaluationConfiguration,
  { mode: 'recorded-reference-v1' }
>;

const storeState = vi.hoisted(() => {
  const committed = new Map<string, EvaluationReceipt>();
  const pending = new Map<string, { begin: EvaluationBeginRequest; epoch: string }>();
  let nextEpoch = 1;

  const openEvaluationStore = vi.fn(() => ({
    begin: vi.fn(async (request: EvaluationBeginRequest) => {
      const id = `${request.tenantId}:${request.runId}`;
      const existing = committed.get(id);
      if (existing) {
        return { kind: 'replayed' as const, receipt: { ...existing, replayed: true } };
      }
      if (pending.has(id)) {
        return { kind: 'busy' as const };
      }
      const epoch = String(nextEpoch++);
      pending.set(id, { begin: structuredClone(request), epoch });
      return { kind: 'claimed' as const, epoch };
    }),
    finish: vi.fn(async (request: EvaluationFinishRequest): Promise<EvaluationReceipt> => {
      const id = `${request.tenantId}:${request.runId}`;
      const claim = pending.get(id);
      if (!claim || claim.epoch !== request.epoch) {
        throw new Error('Stale or missing in-memory claim');
      }
      const results = [...structuredClone(request.results)].sort((a, b) =>
        a.caseId < b.caseId ? -1 : a.caseId > b.caseId ? 1 : 0,
      );
      const outcome = structuredClone(request.outcome);
      const receipt: EvaluationReceipt = {
        runId: request.runId,
        corpusDigest: claim.begin.corpusDigest,
        configurationDigest: claim.begin.configurationDigest,
        configuration: structuredClone(claim.begin.configuration),
        runtimeProvenance: structuredClone(claim.begin.runtimeProvenance),
        baselineRunId: claim.begin.baselineRunId ?? null,
        epoch: request.epoch,
        outcome,
        results,
        evidenceDigest: evaluationDocumentDigest({ outcome, results }),
        replayed: false,
      };
      pending.delete(id);
      committed.set(id, receipt);
      return structuredClone(receipt);
    }),
  }));

  const reset = () => {
    committed.clear();
    pending.clear();
    nextEpoch = 1;
    openEvaluationStore.mockClear();
  };

  return { openEvaluationStore, committed, reset };
});

vi.mock('@ctr/db', async (original) => ({
  ...(await original<typeof DB>()),
  openEvaluationStore: storeState.openEvaluationStore,
}));

import { runRecordedEvaluation, type RecordedRunRequest } from '../src/recorded-run.js';

const hash = (value: string) => createHash('sha256').update(value).digest('hex');

const tenantId = '20000000-0000-4000-8000-000000000001';
const otherTenantId = '20000000-0000-4000-8000-000000000002';
const runIds = {
  run1: '20000000-0000-4000-8000-000000000101',
  run2: '20000000-0000-4000-8000-000000000102',
  run3: '20000000-0000-4000-8000-000000000103',
  extra: '20000000-0000-4000-8000-000000000199',
} as const;

const runtimeProvenance: EvaluationRuntimeProvenance = {
  runnerVersion: 'ctr-eval/recorded-reference-v1',
  nodeVersion: process.version,
  executableDigest: hash('synthetic-preflight-runner'),
};

const cases: LoadedEvaluationCase[] = [
  {
    id: 'clean-case',
    caseDigest: hash('preflight:case:clean-case'),
    baseDigest: hash('preflight:base:clean-case'),
    headDigest: hash('preflight:head:clean-case'),
    diffDigest: hash('preflight:diff:clean-case'),
    repository: 'synthetic/synthetic-review-example',
    path: 'src/clean.tsx',
    headContent: 'export const ok = 1;',
    expected: [],
  },
  {
    id: 'blocker-case',
    caseDigest: hash('preflight:case:blocker-case'),
    baseDigest: hash('preflight:base:blocker-case'),
    headDigest: hash('preflight:head:blocker-case'),
    diffDigest: hash('preflight:diff:blocker-case'),
    repository: 'synthetic/synthetic-review-example',
    path: 'src/blocker.tsx',
    headContent: 'eval(input);',
    expected: [
      {
        file: 'src/blocker.tsx',
        severity: 'blocker',
        title: 'Avoid eval() on untrusted input',
        line: 1,
      },
    ],
  },
];

const corpus: LoadedEvaluationCorpus = {
  id: 'synthetic-preflight-corpus',
  revision: 'v1',
  cases,
  provenance: {
    id: 'synthetic-preflight-corpus',
    revision: 'v1',
    format: 'companion-v1+exact-matchers/v1',
    manifestDigest: hash('preflight:manifest:v1'),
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

function makeConfig(modelVersion: string, preset = 'standard'): RecordedEvaluationConfiguration {
  return {
    mode: 'recorded-reference-v1',
    agent: 'reviewer-a',
    agentVersion: '1',
    preset,
    presetVersion: '1',
    model: 'synth-model',
    modelVersion,
    perCaseTimeoutMs: 1000,
    totalTimeoutMs: 10000,
  };
}

const configV1 = makeConfig('1');
const configV2 = makeConfig('2');
const configStrictV1 = makeConfig('1', 'strict');

const digestV1 = evaluationDocumentDigest(configV1);
const digestV2 = evaluationDocumentDigest(configV2);
const digestStrictV1 = evaluationDocumentDigest(configStrictV1);
const db = {} as TenantDatabase;

async function buildRecord(
  item: LoadedEvaluationCase,
  configuration: RecordedEvaluationConfiguration,
  recordTenantId = tenantId,
  targetCorpus: LoadedEvaluationCorpus = corpus,
): Promise<RecordedEvaluationOutput> {
  const base = await runMockReview({
    tenantId: recordTenantId,
    repository: item.repository,
    pullRequestNumber: 1,
    headSha: evaluationHeadSha(item.headDigest),
    files: [{ path: item.path, content: item.headContent }],
    reviewEventPolicy: 'state_driven',
  });
  const result = {
    ...base,
    findings: base.findings.map((finding) => ({ ...finding, line: 1 })),
  };
  const publication = composeConsolidatedReview(result);
  return {
    caseId: item.id,
    caseDigest: item.caseDigest,
    headDigest: item.headDigest,
    corpusDigest: evaluationDocumentDigest(targetCorpus.provenance),
    configurationDigest: evaluationDocumentDigest(configuration),
    result,
    publication,
    elapsedMs: 12,
  };
}

async function buildRequest(
  runId: string,
  configuration: RecordedEvaluationConfiguration,
  options: { tenantId?: string; corpus?: LoadedEvaluationCorpus } = {},
): Promise<RecordedRunRequest> {
  const reqTenantId = options.tenantId ?? tenantId;
  const reqCorpus = options.corpus ?? corpus;
  const records = await Promise.all(
    reqCorpus.cases.map((item) => buildRecord(item, configuration, reqTenantId, reqCorpus)),
  );
  return {
    tenantId: reqTenantId,
    runId,
    corpus: reqCorpus,
    configuration,
    runtimeProvenance,
    records,
  };
}

function expectPreflightError(
  fn: () => unknown,
  reason: RecordedMatrixPreflightError['reason'],
): void {
  let caught: unknown;
  try {
    fn();
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(RecordedMatrixPreflightError);
  expect((caught as RecordedMatrixPreflightError).reason).toBe(reason);
}

describe('preflightRecordedMatrix', () => {
  beforeEach(() => {
    storeState.reset();
  });

  it('returns owned requests in inventory order for runRecordedEvaluation without touching storage', async () => {
    const req1 = await buildRequest(runIds.run1, configV1);
    const req2 = await buildRequest(runIds.run2, configV2);
    const req3 = await buildRequest(runIds.run3, configStrictV1);

    const expectedRuns: RecordedMatrixExpectedRun[] = [
      { runId: runIds.run1, configurationDigest: digestV1 },
      { runId: runIds.run2, configurationDigest: digestV2 },
      { runId: runIds.run3, configurationDigest: digestStrictV1 },
    ];

    // Supply requests out of inventory order.
    const validated = preflightRecordedMatrix({
      tenantId,
      corpus,
      expectedRuns,
      requests: [req3, req1, req2],
    });

    expect(storeState.openEvaluationStore).not.toHaveBeenCalled();
    expect(validated.map((item) => item.runId)).toEqual([runIds.run1, runIds.run2, runIds.run3]);

    const receipts: EvaluationReceipt[] = [];
    for (const request of validated) {
      receipts.push(await runRecordedEvaluation(request, db));
    }

    expect(storeState.openEvaluationStore).toHaveBeenCalledTimes(3);
    expect(receipts.map((receipt) => receipt.runId)).toEqual([
      runIds.run1,
      runIds.run2,
      runIds.run3,
    ]);
    expect(receipts.map((receipt) => receipt.configurationDigest)).toEqual([
      digestV1,
      digestV2,
      digestStrictV1,
    ]);
    expect(receipts.every((receipt) => receipt.outcome.status === 'completed')).toBe(true);
  });

  it('rejects swapped model revisions relative to the expected inventory', async () => {
    const req1 = await buildRequest(runIds.run1, configV2);
    const req2 = await buildRequest(runIds.run2, configV1);

    expectPreflightError(
      () =>
        preflightRecordedMatrix({
          tenantId,
          corpus,
          expectedRuns: [
            { runId: runIds.run1, configurationDigest: digestV1 },
            { runId: runIds.run2, configurationDigest: digestV2 },
          ],
          requests: [req1, req2],
        }),
      'configuration_mismatch',
    );
    expect(storeState.openEvaluationStore).not.toHaveBeenCalled();
  });

  it('rejects missing cells in the batch', async () => {
    const req1 = await buildRequest(runIds.run1, configV1);
    const req2 = await buildRequest(runIds.run2, configV2);

    expectPreflightError(
      () =>
        preflightRecordedMatrix({
          tenantId,
          corpus,
          expectedRuns: [
            { runId: runIds.run1, configurationDigest: digestV1 },
            { runId: runIds.run2, configurationDigest: digestV2 },
            { runId: runIds.run3, configurationDigest: digestStrictV1 },
          ],
          requests: [req1, req2],
        }),
      'missing_run',
    );
  });

  it('rejects extra cells not listed in the inventory', async () => {
    const req1 = await buildRequest(runIds.run1, configV1);
    const reqExtra = await buildRequest(runIds.extra, configV2);

    expectPreflightError(
      () =>
        preflightRecordedMatrix({
          tenantId,
          corpus,
          expectedRuns: [{ runId: runIds.run1, configurationDigest: digestV1 }],
          requests: [req1, reqExtra],
        }),
      'unexpected_run',
    );
  });

  it('rejects malformed late recordings before returning earlier valid runs', async () => {
    const req1 = await buildRequest(runIds.run1, configV1);
    const req2 = await buildRequest(runIds.run2, configV2);
    const req3 = await buildRequest(runIds.run3, configStrictV1);
    const tamperedReq3: RecordedRunRequest = {
      ...req3,
      records: [
        req3.records[0]!,
        {
          ...req3.records[1]!,
          caseDigest: hash('tampered-case-digest'),
        },
      ],
    };

    expectPreflightError(
      () =>
        preflightRecordedMatrix({
          tenantId,
          corpus,
          expectedRuns: [
            { runId: runIds.run1, configurationDigest: digestV1 },
            { runId: runIds.run2, configurationDigest: digestV2 },
            { runId: runIds.run3, configurationDigest: digestStrictV1 },
          ],
          requests: [req1, req2, tamperedReq3],
        }),
      'replay_failed',
    );
    expect(storeState.openEvaluationStore).not.toHaveBeenCalled();
  });

  it('isolates validated output from subsequent caller mutations', async () => {
    const localConfig = { ...configV1 };
    const req1 = await buildRequest(runIds.run1, localConfig);
    const req2 = await buildRequest(runIds.run2, configV2);
    const mutableExpectedRuns = [
      { runId: runIds.run1, configurationDigest: digestV1 },
      { runId: runIds.run2, configurationDigest: digestV2 },
    ];
    const mutableRequests = [req1, req2];

    const validated = preflightRecordedMatrix({
      tenantId,
      corpus,
      expectedRuns: mutableExpectedRuns,
      requests: mutableRequests,
    });

    // Mutate caller structures after preflight returns.
    mutableExpectedRuns.reverse();
    mutableRequests.pop();
    localConfig.modelVersion = 'mutated';
    (req1.records as RecordedEvaluationOutput[]).length = 0;

    expect(validated.map((item) => item.runId)).toEqual([runIds.run1, runIds.run2]);
    expect(validated[0]!.configuration.modelVersion).toBe('1');
    expect(validated[0]!.records).toHaveLength(2);

    const receipt = await runRecordedEvaluation(validated[0]!, db);
    expect(receipt.configurationDigest).toBe(digestV1);
    expect(receipt.outcome.status).toBe('completed');
  });

  it('rejects getter accessors without invoking them', async () => {
    const req1 = await buildRequest(runIds.run1, configV1);
    let getterCalled = false;
    const trickyConfig = { ...configV1 };
    Object.defineProperty(trickyConfig, 'modelVersion', {
      enumerable: true,
      get() {
        getterCalled = true;
        return '1';
      },
    });

    expectPreflightError(
      () =>
        preflightRecordedMatrix({
          tenantId,
          corpus,
          expectedRuns: [{ runId: runIds.run1, configurationDigest: digestV1 }],
          requests: [{ ...req1, configuration: trickyConfig }],
        }),
      'invalid_input',
    );
    expect(getterCalled).toBe(false);
  });

  it('accepts two distinct runs with identical configuration and corpus pins', async () => {
    const req1 = await buildRequest(runIds.run1, configV1);
    const req2 = await buildRequest(runIds.run2, configV1);

    const validated = preflightRecordedMatrix({
      tenantId,
      corpus,
      expectedRuns: [
        { runId: runIds.run1, configurationDigest: digestV1 },
        { runId: runIds.run2, configurationDigest: digestV1 },
      ],
      requests: [req2, req1],
    });

    expect(validated.map((item) => item.runId)).toEqual([runIds.run1, runIds.run2]);
    // Mutating the first returned request must not affect the second.
    (validated[0]!.configuration as { preset: string }).preset = 'changed';
    expect(validated[1]!.configuration.preset).toBe('standard');
  });

  it('rejects duplicate run IDs in expectedRuns or requests', async () => {
    const req1 = await buildRequest(runIds.run1, configV1);

    expectPreflightError(
      () =>
        preflightRecordedMatrix({
          tenantId,
          corpus,
          expectedRuns: [
            { runId: runIds.run1, configurationDigest: digestV1 },
            { runId: runIds.run1, configurationDigest: digestV1 },
          ],
          requests: [req1],
        }),
      'duplicate_run_id',
    );

    expectPreflightError(
      () =>
        preflightRecordedMatrix({
          tenantId,
          corpus,
          expectedRuns: [{ runId: runIds.run1, configurationDigest: digestV1 }],
          requests: [req1, { ...req1 }],
        }),
      'duplicate_run_id',
    );
  });

  it('rejects tenant mismatches in request metadata or recordings', async () => {
    const reqOtherTenant = await buildRequest(runIds.run1, configV1, { tenantId: otherTenantId });

    expectPreflightError(
      () =>
        preflightRecordedMatrix({
          tenantId,
          corpus,
          expectedRuns: [{ runId: runIds.run1, configurationDigest: digestV1 }],
          requests: [reqOtherTenant],
        }),
      'tenant_mismatch',
    );

    const req1 = await buildRequest(runIds.run1, configV1);
    const crossTenantRecord: RecordedRunRequest = {
      ...req1,
      records: [
        {
          ...req1.records[0]!,
          result: { ...req1.records[0]!.result, tenantId: otherTenantId },
        },
        req1.records[1]!,
      ],
    };

    expectPreflightError(
      () =>
        preflightRecordedMatrix({
          tenantId,
          corpus,
          expectedRuns: [{ runId: runIds.run1, configurationDigest: digestV1 }],
          requests: [crossTenantRecord],
        }),
      'tenant_mismatch',
    );
  });

  it('rejects corpus mismatches between the trusted corpus and a request', async () => {
    const altCorpus: LoadedEvaluationCorpus = {
      ...corpus,
      revision: 'v2',
      provenance: { ...corpus.provenance, revision: 'v2' },
    };
    const reqAlt = await buildRequest(runIds.run1, configV1, { corpus: altCorpus });

    expectPreflightError(
      () =>
        preflightRecordedMatrix({
          tenantId,
          corpus,
          expectedRuns: [{ runId: runIds.run1, configurationDigest: digestV1 }],
          requests: [reqAlt],
        }),
      'corpus_mismatch',
    );
  });

  it('rejects empty inventories and batches larger than MAX_RECORDED_MATRIX_RUNS', async () => {
    expectPreflightError(
      () =>
        preflightRecordedMatrix({
          tenantId,
          corpus,
          expectedRuns: [],
          requests: [],
        }),
      'invalid_input',
    );

    const oversized = Array.from({ length: MAX_RECORDED_MATRIX_RUNS + 1 }, (_, index) => ({
      runId: `20000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
      configurationDigest: digestV1,
    }));

    expectPreflightError(
      () =>
        preflightRecordedMatrix({
          tenantId,
          corpus,
          expectedRuns: oversized,
          requests: [],
        }),
      'invalid_input',
    );
  });
});
