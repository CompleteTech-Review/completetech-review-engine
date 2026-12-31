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
import type { RecordedEvaluationOutput } from '../src/recorded-replay.js';
import { runRecordedEvaluation } from '../src/recorded-run.js';
import {
  evaluateToolUpdate,
  type ToolEvaluation,
  type ToolInventory,
} from '../src/tool-update-evaluation.js';

interface Claim {
  readonly request: EvaluationBeginRequest;
  readonly epoch: string;
}

const store = vi.hoisted(() => {
  const pending = new Map<string, Claim>();
  let epoch = 0;
  const begin = vi.fn(async (request: EvaluationBeginRequest) => {
    const value = String(++epoch);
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

const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const tenantId = '20000000-0000-4000-8000-000000000001';
let nextRun = 1;
const nextRunId = () => `20000000-0000-4000-8000-${String(nextRun++).padStart(12, '0')}`;
const configuration = {
  mode: 'recorded-reference-v1',
  agent: 'synthetic-reviewer',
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
  executableDigest: hash('recorded-tool-gate-test'),
};
const cases: LoadedEvaluationCase[] = [
  {
    id: 'clean-case',
    caseDigest: hash('tool-case:clean'),
    baseDigest: hash('tool-base:clean'),
    headDigest: hash('tool-head:clean'),
    diffDigest: hash('tool-diff:clean'),
    repository: 'synthetic/synthetic-review-example',
    path: 'src/clean.ts',
    headContent: 'export const clean = true;',
    expected: [],
  },
  {
    id: 'expected-case',
    caseDigest: hash('tool-case:expected'),
    baseDigest: hash('tool-base:expected'),
    headDigest: hash('tool-head:expected'),
    diffDigest: hash('tool-diff:expected'),
    repository: 'synthetic/synthetic-review-example',
    path: 'src/expected.ts',
    headContent: 'eval(input);',
    expected: [
      {
        file: 'src/expected.ts',
        severity: 'blocker',
        title: 'Avoid eval() on untrusted input',
        line: 1,
      },
    ],
  },
];
const corpus: LoadedEvaluationCorpus = {
  id: 'synthetic-tool-update-corpus',
  revision: '1',
  cases,
  provenance: {
    id: 'synthetic-tool-update-corpus',
    revision: '1',
    format: 'companion-v1+exact-matchers/v1',
    manifestDigest: hash('synthetic-tool-update-corpus:v1'),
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
    corpusDigest: evaluationDocumentDigest(corpus.provenance),
    configurationDigest: evaluationDocumentDigest(configuration),
    result: { ...result, findings: result.findings.map((finding) => ({ ...finding, line: 1 })) },
    publication: composeConsolidatedReview(result),
    elapsedMs: 10,
  };
}

async function evaluate(records: readonly RecordedEvaluationOutput[]): Promise<EvaluationReceipt> {
  return runRecordedEvaluation(
    { tenantId, runId: nextRunId(), corpus, configuration, runtimeProvenance, records },
    db,
  );
}

const cleanRecords = () =>
  Promise.all([record(cases[0]!, 'export const clean = true;'), record(cases[1]!, 'eval(input);')]);
const falsePositiveRecords = () =>
  Promise.all([record(cases[0]!, 'eval(input);'), record(cases[1]!, 'eval(input);')]);
const before: ToolInventory = {
  schemaVersion: 1,
  tools: { alpha: { version: '1.0.0', normalizer: 'sarif' } },
};
const after: ToolInventory = {
  schemaVersion: 1,
  tools: { alpha: { version: '2.0.0', normalizer: 'sarif' } },
};

function input(evaluations: ToolEvaluation[], policy: { version: 1; maxPrecisionDecline: number }) {
  return {
    before,
    after,
    evaluations,
    // Construct associations from the two inventory snapshots and completed receipts.
    bindings: evaluations.map(({ toolId, baseline, candidate }) => ({
      toolId,
      baseline: {
        inventoryDigest: evaluationDocumentDigest(before),
        receiptDigest: evaluationDocumentDigest(baseline),
      },
      candidate: {
        inventoryDigest: evaluationDocumentDigest(after),
        receiptDigest: evaluationDocumentDigest(candidate),
      },
    })),
    policy,
  };
}

describe('recorded tool update gate roundtrip', () => {
  it('passes unchanged precision and a decline exactly at the supplied tolerance', async () => {
    const stable = await evaluate(await cleanRecords());
    const same = await evaluate(await cleanRecords());
    const unchanged = evaluateToolUpdate(
      input([{ toolId: 'alpha', baseline: stable, candidate: same }], {
        version: 1,
        maxPrecisionDecline: 0,
      }),
    );
    expect(unchanged).toMatchObject({
      status: 'passed',
      changes: [{ toolId: 'alpha', kind: 'changed', comparison: { status: 'passed' } }],
    });

    const degraded = await evaluate(await falsePositiveRecords());
    const stablePrecision = stable.outcome.metrics?.precision;
    const degradedPrecision = degraded.outcome.metrics?.precision;
    if (
      stablePrecision === null ||
      stablePrecision === undefined ||
      degradedPrecision === null ||
      degradedPrecision === undefined
    )
      throw new Error('Recorded receipts must include precision metrics');
    const decline = stablePrecision - degradedPrecision;
    expect(decline).toBeGreaterThan(0);
    const beyondTolerance = evaluateToolUpdate(
      input([{ toolId: 'alpha', baseline: stable, candidate: degraded }], {
        version: 1,
        maxPrecisionDecline: 0,
      }),
    );
    expect(beyondTolerance).toMatchObject({
      status: 'failed',
      changes: [{ toolId: 'alpha', comparison: { status: 'regressed' } }],
    });
  });

  it('rejects swapped inventory bindings and unrelated receipts, and one improvement cannot mask a regression', async () => {
    const clean = await evaluate(await cleanRecords());
    const falsePositive = await evaluate(await falsePositiveRecords());
    const valid = input([{ toolId: 'alpha', baseline: clean, candidate: falsePositive }], {
      version: 1,
      maxPrecisionDecline: 0,
    });
    const swapped = valid.bindings.map((binding) => ({
      ...binding,
      baseline: binding.candidate,
      candidate: binding.baseline,
    }));
    expect(evaluateToolUpdate({ ...valid, bindings: swapped })).toMatchObject({
      status: 'failed',
      changes: [{ comparison: null }],
    });

    const unrelated = await evaluate(await cleanRecords());
    const substituted = [{ toolId: 'alpha', baseline: clean, candidate: unrelated }];
    expect(evaluateToolUpdate({ ...valid, evaluations: substituted })).toMatchObject({
      status: 'failed',
      changes: [{ comparison: null }],
    });

    const inventories: ToolInventory = {
      schemaVersion: 1,
      tools: {
        alpha: { version: '1', normalizer: 'sarif' },
        beta: { version: '1', normalizer: 'sarif' },
      },
    };
    const updated: ToolInventory = {
      schemaVersion: 1,
      tools: {
        alpha: { version: '2', normalizer: 'sarif' },
        beta: { version: '2', normalizer: 'sarif' },
      },
    };
    const pairs = [
      { toolId: 'alpha', baseline: falsePositive, candidate: clean },
      { toolId: 'beta', baseline: clean, candidate: falsePositive },
    ];
    const both = input(pairs, { version: 1, maxPrecisionDecline: 0 });
    const multi = {
      ...both,
      before: inventories,
      after: updated,
      bindings: pairs.map(({ toolId, baseline, candidate }) => ({
        toolId,
        baseline: {
          inventoryDigest: evaluationDocumentDigest(inventories),
          receiptDigest: evaluationDocumentDigest(baseline),
        },
        candidate: {
          inventoryDigest: evaluationDocumentDigest(updated),
          receiptDigest: evaluationDocumentDigest(candidate),
        },
      })),
    };
    expect(evaluateToolUpdate(multi)).toMatchObject({
      status: 'failed',
      changes: [
        { toolId: 'alpha', comparison: { status: 'passed' } },
        { toolId: 'beta', comparison: { status: 'regressed' } },
      ],
    });
  });
});
