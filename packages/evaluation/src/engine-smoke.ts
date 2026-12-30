#!/usr/bin/env node
import { performance } from 'node:perf_hooks';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runMockReview, composeConsolidatedReview } from '@ctr/review';
import { aggregateEvaluationScores, scoreEvaluationCase } from './scoring.js';
import { evaluationHeadSha, loadEvaluationCorpus } from './corpus.js';
import { evaluateReadinessCorpus } from './readiness-runtime.js';

const QUALITY_CORPORA = ['behavioral-v1', 'markdown-v1'] as const;
const TENANT_ID = '00000000-0000-4000-8000-000000000001';

export class EngineSmokeError extends Error {
  constructor(
    readonly reason: 'invalid_input' | 'unexecuted_cases' | 'policy_mismatch' | 'budget_exceeded',
  ) {
    super(`Engine smoke ${reason}`);
    this.name = 'EngineSmokeError';
  }
}

export interface EngineSmokeOptions {
  readonly budgetMs: number;
  readonly clock?: () => number;
}

export interface EngineSmokeReport {
  readonly profile: 'offline-engine-smoke-v1';
  readonly quality: {
    readonly cases: { readonly executed: number; readonly total: number };
    readonly metrics: ReturnType<typeof aggregateEvaluationScores>;
    readonly metricAvailability: 'available' | 'not_available';
  };
  readonly behavioral: { readonly cases: { readonly executed: number; readonly total: number } };
  readonly markdown: { readonly cases: { readonly executed: number; readonly total: number } };
  readonly readiness: {
    readonly executed: number;
    readonly total: number;
    readonly mismatches: number;
  };
  readonly elapsedMs: number;
  readonly budgetMs: number;
}

/** Runs only checked-in local corpora through deterministic in-process mock paths. */
export async function runEngineSmoke(options: EngineSmokeOptions): Promise<EngineSmokeReport> {
  if (
    !options ||
    typeof options !== 'object' ||
    !Number.isSafeInteger(options.budgetMs) ||
    options.budgetMs < 1 ||
    options.budgetMs > 120_000 ||
    (options.clock !== undefined && typeof options.clock !== 'function')
  )
    throw new EngineSmokeError('invalid_input');
  const clock = options.clock ?? (() => performance.now());
  const start = clock();
  if (!Number.isFinite(start)) throw new EngineSmokeError('invalid_input');
  let previous = start;
  const checkBudget = (): number => {
    const now = clock();
    const elapsedMs = now - start;
    if (!Number.isFinite(now) || !Number.isFinite(elapsedMs) || now < previous || elapsedMs < 0)
      throw new EngineSmokeError('invalid_input');
    previous = now;
    if (elapsedMs > options.budgetMs) throw new EngineSmokeError('budget_exceeded');
    return elapsedMs;
  };
  const repoRoot = resolve(fileURLToPath(new URL('../../../', import.meta.url)));
  const scores = [];
  const corpusCounts: { executed: number; total: number }[] = [];
  for (const [corpusIndex, corpusName] of QUALITY_CORPORA.entries()) {
    checkBudget();
    const root = resolve(repoRoot, 'fixtures/evaluation', corpusName);
    const corpus = await loadEvaluationCorpus(root, 'manifest.json');
    checkBudget();
    let executed = 0;
    for (const [index, item] of corpus.cases.entries()) {
      checkBudget();
      const caseStart = performance.now();
      const result = await runMockReview({
        tenantId: TENANT_ID,
        repository: item.repository,
        pullRequestNumber: corpusIndex * 100 + index + 1,
        headSha: evaluationHeadSha(item.headDigest),
        files: [{ path: item.path, content: item.headContent }],
      });
      const caseElapsedMs = performance.now() - caseStart;
      const score = scoreEvaluationCase(
        item,
        result,
        composeConsolidatedReview(result),
        caseElapsedMs,
      );
      scores.push(score);
      executed++;
      checkBudget();
    }
    corpusCounts.push({ executed, total: corpus.cases.length });
  }
  checkBudget();
  const readinessPath = resolve(repoRoot, 'fixtures/evaluation/readiness-policy-v1.json');
  const readinessReport = await evaluateReadinessCorpus(readinessPath);
  const readiness = {
    executed: readinessReport.cases.length,
    total: readinessReport.policyFloor.totalCases,
    mismatches: readinessReport.cases.filter((item) => item.policyTestcaseStatus !== 'matched')
      .length,
  };
  if (
    corpusCounts.some((count) => count.total < 1 || count.executed !== count.total) ||
    scores.length !== corpusCounts.reduce((sum, count) => sum + count.total, 0) ||
    readiness.total < 1 ||
    readiness.executed !== readiness.total
  )
    throw new EngineSmokeError('unexecuted_cases');
  if (readiness.mismatches !== 0 || readinessReport.policyFloor.status !== 'passed')
    throw new EngineSmokeError('policy_mismatch');
  const metrics = aggregateEvaluationScores(scores);
  const elapsedMs = checkBudget();
  return {
    profile: 'offline-engine-smoke-v1',
    quality: {
      cases: { executed: scores.length, total: scores.length },
      metrics,
      metricAvailability: scores.length ? 'available' : 'not_available',
    },
    behavioral: { cases: corpusCounts[0]! },
    markdown: { cases: corpusCounts[1]! },
    readiness,
    elapsedMs,
    budgetMs: options.budgetMs,
  };
}

export async function engineSmokeMain(
  argv: readonly string[],
  output: (text: string) => void,
): Promise<number> {
  try {
    if (argv.length !== 1 || !/^--budget-ms=(?:[1-9]\d{0,5})$/.test(argv[0]!))
      throw new EngineSmokeError('invalid_input');
    const report = await runEngineSmoke({
      budgetMs: Number(argv[0]!.slice('--budget-ms='.length)),
    });
    output(`${JSON.stringify(report, null, 2)}\n`);
    return 0;
  } catch (error) {
    const reason = error instanceof EngineSmokeError ? error.reason : 'execution_failure';
    output(
      `${JSON.stringify({ profile: 'offline-engine-smoke-v1', status: 'failed', error: reason })}\n`,
    );
    return 1;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await engineSmokeMain(process.argv.slice(2), (text) =>
    process.stdout.write(text),
  );
}
