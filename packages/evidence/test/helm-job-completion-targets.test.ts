import { describe, expect, it } from 'vitest';
import {
  HELM_JOB_COMPLETION_TARGET_LIMITS,
  checkHelmJobCompletionTargets,
  type HelmJobCompletionTargetDocument,
} from '../src/helm-job-completion-targets.js';

type JobDocOverrides = {
  [K in keyof HelmJobCompletionTargetDocument]?: HelmJobCompletionTargetDocument[K] | undefined;
};

const jobDoc = (overrides: JobDocOverrides = {}): HelmJobCompletionTargetDocument => {
  const doc: Record<string, unknown> = {
    documentIndex: 0,
    apiVersion: 'batch/v1',
    kind: 'Job',
    name: 'migrate-db',
    namespace: 'demo',
    completionMode: 'NonIndexed',
    completions: 1,
    parallelism: 0,
    suspend: false,
  };
  for (const [key, value] of Object.entries(overrides)) {
    if (value === undefined) delete doc[key];
    else doc[key] = value;
  }
  return doc as unknown as HelmJobCompletionTargetDocument;
};

const run = (
  documents: readonly HelmJobCompletionTargetDocument[],
  completeness: 'complete' | 'incomplete' | 'failed' = 'complete',
  path = 'templates/job.yaml',
) =>
  checkHelmJobCompletionTargets({
    completeness,
    templates: [{ path, documents }],
  });

describe('Helm Job completion target checks', () => {
  it('flags an ordinary non-suspended job with remaining work and zero parallelism', () => {
    const result = run([jobDoc({ name: 'backfill', namespace: 'batch', completions: 3 })]);

    expect(result.status).toBe('complete');
    expect(result.evidenceCeiling).toBe('static_tool');
    expect(result.diagnostics).toEqual([]);
    expect(result.suspended).toEqual([]);
    expect(result.uncertain).toEqual([]);
    expect(result.findings).toEqual([
      {
        templatePath: 'templates/job.yaml',
        documentIndex: 0,
        namespace: 'batch',
        job: 'backfill',
        apiVersion: 'batch/v1',
        kind: 'Job',
        completionMode: 'NonIndexed',
        completions: 3,
        parallelism: 0,
        suspend: false,
        status: 'stalled',
        reason: 'zero-parallelism',
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('separates intentional suspension from a zero worker setting', () => {
    const result = run([
      jobDoc({ documentIndex: 0, name: 'paused-zero', parallelism: 0, suspend: true }),
      jobDoc({ documentIndex: 1, name: 'paused-active', parallelism: 2, suspend: true }),
      jobDoc({ documentIndex: 2, name: 'stalled-job', parallelism: 0, suspend: false }),
    ]);

    expect(result.findings.map((entry) => entry.job)).toEqual(['stalled-job']);
    expect(result.suspended.map((entry) => [entry.job, entry.reason])).toEqual([
      ['paused-active', 'explicitly-suspended'],
      ['paused-zero', 'explicitly-suspended'],
    ]);
  });

  it('records active positive parallelism without raising a finding', () => {
    const result = run([jobDoc({ parallelism: 2, suspend: false })]);

    expect(result.findings).toEqual([]);
    expect(result.suspended).toEqual([]);
    expect(result.uncertain).toEqual([]);
    expect(result.observations).toMatchObject([
      { job: 'migrate-db', status: 'active', reason: 'positive-parallelism' },
    ]);
  });

  it('treats a zero completion target as having no remaining work', () => {
    const result = run([jobDoc({ completions: 0, parallelism: 0, suspend: false })]);

    expect(result.findings).toEqual([]);
    expect(result.suspended).toEqual([]);
    expect(result.uncertain).toEqual([]);
    expect(result.observations).toMatchObject([
      { job: 'migrate-db', status: 'no-target', reason: 'zero-completion-target' },
    ]);
  });

  it('treats omitted completionMode as NonIndexed and keeps unsupported modes or missing values uncertain', () => {
    const result = run([
      jobDoc({ documentIndex: 0, name: 'default-mode', completionMode: undefined }),
      jobDoc({ documentIndex: 1, name: 'indexed-job', completionMode: 'Indexed' }),
      jobDoc({ documentIndex: 2, name: 'no-completions', completions: undefined }),
      jobDoc({ documentIndex: 3, name: 'no-parallelism', parallelism: undefined }),
      jobDoc({ documentIndex: 4, name: 'no-suspend', suspend: undefined }),
    ]);

    expect(result.findings.map((entry) => entry.job)).toEqual(['default-mode']);
    expect(result.uncertain.map((entry) => [entry.job, entry.reason])).toEqual([
      ['indexed-job', 'unsupported-completion-mode'],
      ['no-completions', 'missing-effective-count'],
      ['no-parallelism', 'missing-effective-count'],
      ['no-suspend', 'missing-suspend-state'],
    ]);
  });

  it('preserves attribution when namespace is omitted', () => {
    const result = run([jobDoc({ namespace: undefined, name: 'cluster-job' })]);

    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]).not.toHaveProperty('namespace');
    expect(result.findings[0]).toMatchObject({
      templatePath: 'templates/job.yaml',
      documentIndex: 0,
      job: 'cluster-job',
    });
  });

  it('withholds observations and findings for incomplete or failed inventories', () => {
    for (const completeness of ['incomplete', 'failed'] as const) {
      expect(run([jobDoc()], completeness)).toEqual({
        completeness,
        status: 'inconclusive',
        observations: [],
        findings: [],
        suspended: [],
        uncertain: [],
        diagnostics: [
          {
            code: 'render-unavailable',
            completeness,
            evidenceLevel: 'static_tool',
          },
        ],
        evidenceCeiling: 'static_tool',
      });
    }
  });

  it('produces identical output for reordered templates and documents', () => {
    const first = checkHelmJobCompletionTargets({
      completeness: 'complete',
      templates: [
        {
          path: 'templates/b.yaml',
          documents: [
            jobDoc({ documentIndex: 1, name: 'zeta', namespace: 'ns-b' }),
            jobDoc({ documentIndex: 0, name: 'alpha', namespace: 'ns-b' }),
          ],
        },
        {
          path: 'templates/a.yaml',
          documents: [jobDoc({ documentIndex: 0, name: 'beta', namespace: 'ns-a' })],
        },
      ],
    });

    const second = checkHelmJobCompletionTargets({
      completeness: 'complete',
      templates: [
        {
          path: 'templates/a.yaml',
          documents: [jobDoc({ documentIndex: 0, name: 'beta', namespace: 'ns-a' })],
        },
        {
          path: 'templates/b.yaml',
          documents: [
            jobDoc({ documentIndex: 0, name: 'alpha', namespace: 'ns-b' }),
            jobDoc({ documentIndex: 1, name: 'zeta', namespace: 'ns-b' }),
          ],
        },
      ],
    });

    expect(first).toEqual(second);
    expect(first.findings.map((entry) => [entry.namespace, entry.job])).toEqual([
      ['ns-a', 'beta'],
      ['ns-b', 'alpha'],
      ['ns-b', 'zeta'],
    ]);
  });

  it('rejects malformed inputs, duplicate entries and oversized inventories', () => {
    expect(() =>
      checkHelmJobCompletionTargets({
        completeness: 'complete',
        templates: [{ path: '../escape.yaml', documents: [] }],
      }),
    ).toThrow('invalid normalized input');

    expect(() => run([jobDoc({ documentIndex: -1 })])).toThrow('invalid normalized input');

    expect(() => run([jobDoc({ completions: -1 })])).toThrow('invalid normalized input');

    expect(() => run([jobDoc({ parallelism: 1.5 })])).toThrow('invalid normalized input');

    expect(() => run([jobDoc({ suspend: 'false' as unknown as boolean })])).toThrow(
      'invalid normalized input',
    );

    expect(() => run([jobDoc({ kind: 'CronJob' as unknown as 'Job' })])).toThrow(
      'invalid normalized input',
    );

    expect(() => run([jobDoc({ apiVersion: 'v1' as unknown as 'batch/v1' })])).toThrow(
      'invalid normalized input',
    );

    expect(() =>
      run([
        jobDoc({ documentIndex: 0, name: 'job-a' }),
        jobDoc({ documentIndex: 0, name: 'job-b' }),
      ]),
    ).toThrow('invalid normalized input');

    expect(() =>
      run([
        jobDoc({ documentIndex: 0, name: 'same-job', namespace: 'demo' }),
        jobDoc({ documentIndex: 1, name: 'same-job', namespace: 'demo' }),
      ]),
    ).toThrow('invalid normalized input');

    expect(() =>
      checkHelmJobCompletionTargets({
        completeness: 'complete',
        templates: Array.from(
          { length: HELM_JOB_COMPLETION_TARGET_LIMITS.maxTemplates + 1 },
          (_, index) => ({
            path: `templates/job-${index}.yaml`,
            documents: [],
          }),
        ),
      }),
    ).toThrow('invalid normalized input');

    expect(() =>
      run(
        Array.from({ length: HELM_JOB_COMPLETION_TARGET_LIMITS.maxDocuments + 1 }, (_, index) =>
          jobDoc({ documentIndex: index, name: `job-${index}` }),
        ),
      ),
    ).toThrow('invalid normalized input');
  });
});
