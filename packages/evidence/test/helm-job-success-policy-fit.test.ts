import { describe, expect, it } from 'vitest';
import { inspectHelmJobSuccessPolicyFit } from '../src/helm-job-success-policy-fit.js';

const chart = { name: 'shop', version: '1.0.0' };
const resource = (kind: string, name: string, documentIndex = 0) => ({
  documentIndex,
  apiVersion: 'batch/v1',
  kind,
  name,
  namespace: 'demo',
});
const job = (
  documentIndex: number,
  completionMode: unknown,
  completions: unknown,
  rules: unknown,
) => ({
  templatePath: `templates/job-${documentIndex}.yaml`,
  documentIndex,
  completionMode,
  completions,
  successPolicy: { rules },
});
const run = (jobs: ReturnType<typeof job>[]) =>
  inspectHelmJobSuccessPolicyFit({
    inventory: {
      chart,
      renderRevision: 'render-1',
      completeness: 'complete',
      templates: jobs.map((item) => ({
        path: item.templatePath,
        documents: [resource('Job', `job-${item.documentIndex}`, item.documentIndex)],
      })),
      validation: { chart, renderRevision: 'render-1', report: [] },
    },
    documents: jobs,
  });

describe('Helm Job success policy fit', () => {
  it('accepts sparse and last-valid index ranges and counts cardinality without expansion', () => {
    const result = run([
      job(0, 'Indexed', 1_000_000_000, [
        { succeededIndexes: '0,3-7,999999999', succeededCount: 7 },
      ]),
      job(1, 'Indexed', 8, [{ succeededIndexes: '6-7', succeededCount: 2 }]),
    ]);
    expect(result.ruleIssues).toEqual([]);
    expect(result.ruleAssessments.map((item) => item.status)).toEqual(['feasible', 'feasible']);
  });

  it('merges overlapping intervals and reports indexes outside declared completions', () => {
    const result = run([
      job(0, 'Indexed', 10, [{ succeededIndexes: '1-5,3-8', succeededCount: 8 }]),
      job(1, 'Indexed', 10, [{ succeededIndexes: '8-10', succeededCount: 2 }]),
    ]);
    expect(result.ruleIssues.map((issue) => issue.code)).toEqual(['index-outside-completions']);
    expect(result.ruleAssessments.map((item) => item.status)).toEqual(['feasible', 'infeasible']);
  });

  it('reports an unattainable count and checks rules without explicit index sets', () => {
    const result = run([
      job(0, 'Indexed', 10, [{ succeededIndexes: '0-2,2-4', succeededCount: 6 }]),
      job(1, 'Indexed', 10, [{ succeededCount: 10 }]),
      job(2, 'Indexed', 10, [{ succeededCount: 11 }]),
    ]);
    expect(result.ruleIssues.map((issue) => issue.code)).toEqual([
      'succeeded-count-unattainable',
      'succeeded-count-unattainable',
    ]);
    expect(result.ruleAssessments.map((item) => item.status)).toEqual([
      'infeasible',
      'feasible',
      'infeasible',
    ]);
  });

  it('isolates malformed observations and reports overall feasibility across multiple rules', () => {
    const result = run([
      job(0, 'Indexed', 5, [
        { succeededIndexes: '0-2,broken', succeededCount: 1 },
        { succeededIndexes: '1-4', succeededCount: 4 },
      ]),
      job(1, 'NonIndexed', 5, [{ succeededCount: 6 }]),
    ]);
    expect(result.unresolved.map((item) => item.code)).toEqual(['unsupported-index-set']);
    expect(result.ruleAssessments.map((item) => item.status)).toEqual(['unknown', 'feasible']);
    expect(result.overall.map((item) => item.status)).toEqual(['feasible']);
  });

  it('keeps non-indexed jobs out and makes incomplete renders inconclusive', () => {
    const nonIndexed = run([job(0, 'NonIndexed', 5, [{ succeededCount: 6 }])]);
    expect(nonIndexed.overall).toEqual([]);
    const base = {
      inventory: {
        chart,
        renderRevision: 'render-1',
        completeness: 'failed' as const,
        templates: [],
        validation: { chart, renderRevision: 'render-1', report: [] },
      },
      documents: [],
    };
    expect(inspectHelmJobSuccessPolicyFit(base).unresolved).toEqual([
      { code: 'render-unavailable' },
    ]);
  });
});
