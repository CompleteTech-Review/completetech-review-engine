import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type * as CorpusModule from '../src/corpus.js';
import { engineSmokeMain } from '../src/engine-smoke.js';

const MAX_BUDGET_MS = 120_000;
const REPOSITORY_ROOT = resolve(fileURLToPath(new URL('../../../', import.meta.url)));

function parseSingleReport(stdout: string): Record<string, unknown> {
  return JSON.parse(stdout) as Record<string, unknown>;
}

afterEach(() => {
  vi.doUnmock('../src/corpus.js');
  vi.resetModules();
});

describe('offline engine smoke command contract', () => {
  it('runs the documented local command and prints one complete machine-readable report', () => {
    const result = spawnSync(
      'pnpm',
      [
        '--filter',
        '@ctr/evaluation',
        'exec',
        'tsx',
        'src/engine-smoke.ts',
        `--budget-ms=${MAX_BUDGET_MS}`,
      ],
      { cwd: REPOSITORY_ROOT, encoding: 'utf8', timeout: 150_000 },
    );

    expect(result.error).toBeUndefined();
    expect(result.status, result.stderr).toBe(0);
    expect(result.stderr).toBe('');
    const report = parseSingleReport(result.stdout);
    expect(report).toMatchObject({
      profile: 'offline-engine-smoke-v1',
      quality: {
        cases: { executed: 2, total: 2 },
        metricAvailability: 'available',
        metrics: { falsePositives: 2, falseNegatives: 2, truePositives: 0 },
      },
      behavioral: { cases: { executed: 1, total: 1 } },
      markdown: { cases: { executed: 1, total: 1 } },
      readiness: { executed: 10, total: 10, mismatches: 0 },
      budgetMs: MAX_BUDGET_MS,
    });
    expect(report.elapsedMs).toEqual(expect.any(Number));
  }, 160_000);

  it.each([
    ['missing argument', []],
    ['repeated argument', ['--budget-ms=1000', '--budget-ms=1000']],
    ['malformed argument', ['--budget-ms=01']],
    ['over-limit argument', ['--budget-ms=120001']],
  ])('rejects %s with one bounded report', async (_case, argv) => {
    const output: string[] = [];
    const status = await engineSmokeMain(argv, (text) => output.push(text));

    expect(status).toBe(1);
    expect(output).toHaveLength(1);
    expect(JSON.parse(output[0]!)).toEqual({
      profile: 'offline-engine-smoke-v1',
      status: 'failed',
      error: 'invalid_input',
    });
  });

  it('hides unavailable corpus paths and exception details in the failure report', async () => {
    vi.resetModules();
    vi.doMock('../src/corpus.js', async (importOriginal) => {
      const actual = await importOriginal<typeof CorpusModule>();
      return {
        ...actual,
        loadEvaluationCorpus: async () => {
          throw new Error('/private/corpus/secret.json: disk read detail');
        },
      };
    });
    const { engineSmokeMain: main } = await import('../src/engine-smoke.js');
    const output: string[] = [];
    const status = await main([`--budget-ms=${MAX_BUDGET_MS}`], (text) => output.push(text));

    expect(status).toBe(1);
    expect(output).toHaveLength(1);
    expect(output[0]).not.toMatch(/private|secret|disk read|Error/);
    expect(JSON.parse(output[0]!)).toEqual({
      profile: 'offline-engine-smoke-v1',
      status: 'failed',
      error: 'execution_failure',
    });
  }, 30_000);
});
