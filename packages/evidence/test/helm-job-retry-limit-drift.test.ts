import { describe, expect, it } from 'vitest';
import { compareHelmJobRetryLimitDrift } from '../src/helm-job-retry-limit-drift.js';

const job = (
  name: string,
  backoffLimit: number | undefined,
  templatePath: string,
  documentIndex: number,
  options: { kind?: 'Job' | 'CronJob'; namespace?: string; backoffLimitPerIndex?: number } = {},
) => ({
  apiVersion: 'batch/v1' as const,
  kind: options.kind ?? 'Job',
  name,
  ...(options.namespace === undefined ? {} : { namespace: options.namespace }),
  templatePath,
  documentIndex,
  ...(backoffLimit === undefined ? {} : { backoffLimit }),
  ...(options.backoffLimitPerIndex === undefined
    ? {}
    : { backoffLimitPerIndex: options.backoffLimitPerIndex }),
});
const compare = (
  before: ReturnType<typeof job>[],
  after: ReturnType<typeof job>[],
  completeness: 'complete' | 'incomplete' | 'failed' = 'complete',
) =>
  compareHelmJobRetryLimitDrift({
    before: { completeness, workloads: before },
    after: { completeness: 'complete', workloads: after },
  });

describe('Helm Job retry limit drift', () => {
  it('reports reduced explicit limits, including zero, with both render locations', () => {
    expect(
      compare([job('batch', 5, 'templates/a.yaml', 0)], [job('batch', 0, 'templates/b.yaml', 2)])
        .findings,
    ).toEqual([
      {
        code: 'backoff-limit-reduced',
        apiVersion: 'batch/v1',
        kind: 'Job',
        name: 'batch',
        before: { value: 5, templatePath: 'templates/a.yaml', documentIndex: 0 },
        after: { value: 0, templatePath: 'templates/b.yaml', documentIndex: 2 },
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('handles CronJobs, namespaces, and reordered templates by workload identity', () => {
    const result = compare(
      [
        job('cron', 4, 'templates/old.yaml', 8, { kind: 'CronJob', namespace: 'prod' }),
        job('same', 0, 'x', 0),
      ],
      [
        job('same', 0, 'z', 7),
        job('cron', 2, 'templates/new.yaml', 1, { kind: 'CronJob', namespace: 'prod' }),
      ],
    );
    expect(result.findings.map((f) => [f.name, f.before.value, f.after.value])).toEqual([
      ['cron', 4, 2],
    ]);
    expect(result.diagnostics).toEqual([]);
  });

  it('ignores unchanged zero, raised limits, missing fields, and nonmatching identities', () => {
    const result = compare(
      [
        job('zero', 0, 'a', 0),
        job('raised', 2, 'a', 1),
        job('missing', undefined, 'a', 2),
        job('ns', 5, 'a', 3, { namespace: 'one' }),
      ],
      [
        job('zero', 0, 'b', 3),
        job('raised', 4, 'b', 4),
        job('missing', 0, 'b', 5),
        job('ns', 2, 'b', 6, { namespace: 'two' }),
      ],
    );
    expect(result.findings).toEqual([]);
    expect(result.diagnostics).toEqual([]);
    expect(result.status).toBe('complete');
  });

  it('does not compare Jobs with per-index retry overrides and explains exclusions', () => {
    const result = compare(
      [job('indexed', 5, 'a', 0, { backoffLimitPerIndex: 1 })],
      [job('indexed', 2, 'b', 0, { backoffLimitPerIndex: 1 })],
    );
    expect(result.findings).toEqual([]);
    expect(result.diagnostics[0]?.code).toBe('unsupported-per-index-semantics');
  });

  it('marks incomplete inputs inconclusive and emits no clean comparison', () => {
    for (const completeness of ['incomplete', 'failed'] as const) {
      const result = compare([job('x', 5, 'a', 0)], [job('x', 1, 'b', 0)], completeness);
      expect(result.status).toBe('inconclusive');
      expect(result.findings).toEqual([]);
      expect(result.diagnostics).toEqual([
        { code: 'render-unavailable', side: 'before', evidenceLevel: 'static_tool' },
      ]);
    }
  });
});
