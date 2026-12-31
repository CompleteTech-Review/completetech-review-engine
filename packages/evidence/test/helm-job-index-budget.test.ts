import { describe, expect, it } from 'vitest';
import { reviewHelmJobIndexBudget } from '../src/helm-job-index-budget.js';

const job = (spec: Record<string, unknown> = {}) => ({
  apiVersion: 'batch/v1',
  kind: 'Job',
  name: 'batch',
  namespace: 'demo',
  spec,
  source: { templatePath: 'templates/job.yaml', documentIndex: 0 },
});
const input = (
  jobs = [
    job({
      completionMode: 'Indexed',
      completions: 8,
      backoffLimitPerIndex: 2,
      maxFailedIndexes: 3,
      template: { spec: { restartPolicy: 'Never' } },
    }),
  ],
) => ({
  chart: { name: 'shop', version: '2.1.0' },
  renderRevision: 'render-42',
  jobs: jobs.map((entry, index) => ({
    ...entry,
    source: { ...entry.source, documentIndex: index },
  })),
  capabilities: { backoffLimitPerIndex: true, maxFailedIndexes: true },
});

describe('rendered Helm indexed Job failure budgets', () => {
  it('accepts a valid indexed configuration and binds the result to chart and source', () => {
    const result = reviewHelmJobIndexBudget(input());
    expect(result.chart).toEqual({ name: 'shop', version: '2.1.0' });
    expect(result.renderRevision).toBe('render-42');
    expect(result.findings).toEqual([]);
    expect(result.jobs[0]).toMatchObject({
      name: 'batch',
      source: { templatePath: 'templates/job.yaml', documentIndex: 0 },
      evidenceLevel: 'static_tool',
    });
  });

  it('reports field prerequisites, orphaned bounds and bounds above known completions', () => {
    const result = reviewHelmJobIndexBudget(
      input([
        job({
          completionMode: 'Indexed',
          maxFailedIndexes: 2,
          completions: 3,
          template: { spec: { restartPolicy: 'Never' } },
        }),
        job({
          completionMode: 'NonIndexed',
          completions: 3,
          backoffLimitPerIndex: 1,
          maxFailedIndexes: 4,
          template: { spec: { restartPolicy: 'Never' } },
        }),
        job({
          completionMode: 'Indexed',
          completions: 3,
          backoffLimitPerIndex: 1,
          maxFailedIndexes: 2,
          template: { spec: { restartPolicy: 'OnFailure' } },
        }),
        job({
          completionMode: 'NonIndexed',
          completions: 3,
          backoffLimitPerIndex: 1,
          maxFailedIndexes: 1,
          template: { spec: { restartPolicy: 'Never' } },
        }),
      ]),
    );
    expect(
      result.findings.map((finding) => [finding.code, finding.field, finding.source.documentIndex]),
    ).toEqual([
      ['max-failed-indexes-requires-backoff-limit-per-index', 'maxFailedIndexes', 0],
      ['indexed-budget-requires-indexed-completion-mode', 'backoffLimitPerIndex', 1],
      ['indexed-budget-requires-indexed-completion-mode', 'maxFailedIndexes', 1],
      ['max-failed-indexes-exceeds-completions', 'maxFailedIndexes', 1],
      ['indexed-budget-requires-never-restart-policy', 'backoffLimitPerIndex', 2],
      ['indexed-budget-requires-never-restart-policy', 'maxFailedIndexes', 2],
      ['indexed-budget-requires-indexed-completion-mode', 'backoffLimitPerIndex', 3],
      ['indexed-budget-requires-indexed-completion-mode', 'maxFailedIndexes', 3],
    ]);
  });

  it('distinguishes zero from omitted bounds and permits equality with completions', () => {
    const result = reviewHelmJobIndexBudget(
      input([
        job({
          completionMode: 'Indexed',
          completions: 4,
          backoffLimitPerIndex: 0,
          maxFailedIndexes: 0,
          template: { spec: { restartPolicy: 'Never' } },
        }),
        job({
          completionMode: 'Indexed',
          completions: 4,
          backoffLimitPerIndex: 1,
          maxFailedIndexes: 4,
          template: { spec: { restartPolicy: 'Never' } },
        }),
        job({
          completionMode: 'Indexed',
          completions: 4,
          template: { spec: { restartPolicy: 'Never' } },
        }),
      ]),
    );
    expect(result.findings).toEqual([]);
    expect(result.jobs.map((entry) => entry.bounds)).toEqual([
      { backoffLimitPerIndex: 0, maxFailedIndexes: 0 },
      { backoffLimitPerIndex: 1, maxFailedIndexes: 4 },
      {},
    ]);
  });

  it('marks present fields unsupported according to the supplied capability profile', () => {
    const result = reviewHelmJobIndexBudget({
      ...input(),
      capabilities: { backoffLimitPerIndex: false, maxFailedIndexes: false },
    });
    expect(result.findings.map((finding) => finding.code)).toEqual([
      'unsupported-capability-profile',
      'unsupported-capability-profile',
    ]);
    expect(result.findings.every((finding) => finding.evidenceLevel === 'static_tool')).toBe(true);
  });

  it('rejects malformed, incomplete and oversized normalized input', () => {
    expect(() => reviewHelmJobIndexBudget({ ...input(), renderRevision: '' })).toThrow();
    expect(() => reviewHelmJobIndexBudget(input([job({ backoffLimitPerIndex: -1 })]))).toThrow();
    expect(() => reviewHelmJobIndexBudget(input([job({ maxFailedIndexes: 1.5 })]))).toThrow();
    expect(
      reviewHelmJobIndexBudget(
        input([
          job({
            completionMode: 'Indexed',
            backoffLimitPerIndex: 1,
            template: { spec: { restartPolicy: 'Never' } },
          }),
        ]),
      ).findings,
    ).toContainEqual(
      expect.objectContaining({ code: 'indexed-budget-requires-explicit-completions' }),
    );
    expect(() => reviewHelmJobIndexBudget(input(Array(10001).fill(job())))).toThrow();
  });
});
