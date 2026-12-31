import { describe, expect, it } from 'vitest';
import {
  compareHelmCronJobConcurrency,
  type HelmCronJobDocument,
  type HelmCronJobRenderRevision,
} from '../src/helm-cronjob-concurrency.js';

const chart = { name: 'jobs', version: '1.2.0' };

const cronJob = (
  documentIndex: number,
  name: string,
  options: {
    namespace?: string;
    concurrencyPolicy?: unknown;
    omitSpec?: boolean;
    apiVersion?: string;
    kind?: string;
  } = {},
): HelmCronJobDocument => ({
  documentIndex,
  apiVersion: options.apiVersion ?? 'batch/v1',
  kind: options.kind ?? 'CronJob',
  name,
  ...(options.namespace === undefined ? {} : { namespace: options.namespace }),
  ...(options.omitSpec
    ? {}
    : {
        spec:
          options.concurrencyPolicy === undefined
            ? {}
            : { concurrencyPolicy: options.concurrencyPolicy },
      }),
});

const revision = (
  renderRevision: string,
  documents: HelmCronJobDocument[],
  options: {
    completeness?: 'complete' | 'incomplete' | 'failed';
    path?: string;
    chartName?: string;
    chartVersion?: string;
    templates?: HelmCronJobRenderRevision['templates'];
  } = {},
): HelmCronJobRenderRevision => ({
  chart: {
    name: options.chartName ?? chart.name,
    version: options.chartVersion ?? chart.version,
  },
  renderRevision,
  completeness: options.completeness ?? 'complete',
  templates: options.templates ?? [{ path: options.path ?? 'templates/cronjob.yaml', documents }],
});

describe('Helm CronJob concurrency policy comparison', () => {
  it('distinguishes a move to Allow from a transition between Forbid and Replace', () => {
    const result = compareHelmCronJobConcurrency({
      before: revision(
        'rev-1',
        [
          cronJob(0, 'nightly-report', { namespace: 'ops', concurrencyPolicy: 'Forbid' }),
          cronJob(1, 'cache-sync', { namespace: 'ops', concurrencyPolicy: 'Forbid' }),
          cronJob(2, 'cleanup', { namespace: 'ops', concurrencyPolicy: 'Allow' }),
        ],
        { path: 'templates/before.yaml' },
      ),
      after: revision(
        'rev-2',
        [
          cronJob(3, 'nightly-report', { namespace: 'ops', concurrencyPolicy: 'Allow' }),
          cronJob(4, 'cache-sync', { namespace: 'ops', concurrencyPolicy: 'Replace' }),
          cronJob(5, 'cleanup', { namespace: 'ops', concurrencyPolicy: 'Forbid' }),
        ],
        { path: 'templates/after.yaml' },
      ),
    });

    expect(result.evidenceCeiling).toBe('static_tool');
    expect(result.diagnostics).toEqual([]);
    expect(result.changes).toEqual([
      {
        code: 'concurrency-policy-changed-between-forbid-and-replace',
        apiVersion: 'batch/v1',
        kind: 'CronJob',
        name: 'cache-sync',
        namespace: 'ops',
        beforePolicy: 'Forbid',
        afterPolicy: 'Replace',
        beforeDefaulted: false,
        afterDefaulted: false,
        beforeSource: { templatePath: 'templates/before.yaml', documentIndex: 1 },
        afterSource: { templatePath: 'templates/after.yaml', documentIndex: 4 },
        evidenceLevel: 'static_tool',
      },
      {
        code: 'concurrency-policy-restricted-from-allow',
        apiVersion: 'batch/v1',
        kind: 'CronJob',
        name: 'cleanup',
        namespace: 'ops',
        beforePolicy: 'Allow',
        afterPolicy: 'Forbid',
        beforeDefaulted: false,
        afterDefaulted: false,
        beforeSource: { templatePath: 'templates/before.yaml', documentIndex: 2 },
        afterSource: { templatePath: 'templates/after.yaml', documentIndex: 5 },
        evidenceLevel: 'static_tool',
      },
      {
        code: 'concurrency-policy-changed-to-allow',
        apiVersion: 'batch/v1',
        kind: 'CronJob',
        name: 'nightly-report',
        namespace: 'ops',
        beforePolicy: 'Forbid',
        afterPolicy: 'Allow',
        beforeDefaulted: false,
        afterDefaulted: false,
        beforeSource: { templatePath: 'templates/before.yaml', documentIndex: 0 },
        afterSource: { templatePath: 'templates/after.yaml', documentIndex: 3 },
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('treats omitted concurrencyPolicy as Allow in a complete manifest', () => {
    const result = compareHelmCronJobConcurrency({
      before: revision('rev-1', [
        cronJob(0, 'absent-to-explicit-allow', { namespace: 'default', omitSpec: true }),
        cronJob(1, 'explicit-allow-to-absent', {
          namespace: 'default',
          concurrencyPolicy: 'Allow',
        }),
        cronJob(2, 'absent-to-forbid', { namespace: 'default' }),
        cronJob(3, 'replace-to-absent', { namespace: 'default', concurrencyPolicy: 'Replace' }),
      ]),
      after: revision('rev-2', [
        cronJob(0, 'absent-to-explicit-allow', {
          namespace: 'default',
          concurrencyPolicy: 'Allow',
        }),
        cronJob(1, 'explicit-allow-to-absent', { namespace: 'default', omitSpec: true }),
        cronJob(2, 'absent-to-forbid', { namespace: 'default', concurrencyPolicy: 'Forbid' }),
        cronJob(3, 'replace-to-absent', { namespace: 'default' }),
      ]),
    });

    expect(result.diagnostics).toEqual([]);
    expect(result.changes).toEqual([
      {
        code: 'concurrency-policy-restricted-from-allow',
        apiVersion: 'batch/v1',
        kind: 'CronJob',
        name: 'absent-to-forbid',
        namespace: 'default',
        beforePolicy: 'Allow',
        afterPolicy: 'Forbid',
        beforeDefaulted: true,
        afterDefaulted: false,
        beforeSource: { templatePath: 'templates/cronjob.yaml', documentIndex: 2 },
        afterSource: { templatePath: 'templates/cronjob.yaml', documentIndex: 2 },
        evidenceLevel: 'static_tool',
      },
      {
        code: 'concurrency-policy-changed-to-allow',
        apiVersion: 'batch/v1',
        kind: 'CronJob',
        name: 'replace-to-absent',
        namespace: 'default',
        beforePolicy: 'Replace',
        afterPolicy: 'Allow',
        beforeDefaulted: false,
        afterDefaulted: true,
        beforeSource: { templatePath: 'templates/cronjob.yaml', documentIndex: 3 },
        afterSource: { templatePath: 'templates/cronjob.yaml', documentIndex: 3 },
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('ignores unchanged policies, non-CronJob resources, and unretained CronJobs', () => {
    const result = compareHelmCronJobConcurrency({
      before: revision('rev-1', [
        cronJob(0, 'steady-forbid', { namespace: 'apps', concurrencyPolicy: 'Forbid' }),
        cronJob(1, 'steady-replace', { namespace: 'apps', concurrencyPolicy: 'Replace' }),
        cronJob(2, 'removed-job', { namespace: 'apps', concurrencyPolicy: 'Forbid' }),
        cronJob(3, 'legacy-job', {
          namespace: 'apps',
          apiVersion: 'batch/v1beta1',
          concurrencyPolicy: 'Forbid',
        }),
        cronJob(4, 'web', { namespace: 'apps', apiVersion: 'apps/v1', kind: 'Deployment' }),
      ]),
      after: revision('rev-2', [
        cronJob(0, 'steady-forbid', { namespace: 'apps', concurrencyPolicy: 'Forbid' }),
        cronJob(1, 'steady-replace', { namespace: 'apps', concurrencyPolicy: 'Replace' }),
        cronJob(2, 'added-job', { namespace: 'apps', concurrencyPolicy: 'Allow' }),
        cronJob(3, 'legacy-job', {
          namespace: 'apps',
          apiVersion: 'batch/v1beta1',
          concurrencyPolicy: 'Allow',
        }),
        cronJob(4, 'web', { namespace: 'apps', apiVersion: 'apps/v1', kind: 'Deployment' }),
      ]),
    });

    expect(result.changes).toEqual([]);
    expect(result.diagnostics).toEqual([]);
    expect(result.evidenceCeiling).toBe('static_tool');
  });

  it('reports unknown concurrencyPolicy values as diagnostics without emitting changes', () => {
    const result = compareHelmCronJobConcurrency({
      before: revision('rev-1', [
        cronJob(0, 'bad-after', { namespace: 'ops', concurrencyPolicy: 'Forbid' }),
        cronJob(1, 'bad-before', { namespace: 'ops', concurrencyPolicy: 'Skip' }),
      ]),
      after: revision('rev-2', [
        cronJob(0, 'bad-after', { namespace: 'ops', concurrencyPolicy: 'Pause' }),
        cronJob(1, 'bad-before', { namespace: 'ops', concurrencyPolicy: 'Allow' }),
      ]),
    });

    expect(result.changes).toEqual([]);
    expect(result.diagnostics).toEqual([
      {
        code: 'unknown-concurrency-policy',
        revision: 'after',
        apiVersion: 'batch/v1',
        kind: 'CronJob',
        name: 'bad-after',
        namespace: 'ops',
        source: { templatePath: 'templates/cronjob.yaml', documentIndex: 0 },
        evidenceLevel: 'static_tool',
      },
      {
        code: 'unknown-concurrency-policy',
        revision: 'before',
        apiVersion: 'batch/v1',
        kind: 'CronJob',
        name: 'bad-before',
        namespace: 'ops',
        source: { templatePath: 'templates/cronjob.yaml', documentIndex: 1 },
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('reports duplicate CronJob identities as ambiguous diagnostics and skips them', () => {
    const result = compareHelmCronJobConcurrency({
      before: revision('rev-1', [], {
        templates: [
          {
            path: 'templates/b.yaml',
            documents: [cronJob(1, 'dup', { namespace: 'ops', concurrencyPolicy: 'Forbid' })],
          },
          {
            path: 'templates/a.yaml',
            documents: [cronJob(0, 'dup', { namespace: 'ops', concurrencyPolicy: 'Replace' })],
          },
          {
            path: 'templates/ok.yaml',
            documents: [cronJob(0, 'ok', { namespace: 'ops', concurrencyPolicy: 'Forbid' })],
          },
        ],
      }),
      after: revision('rev-2', [
        cronJob(0, 'dup', { namespace: 'ops', concurrencyPolicy: 'Allow' }),
        cronJob(1, 'ok', { namespace: 'ops', concurrencyPolicy: 'Allow' }),
      ]),
    });

    expect(result.changes.map((c) => c.name)).toEqual(['ok']);
    expect(result.diagnostics).toEqual([
      {
        code: 'ambiguous-cronjob-identity',
        revision: 'before',
        apiVersion: 'batch/v1',
        kind: 'CronJob',
        name: 'dup',
        namespace: 'ops',
        locations: [
          { templatePath: 'templates/a.yaml', documentIndex: 0 },
          { templatePath: 'templates/b.yaml', documentIndex: 1 },
        ],
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('returns render-unavailable for incomplete or failed renders', () => {
    const complete = revision('rev-1', [
      cronJob(0, 'job', { namespace: 'ops', concurrencyPolicy: 'Forbid' }),
    ]);

    for (const completeness of ['incomplete', 'failed'] as const) {
      const partial = revision('rev-2', [cronJob(0, 'job', { namespace: 'ops' })], {
        completeness,
      });
      const result = compareHelmCronJobConcurrency({ before: complete, after: partial });
      expect(result.changes).toEqual([]);
      expect(result.diagnostics).toEqual([
        { code: 'render-unavailable', evidenceLevel: 'static_tool' },
      ]);
      expect(result.evidenceCeiling).toBe('static_tool');
    }
  });

  it('keeps identical names across namespaces distinct and sorts output stably', () => {
    const result = compareHelmCronJobConcurrency({
      before: revision('rev-1', [
        cronJob(0, 'sync', { namespace: 'team-b', concurrencyPolicy: 'Forbid' }),
        cronJob(1, 'sync', { concurrencyPolicy: 'Forbid' }),
        cronJob(2, 'sync', { namespace: 'team-a', concurrencyPolicy: 'Forbid' }),
      ]),
      after: revision('rev-2', [
        cronJob(0, 'sync', { namespace: 'team-a', concurrencyPolicy: 'Allow' }),
        cronJob(1, 'sync', { concurrencyPolicy: 'Replace' }),
        cronJob(2, 'sync', { namespace: 'team-b', concurrencyPolicy: 'Forbid' }),
      ]),
    });

    expect(result.diagnostics).toEqual([]);
    expect(result.changes).toEqual([
      {
        code: 'concurrency-policy-changed-between-forbid-and-replace',
        apiVersion: 'batch/v1',
        kind: 'CronJob',
        name: 'sync',
        beforePolicy: 'Forbid',
        afterPolicy: 'Replace',
        beforeDefaulted: false,
        afterDefaulted: false,
        beforeSource: { templatePath: 'templates/cronjob.yaml', documentIndex: 1 },
        afterSource: { templatePath: 'templates/cronjob.yaml', documentIndex: 1 },
        evidenceLevel: 'static_tool',
      },
      {
        code: 'concurrency-policy-changed-to-allow',
        apiVersion: 'batch/v1',
        kind: 'CronJob',
        name: 'sync',
        namespace: 'team-a',
        beforePolicy: 'Forbid',
        afterPolicy: 'Allow',
        beforeDefaulted: false,
        afterDefaulted: false,
        beforeSource: { templatePath: 'templates/cronjob.yaml', documentIndex: 2 },
        afterSource: { templatePath: 'templates/cronjob.yaml', documentIndex: 0 },
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('rejects mismatched chart names and invalid document coordinates', () => {
    expect(() =>
      compareHelmCronJobConcurrency({
        before: revision('rev-1', []),
        after: revision('rev-2', [], { chartName: 'other' }),
      }),
    ).toThrow('invalid normalized input');

    expect(() =>
      compareHelmCronJobConcurrency({
        before: revision('rev-1', [cronJob(0, 'a'), cronJob(0, 'b')]),
        after: revision('rev-2', []),
      }),
    ).toThrow('invalid normalized input');
  });
});
