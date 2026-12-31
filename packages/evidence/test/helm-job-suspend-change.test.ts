import { describe, expect, it } from 'vitest';
import {
  compareHelmJobSuspendChanges,
  type HelmJobSuspendDocument,
} from '../src/helm-job-suspend-change.js';

const chart = { name: 'shop', version: '1.0.0' };
type JobInput = {
  name: string;
  namespace?: string;
  suspend?: unknown;
  path: string;
  index: number;
};
const inventory = (
  revision: string,
  jobs: JobInput[],
  completeness: 'complete' | 'incomplete' = 'complete',
) => ({
  chart,
  renderRevision: revision,
  completeness,
  templates: [
    ...jobs
      .reduce((groups, job) => {
        const documents = groups.get(job.path) ?? [];
        documents.push({
          documentIndex: job.index,
          apiVersion: 'batch/v1',
          kind: 'Job',
          name: job.name,
          ...(job.namespace === undefined ? {} : { namespace: job.namespace }),
        });
        groups.set(job.path, documents);
        return groups;
      }, new Map<string, { documentIndex: number; apiVersion: string; kind: string; name: string; namespace?: string }[]>())
      .entries(),
  ].map(([path, documents]) => ({ path, documents })),
  validation: { chart, renderRevision: revision, report: [] },
});
const docs = (jobs: JobInput[]): HelmJobSuspendDocument[] =>
  jobs.map(({ path, index, suspend }) => ({ templatePath: path, documentIndex: index, suspend }));
const run = (
  before: JobInput[],
  after: JobInput[],
  opts: {
    beforeComplete?: 'complete' | 'incomplete';
    afterComplete?: 'complete' | 'incomplete';
    contexts?: [string, string];
  } = {},
) =>
  compareHelmJobSuspendChanges({
    before: inventory('before', before, opts.beforeComplete),
    after: inventory('after', after, opts.afterComplete),
    beforeDocuments: docs(before),
    afterDocuments: docs(after),
    renderContext: {
      before: opts.contexts?.[0] ?? 'values-a',
      after: opts.contexts?.[1] ?? 'values-a',
    },
  });
const item = (
  name: string,
  path: string,
  index: number,
  suspend?: unknown,
  namespace = 'demo',
): JobInput => ({
  name,
  namespace,
  path,
  index,
  ...(suspend === undefined ? {} : { suspend }),
});

describe('Helm Job suspend changes', () => {
  it('finds explicit and omitted false transitioning to true with source attribution', () => {
    const before = [
      item('explicit', 'templates/a.yaml', 0, false),
      item('defaulted', 'templates/b.yaml', 1),
    ];
    const after = [
      item('explicit', 'templates/a.yaml', 0, true),
      item('defaulted', 'templates/b.yaml', 1, true),
    ];
    const result = run(before, after);
    expect(
      result.changes.map(({ name, before: prior, after: current }) => [name, prior, current]),
    ).toEqual([
      [
        'explicit',
        { templatePath: 'templates/a.yaml', documentIndex: 0 },
        { templatePath: 'templates/a.yaml', documentIndex: 0 },
      ],
      [
        'defaulted',
        { templatePath: 'templates/b.yaml', documentIndex: 1 },
        { templatePath: 'templates/b.yaml', documentIndex: 1 },
      ],
    ]);
    expect(result.evidenceCeiling).toBe('static_tool');
  });

  it('ignores resumed and already suspended Jobs and newly introduced Jobs', () => {
    const before = [
      item('resume', 'templates/jobs.yaml', 0, true),
      item('stays', 'templates/jobs.yaml', 1, true),
    ];
    const after = [
      item('resume', 'templates/jobs.yaml', 1, false),
      item('stays', 'templates/jobs.yaml', 0, true),
      item('new', 'templates/jobs.yaml', 2, true),
    ];
    expect(run(before, after).changes).toEqual([]);
  });

  it('matches by namespace and name across reordered documents', () => {
    const before = [
      item('batch', 'templates/jobs.yaml', 0, false, 'blue'),
      item('batch', 'templates/jobs.yaml', 1, false, 'green'),
    ];
    const after = [
      item('batch', 'templates/jobs.yaml', 0, true, 'green'),
      item('batch', 'templates/jobs.yaml', 1, false, 'blue'),
    ];
    const result = run(before, after);
    expect(result.changes).toHaveLength(1);
    expect(result.changes[0]).toMatchObject({
      namespace: 'green',
      before: { documentIndex: 1 },
      after: { documentIndex: 0 },
    });
  });

  it('does not treat CronJob templates as Jobs', () => {
    const cron = (path: string, revision: string) => ({
      chart,
      renderRevision: revision,
      completeness: 'complete' as const,
      templates: [
        {
          path,
          documents: [
            {
              documentIndex: 0,
              apiVersion: 'batch/v1',
              kind: 'CronJob',
              name: 'cron',
              namespace: 'demo',
            },
          ],
        },
      ],
      validation: { chart, renderRevision: revision, report: [] },
    });
    const result = compareHelmJobSuspendChanges({
      before: cron('templates/cron.yaml', 'before'),
      after: cron('templates/cron.yaml', 'after'),
      beforeDocuments: [{ templatePath: 'templates/cron.yaml', documentIndex: 0, suspend: false }],
      afterDocuments: [{ templatePath: 'templates/cron.yaml', documentIndex: 0, suspend: true }],
      renderContext: { before: 'values-a', after: 'values-a' },
    });
    expect(result.changes).toEqual([]);
  });

  it('leaves duplicate identities, incomplete renders, changed contexts, and invalid flags inconclusive', () => {
    const oneBefore = [item('same', 'templates/a.yaml', 0, false)];
    const duplicate = [...oneBefore, item('same', 'templates/b.yaml', 1, false)];
    expect(run(duplicate, [item('same', 'templates/a.yaml', 0, true)]).diagnostics[0]?.code).toBe(
      'duplicate-job-identity',
    );
    expect(
      run(oneBefore, [item('same', 'templates/a.yaml', 0, true)], { afterComplete: 'incomplete' })
        .changes,
    ).toEqual([]);
    expect(
      run(oneBefore, [item('same', 'templates/a.yaml', 0, true)], {
        contexts: ['values-a', 'values-b'],
      }).diagnostics[0]?.code,
    ).toBe('incomparable-render-context');
    const malformed = run(oneBefore, [item('same', 'templates/a.yaml', 0, 'true')]);
    expect(malformed.changes).toEqual([]);
    expect(malformed.unassessed[0]?.code).toBe('invalid-suspend-value');
  });
});
