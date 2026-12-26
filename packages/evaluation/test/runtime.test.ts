import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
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

import { runEvaluation } from '../src/runtime.js';
import { evaluationCommand, evaluationOutput } from '../src/cli.js';

const tenantId = '10000000-0000-4000-8000-000000000001';
const database = {} as TenantDatabase;
const roots: string[] = [];
const sha = (text: string) => createHash('sha256').update(text).digest('hex');

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'ctr-eval-runtime-'));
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
      id: 'engine-runtime-fixture',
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
beforeEach(resetStore);
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

describe('actual bounded evaluation pipeline with controlled storage boundary', () => {
  it('executes seeded and clean cases, then reports only a confirmed terminal receipt', async () => {
    const root = await fixture();
    const runId = randomUUID();
    const report = await runEvaluation(
      { tenantId, runId, root, manifestPath: 'manifest.json' },
      database,
    );
    expect(report.receipt.outcome.status).toBe('completed');
    expect(report.receipt.outcome.metrics).toMatchObject({
      truePositives: 1,
      falsePositives: 0,
      falseNegatives: 0,
      precision: 1,
      recall: 1,
      cleanCases: 1,
      falseBlocks: 0,
      cost: null,
      costStatus: 'not_measured',
    });
    expect(report.receipt.results).toHaveLength(2);
    expect(report.receipt.results.every((item) => item.status === 'completed')).toBe(true);
    expect(state.finish).toHaveBeenCalledOnce();
    expect(report.baseline.status).toBe('not_requested');
    const persisted = JSON.stringify(state.finish.mock.calls);
    expect(persisted).not.toContain('deliberately seeded');
    expect(persisted).not.toContain('export const answer');
  }, 20000);

  it('adds a default report without changing metrics, evidence or CLI fields', async () => {
    const root = await fixture();
    const report = await runEvaluation(
      { tenantId, runId: randomUUID(), root, manifestPath: 'manifest.json' },
      database,
    );
    const begin = state.begin.mock.calls[0]![0] as EvaluationBeginRequest;
    expect(begin.configuration).toEqual({
      mode: 'mock-default-v1',
      agent: 'mock-reviewer',
      agentVersion: '1.0.0',
      model: 'ctr-mock/heuristic-v1',
      preset: 'default',
      perCaseTimeoutMs: 10000,
      totalTimeoutMs: 60000,
    });
    expect(report.presetReport).toEqual({
      version: 1,
      preset: 'default',
      status: 'completed',
      metrics: report.receipt.outcome.metrics,
      timeToFirstReview: null,
      timeToFirstReviewStatus: 'not_measured',
      costPerPr: null,
      costPerPrStatus: 'not_measured',
    });
    expect(report.presetReport.metrics).toBe(report.receipt.outcome.metrics);
    const output = evaluationOutput(report);
    expect(output).toEqual({
      runId: report.receipt.runId,
      status: 'completed',
      replayed: false,
      evidenceDigest: report.receipt.evidenceDigest,
      metrics: report.receipt.outcome.metrics,
      baseline: report.baseline,
      inference: 'synthetic_heuristic',
      monetaryCost: 'not_measured',
      presetReport: report.presetReport,
    });
    expect(JSON.stringify(output)).not.toContain('deliberately seeded');
    expect(JSON.stringify(output)).not.toContain('synthetic-private-password');
  }, 20000);

  describe('replayed receipts', () => {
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
        expect(state.finish).toHaveBeenCalledOnce();
        seedReceipt = report.receipt;
      } finally {
        for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
      }
    }, 20000);

    function replaySeed(runId: string): EvaluationReceipt {
      return { ...structuredClone(seedReceipt), runId };
    }

    function expectMatchingDigests(receipt: EvaluationReceipt) {
      const begin = state.begin.mock.calls[0]![0] as EvaluationBeginRequest;
      expect(begin.corpusDigest).toBe(receipt.corpusDigest);
      expect(begin.configurationDigest).toBe(receipt.configurationDigest);
    }

    it('preserves replayed metrics and baseline, including null precision and positive usage', async () => {
      const root = await fixture();
      const runId = randomUUID();
      const first = replaySeed(runId);
      const metrics = {
        ...first.outcome.metrics!,
        precision: null,
        meanLatencyMs: 12,
        inputTokens: 42,
        outputTokens: 7,
      };
      const baselineRunId = randomUUID();
      const replay = {
        ...first,
        baselineRunId,
        replayed: true,
        outcome: { status: 'completed' as const, metrics },
      };
      state.begin.mockResolvedValue({ kind: 'replayed', receipt: replay });
      state.baseline.mockResolvedValue({
        ...structuredClone(replay),
        runId: baselineRunId,
        baselineRunId: null,
      });
      const report = await runEvaluation(
        { tenantId, runId, root, manifestPath: 'manifest.json', baselineRunId },
        database,
      );
      expect(report.receipt).toBe(replay);
      expect(report.receipt.evidenceDigest).toBe(first.evidenceDigest);
      expect(report.presetReport.metrics).toBe(metrics);
      expect(report.presetReport.metrics?.precision).toBeNull();
      expect(report.presetReport.timeToFirstReview).toBeNull();
      expect(report.presetReport.costPerPr).toBeNull();
      expect(report.baseline).toEqual({
        status: 'not_comparable',
        runId: baselineRunId,
        policy: { version: 1, maxPrecisionDecline: 0 },
      });
      expect(evaluationOutput(report).baseline).toEqual({
        status: 'not_comparable',
        runId: baselineRunId,
        policy: { version: 1, maxPrecisionDecline: 0 },
      });
      expectMatchingDigests(first);
      expect(state.finish).not.toHaveBeenCalled();
    }, 20000);

    it.each(['failed', 'cancelled', 'timed_out', 'incomplete'] as const)(
      'reports no metrics for a replayed %s run',
      async (status) => {
        const root = await fixture();
        const runId = randomUUID();
        const first = replaySeed(runId);
        const replay = { ...first, replayed: true, outcome: { status, metrics: null } };
        state.begin.mockResolvedValue({ kind: 'replayed', receipt: replay });
        const report = await runEvaluation(
          { tenantId, runId, root, manifestPath: 'manifest.json' },
          database,
        );
        expect(report.presetReport).toMatchObject({
          status,
          metrics: null,
          timeToFirstReview: null,
          costPerPr: null,
        });
        expect(evaluationOutput(report).status).toBe(status);
        expectMatchingDigests(first);
        expect(state.finish).not.toHaveBeenCalled();
      },
      20000,
    );

    it('rejects a receipt with a mismatched configuration digest instead of labelling it', async () => {
      const root = await fixture();
      const runId = randomUUID();
      const first = replaySeed(runId);
      state.begin.mockResolvedValue({
        kind: 'replayed',
        receipt: { ...first, configurationDigest: '0'.repeat(64) },
      });
      await expect(
        runEvaluation({ tenantId, runId, root, manifestPath: 'manifest.json' }, database),
      ).rejects.toMatchObject({ reason: 'conflict' });
      expectMatchingDigests(first);
      expect(state.finish).not.toHaveBeenCalled();
    }, 20000);
  });

  it('does not report successful evaluation when persistence fails after actual execution', async () => {
    const root = await fixture();
    state.finish.mockRejectedValue(new Error('synthetic commit unavailable'));
    await expect(
      runEvaluation(
        { tenantId, runId: randomUUID(), root, manifestPath: 'manifest.json' },
        database,
      ),
    ).rejects.toThrow('Evaluation runtime unavailable');
    expect(state.finish).toHaveBeenCalledOnce();
  }, 20000);

  it('does not report completed after cancellation races terminal persistence', async () => {
    const root = await fixture();
    const abort = new AbortController();
    const persist = state.finish.getMockImplementation()!;
    state.finish.mockImplementation(async (request: EvaluationFinishRequest) => {
      const receipt = await persist(request);
      abort.abort();
      return receipt;
    });
    await expect(
      runEvaluation(
        { tenantId, runId: randomUUID(), root, manifestPath: 'manifest.json' },
        database,
        abort.signal,
      ),
    ).rejects.toMatchObject({ reason: 'cancelled' });
    expect(state.finish).toHaveBeenCalledOnce();
  }, 20000);

  it('persists actual worker timeout and never runs later cases as clean samples', async () => {
    const root = await fixture();
    const report = await runEvaluation(
      { tenantId, runId: randomUUID(), root, manifestPath: 'manifest.json', perCaseTimeoutMs: 1 },
      database,
    );
    expect(report.receipt.outcome).toEqual({ status: 'timed_out', metrics: null });
    expect(report.presetReport).toMatchObject({ status: 'timed_out', metrics: null });
    expect(report.receipt.results.map((item) => item.status)).toEqual(['timed_out', 'not_run']);
    expect(
      report.receipt.results.every(
        (item) => item.truePositives === 0 && item.actualFindings === 0 && !item.falseBlock,
      ),
    ).toBe(true);
  }, 15000);

  it('rejects abort before any corpus or database work and refuses a busy claim', async () => {
    const root = await fixture();
    await expect(
      runEvaluation(
        { tenantId, runId: randomUUID(), root, manifestPath: 'manifest.json' },
        database,
        AbortSignal.abort(),
      ),
    ).rejects.toMatchObject({ reason: 'cancelled' });
    expect(state.begin).not.toHaveBeenCalled();
    state.begin.mockResolvedValue({ kind: 'busy' });
    await expect(
      runEvaluation(
        { tenantId, runId: randomUUID(), root, manifestPath: 'manifest.json' },
        database,
      ),
    ).rejects.toMatchObject({ reason: 'busy' });
    expect(state.finish).not.toHaveBeenCalled();
  });

  it('does not invoke request getters or accept a corpus-controlled tenant/model field', async () => {
    const root = await fixture();
    let accessed = false;
    const bad = {
      runId: randomUUID(),
      root,
      manifestPath: 'manifest.json',
      get tenantId() {
        accessed = true;
        return tenantId;
      },
    };
    await expect(runEvaluation(bad, database)).rejects.toMatchObject({ reason: 'invalid_input' });
    expect(accessed).toBe(false);
    await expect(
      runEvaluation(
        {
          tenantId,
          runId: randomUUID(),
          root,
          manifestPath: 'manifest.json',
          model: 'pretend-live',
        } as never,
        database,
      ),
    ).rejects.toMatchObject({ reason: 'invalid_input' });
    await expect(
      runEvaluation(
        {
          tenantId,
          runId: randomUUID(),
          root,
          manifestPath: 'manifest.json',
          preset: 'unknown',
        } as never,
        database,
      ),
    ).rejects.toMatchObject({ reason: 'invalid_input' });
    expect(state.begin).not.toHaveBeenCalled();
  });

  it.each(['perCaseTimeoutMs', 'totalTimeoutMs'])(
    'rejects explicit null %s before executing or claiming a run',
    async (key) => {
      const root = await fixture();
      await expect(
        runEvaluation(
          {
            tenantId,
            runId: randomUUID(),
            root,
            manifestPath: 'manifest.json',
            [key]: null,
          } as never,
          database,
        ),
      ).rejects.toMatchObject({ reason: 'invalid_input' });
      expect(state.begin).not.toHaveBeenCalled();
      expect(state.finish).not.toHaveBeenCalled();
    },
  );
});

describe('trusted operator command', () => {
  const environment = {
    CTR_EVALUATION_DATABASE_URL: 'postgres://runtime:synthetic-private-password@localhost/eval',
    CTR_EVALUATION_TENANT_ID: tenantId,
  };
  it('uses dedicated credentials and fixed mode; migration DATABASE_URL never substitutes', () => {
    const args = [
      '--root',
      '/owned/corpus',
      '--manifest',
      'manifest.json',
      '--run-id',
      randomUUID(),
    ];
    expect(evaluationCommand(args, environment).request.tenantId).toBe(tenantId);
    expect(() =>
      evaluationCommand(args, {
        DATABASE_URL: environment.CTR_EVALUATION_DATABASE_URL,
        CTR_EVALUATION_TENANT_ID: tenantId,
      }),
    ).toThrow('Evaluation runtime invalid_input');
    expect(() => evaluationCommand([...args, '--preset', 'unknown'], environment)).toThrow(
      'Evaluation runtime invalid_input',
    );
    expect(() => evaluationCommand([...args, '--model', 'live'], environment)).toThrow(
      'Evaluation runtime invalid_input',
    );
    expect(() => evaluationCommand([...args, '--root', '/other'], environment)).toThrow(
      'Evaluation runtime invalid_input',
    );
  });
  it('rejects lone surrogates while preserving valid astral path characters', () => {
    const args = [
      '--root',
      '/owned/\u{1f600}',
      '--manifest',
      'manifest.json',
      '--run-id',
      randomUUID(),
    ];
    expect(evaluationCommand(args, environment).request.root).toBe('/owned/\u{1f600}');
    expect(() =>
      evaluationCommand(['--root', '/owned/\ud800', ...args.slice(2)], environment),
    ).toThrow('Evaluation runtime invalid_input');
  });
  it('bounds configured timeouts and redacts invalid URL parser errors', () => {
    const args = [
      '--root',
      '/owned/corpus',
      '--manifest',
      'manifest.json',
      '--run-id',
      randomUUID(),
    ];
    expect(() =>
      evaluationCommand(args, { ...environment, CTR_EVALUATION_TOTAL_TIMEOUT_MS: '60001' }),
    ).toThrow('Evaluation runtime invalid_input');
    expect(() =>
      evaluationCommand(args, {
        ...environment,
        CTR_EVALUATION_DATABASE_URL: 'https://synthetic-private-password',
      }),
    ).toThrow('Evaluation runtime invalid_input');
  });
});
