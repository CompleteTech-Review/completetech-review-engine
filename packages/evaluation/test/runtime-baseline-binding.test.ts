import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as DatabaseModule from '@ctr/db';
import type {
  EvaluationBeginRequest,
  EvaluationFinishRequest,
  EvaluationReceipt,
  TenantDatabase,
} from '@ctr/db';

const state = vi.hoisted(() => ({ begin: vi.fn(), finish: vi.fn(), baseline: vi.fn() }));
vi.mock('@ctr/db', async (original) => ({
  ...(await original<typeof DatabaseModule>()),
  openEvaluationStore: () => state,
}));
vi.mock('../src/provenance.js', () => ({
  observeEvaluationRuntime: async () => ({
    runnerVersion: 'ctr-eval/mock-default-v1',
    nodeVersion: process.version,
    executableDigest: 'f'.repeat(64),
  }),
}));

import { EvaluationRuntimeError, runEvaluation } from '../src/runtime.js';
import { evaluationOutput } from '../src/cli.js';

const tenantId = '10000000-0000-4000-8000-000000000001';
const database = {} as TenantDatabase;
const roots: string[] = [];
const sha = (text: string) => createHash('sha256').update(text).digest('hex');

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'ctr-eval-baseline-binding-'));
  roots.push(root);
  await mkdir(join(root, 'cases'));
  const entries = [];
  for (const [index, content] of [
    'export const answer = eval("input");\n',
    'export const answer = 42;\n',
  ].entries()) {
    const id = `case-${index}`;
    const base = 'export const answer = 0;\n';
    await writeFile(join(root, `${id}-base.txt`), base);
    await writeFile(join(root, `${id}-head.txt`), content);
    await writeFile(
      join(root, `${id}.diff`),
      `--- a/example.tsx\n+++ b/example.tsx\n@@ -1 +1 @@\n-${base}+${content}`,
    );
    const item = {
      version: 1,
      id,
      source: {
        repo: 'synthetic/synthetic-review-example',
        pr: 0,
        captured_at: '2026-11-13',
        synthetic: true,
      },
      snapshot: {
        base: { path: `${id}-base.txt`, repo_path: 'example.tsx', sha256: sha(base) },
        head: { path: `${id}-head.txt`, repo_path: 'example.tsx', sha256: sha(content) },
      },
      diff_path: `${id}.diff`,
      expected_findings:
        index === 0
          ? [
              {
                path: 'example.tsx',
                severity: 'blocking',
                rationale: 'A direct eval call is deliberately seeded.',
              },
            ]
          : [],
      labels: index === 0 ? ['synthetic', 'security'] : ['synthetic', 'clean', 'security'],
    };
    const json = JSON.stringify(item);
    await writeFile(join(root, 'cases', `${id}.json`), json);
    entries.push({
      path: `cases/${id}.json`,
      sha256: sha(json),
      matchers: index === 0 ? [{ title: 'Avoid eval() on untrusted input', line: 1 }] : [],
    });
  }
  await writeFile(
    join(root, 'manifest.json'),
    JSON.stringify({
      version: 1,
      id: 'engine-baseline-binding-fixture',
      corpusRevision: 'independently-authored-synthetic-v1',
      cases: entries,
    }),
  );
  return root;
}

function resetStore() {
  state.begin.mockReset().mockResolvedValue({ kind: 'claimed', epoch: '1' });
  state.baseline.mockReset();
  state.finish.mockReset().mockImplementation(async (request: EvaluationFinishRequest) => {
    const begin = state.begin.mock.calls[0]?.[0] as EvaluationBeginRequest;
    return {
      runId: request.runId,
      corpusDigest: begin.corpusDigest,
      configurationDigest: begin.configurationDigest,
      configuration: begin.configuration,
      runtimeProvenance: begin.runtimeProvenance,
      baselineRunId: begin.baselineRunId ?? null,
      epoch: request.epoch,
      outcome: request.outcome,
      results: request.results,
      evidenceDigest: 'e'.repeat(64),
      replayed: false,
    } satisfies EvaluationReceipt;
  });
}

function cloneReceipt(seed: EvaluationReceipt, overrides: Partial<EvaluationReceipt>) {
  return { ...structuredClone(seed), ...overrides } satisfies EvaluationReceipt;
}

let seedReceipt: EvaluationReceipt;

beforeAll(async () => {
  resetStore();
  try {
    const root = await fixture();
    const report = await runEvaluation(
      { tenantId, runId: randomUUID(), root, manifestPath: 'manifest.json' },
      database,
    );
    expect(report.receipt.outcome.status).toBe('completed');
    expect(report.receipt.outcome.metrics?.precision).toBe(1);
    seedReceipt = report.receipt;
  } finally {
    for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
  }
}, 20000);

beforeEach(resetStore);
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

describe('runtime receipt and baseline binding', () => {
  it('reports a matching comparison on first completion and preserves CLI shape', async () => {
    const root = await fixture();
    const runId = randomUUID();
    const baselineRunId = randomUUID();
    const baseline = cloneReceipt(seedReceipt, { runId: baselineRunId, baselineRunId: null });
    state.baseline.mockResolvedValue(baseline);

    const report = await runEvaluation(
      { tenantId, runId, root, manifestPath: 'manifest.json', baselineRunId },
      database,
    );

    expect(state.baseline).toHaveBeenCalledWith(
      tenantId,
      baselineRunId,
      seedReceipt.corpusDigest,
      seedReceipt.configurationDigest,
      expect.any(AbortSignal),
    );
    expect(report.baseline).toEqual({
      status: 'passed',
      runId: baselineRunId,
      policy: { version: 1, maxPrecisionDecline: 0 },
    });
    expect(Object.keys(evaluationOutput(report)).sort()).toEqual([
      'baseline',
      'evidenceDigest',
      'inference',
      'metrics',
      'monetaryCost',
      'presetReport',
      'replayed',
      'runId',
      'status',
    ]);
  }, 20000);

  it('reports a matching comparison on replay when both receipts bind to the request', async () => {
    const root = await fixture();
    const runId = randomUUID();
    const baselineRunId = randomUUID();
    const replay = cloneReceipt(seedReceipt, { runId, baselineRunId, replayed: true });
    const baseline = cloneReceipt(seedReceipt, { runId: baselineRunId, baselineRunId: null });
    state.begin.mockResolvedValue({ kind: 'replayed', receipt: replay });
    state.baseline.mockResolvedValue(baseline);

    const report = await runEvaluation(
      { tenantId, runId, root, manifestPath: 'manifest.json', baselineRunId },
      database,
    );

    expect(state.finish).not.toHaveBeenCalled();
    expect(report.receipt.replayed).toBe(true);
    expect(report.baseline).toEqual({
      status: 'passed',
      runId: baselineRunId,
      policy: { version: 1, maxPrecisionDecline: 0 },
    });
  }, 20000);

  it('rejects a baseline store returning a different run with identical precision', async () => {
    const root = await fixture();
    const runId = randomUUID();
    const baselineRunId = randomUUID();
    const otherRunId = randomUUID();
    state.baseline.mockResolvedValue(
      cloneReceipt(seedReceipt, { runId: otherRunId, baselineRunId: null }),
    );

    await expect(
      runEvaluation(
        { tenantId, runId, root, manifestPath: 'manifest.json', baselineRunId },
        database,
      ),
    ).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof EvaluationRuntimeError && error.reason === 'invalid_baseline',
    );
  }, 20000);

  it('rejects a baseline store returning the current run as its own baseline', async () => {
    const root = await fixture();
    const runId = randomUUID();
    const baselineRunId = randomUUID();
    state.baseline.mockResolvedValue(cloneReceipt(seedReceipt, { runId, baselineRunId: null }));

    await expect(
      runEvaluation(
        { tenantId, runId, root, manifestPath: 'manifest.json', baselineRunId },
        database,
      ),
    ).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof EvaluationRuntimeError && error.reason === 'invalid_baseline',
    );
  }, 20000);

  it('rejects a baseline receipt bound to a stale corpus', async () => {
    const root = await fixture();
    const runId = randomUUID();
    const baselineRunId = randomUUID();
    state.baseline.mockResolvedValue(
      cloneReceipt(seedReceipt, {
        runId: baselineRunId,
        corpusDigest: 'a'.repeat(64),
        baselineRunId: null,
      }),
    );

    await expect(
      runEvaluation(
        { tenantId, runId, root, manifestPath: 'manifest.json', baselineRunId },
        database,
      ),
    ).rejects.toMatchObject({ reason: 'invalid_baseline' });
  }, 20000);

  it('rejects a baseline receipt with a mismatched configuration digest or configuration body', async () => {
    const root = await fixture();
    const runId = randomUUID();
    const baselineRunId = randomUUID();
    state.baseline.mockResolvedValueOnce(
      cloneReceipt(seedReceipt, {
        runId: baselineRunId,
        configurationDigest: 'b'.repeat(64),
        baselineRunId: null,
      }),
    );
    await expect(
      runEvaluation(
        { tenantId, runId, root, manifestPath: 'manifest.json', baselineRunId },
        database,
      ),
    ).rejects.toMatchObject({ reason: 'invalid_baseline' });

    state.baseline.mockResolvedValueOnce(
      cloneReceipt(seedReceipt, {
        runId: baselineRunId,
        configuration: { ...seedReceipt.configuration, perCaseTimeoutMs: 5000 },
        baselineRunId: null,
      }),
    );
    await expect(
      runEvaluation(
        { tenantId, runId, root, manifestPath: 'manifest.json', baselineRunId },
        database,
      ),
    ).rejects.toMatchObject({ reason: 'invalid_baseline' });
  }, 20000);

  it.each([
    {
      name: 'different baselineRunId',
      requestBaseline: () => randomUUID(),
      receiptBaseline: () => randomUUID(),
    },
    {
      name: 'missing baselineRunId when requested',
      requestBaseline: () => randomUUID(),
      receiptBaseline: () => null,
    },
    {
      name: 'unexpected baselineRunId when not requested',
      requestBaseline: () => undefined,
      receiptBaseline: () => randomUUID(),
    },
  ])(
    'rejects a conflicting replay association ($name) before calling baseline lookup',
    async ({ requestBaseline, receiptBaseline }) => {
      const root = await fixture();
      const runId = randomUUID();
      const baselineRunId = requestBaseline();
      const replay = cloneReceipt(seedReceipt, {
        runId,
        baselineRunId: receiptBaseline(),
        replayed: true,
      });
      state.begin.mockResolvedValue({ kind: 'replayed', receipt: replay });

      await expect(
        runEvaluation(
          {
            tenantId,
            runId,
            root,
            manifestPath: 'manifest.json',
            ...(baselineRunId === undefined ? {} : { baselineRunId }),
          },
          database,
        ),
      ).rejects.toMatchObject({ reason: 'conflict' });
      expect(state.baseline).not.toHaveBeenCalled();
      expect(state.finish).not.toHaveBeenCalled();
    },
    20000,
  );

  it('rejects a replayed receipt bound to a different runId, corpus or configuration body', async () => {
    const root = await fixture();
    const runId = randomUUID();

    state.begin.mockResolvedValueOnce({
      kind: 'replayed',
      receipt: cloneReceipt(seedReceipt, { runId: randomUUID(), replayed: true }),
    });
    await expect(
      runEvaluation({ tenantId, runId, root, manifestPath: 'manifest.json' }, database),
    ).rejects.toMatchObject({ reason: 'conflict' });

    state.begin.mockResolvedValueOnce({
      kind: 'replayed',
      receipt: cloneReceipt(seedReceipt, { runId, corpusDigest: 'c'.repeat(64), replayed: true }),
    });
    await expect(
      runEvaluation({ tenantId, runId, root, manifestPath: 'manifest.json' }, database),
    ).rejects.toMatchObject({ reason: 'conflict' });

    state.begin.mockResolvedValueOnce({
      kind: 'replayed',
      receipt: cloneReceipt(seedReceipt, {
        runId,
        configuration: { ...seedReceipt.configuration, perCaseTimeoutMs: 5000 },
        replayed: true,
      }),
    });
    await expect(
      runEvaluation({ tenantId, runId, root, manifestPath: 'manifest.json' }, database),
    ).rejects.toMatchObject({ reason: 'conflict' });
    expect(state.finish).not.toHaveBeenCalled();
  }, 20000);

  it('rejects a first-completion receipt that fails runId, corpus or baseline binding', async () => {
    const root = await fixture();
    const runId = randomUUID();
    const baselineRunId = randomUUID();
    const finishDefault = state.finish.getMockImplementation()!;

    state.finish.mockImplementationOnce(async (request: EvaluationFinishRequest) => {
      const receipt = (await finishDefault(request)) as EvaluationReceipt;
      return { ...receipt, runId: randomUUID() };
    });
    await expect(
      runEvaluation(
        { tenantId, runId, root, manifestPath: 'manifest.json', baselineRunId },
        database,
      ),
    ).rejects.toMatchObject({ reason: 'conflict' });
    expect(state.baseline).not.toHaveBeenCalled();

    state.finish.mockImplementationOnce(async (request: EvaluationFinishRequest) => {
      const receipt = (await finishDefault(request)) as EvaluationReceipt;
      return { ...receipt, corpusDigest: 'd'.repeat(64) };
    });
    await expect(
      runEvaluation(
        { tenantId, runId, root, manifestPath: 'manifest.json', baselineRunId },
        database,
      ),
    ).rejects.toMatchObject({ reason: 'conflict' });
    expect(state.baseline).not.toHaveBeenCalled();

    state.finish.mockImplementationOnce(async (request: EvaluationFinishRequest) => {
      const receipt = (await finishDefault(request)) as EvaluationReceipt;
      return { ...receipt, baselineRunId: null };
    });
    await expect(
      runEvaluation(
        { tenantId, runId, root, manifestPath: 'manifest.json', baselineRunId },
        database,
      ),
    ).rejects.toMatchObject({ reason: 'conflict' });
    expect(state.baseline).not.toHaveBeenCalled();
  }, 20000);

  it('cancels cleanly when aborted while baseline lookup is pending', async () => {
    const root = await fixture();
    const runId = randomUUID();
    const baselineRunId = randomUUID();
    const abort = new AbortController();
    let observedSignal: AbortSignal | undefined;
    let resolveBaseline: ((value: EvaluationReceipt) => void) | undefined;

    state.baseline.mockImplementation(
      (
        _tenantId: string,
        _runId: string,
        _corpusDigest: string,
        _configurationDigest: string,
        signal?: AbortSignal,
      ) => {
        observedSignal = signal;
        return new Promise<EvaluationReceipt>((resolve) => {
          resolveBaseline = resolve;
          setImmediate(() => {
            abort.abort();
            resolveBaseline?.(
              cloneReceipt(seedReceipt, { runId: baselineRunId, baselineRunId: null }),
            );
          });
        });
      },
    );

    await expect(
      runEvaluation(
        { tenantId, runId, root, manifestPath: 'manifest.json', baselineRunId },
        database,
        abort.signal,
      ),
    ).rejects.toMatchObject({ reason: 'cancelled' });
    expect(observedSignal?.aborted).toBe(true);
  }, 20000);
});
