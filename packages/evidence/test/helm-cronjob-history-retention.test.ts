import { describe, expect, it } from 'vitest';
import { compareHelmCronJobHistoryRetention } from '../src/helm-cronjob-history-retention.js';
import { projectHelmRenderInventory } from '../src/helm-render-inventory.js';

const chart = { name: 'shop', version: '1.0.0' };
const cron = (documentIndex: number, name = 'nightly', namespace = 'ops') => ({
  documentIndex,
  apiVersion: 'batch/v1',
  kind: 'CronJob',
  name,
  namespace,
});
const project = (
  revision: string,
  docs: ReturnType<typeof cron>[],
  completeness: 'complete' | 'incomplete' = 'complete',
) =>
  projectHelmRenderInventory({
    chart,
    renderRevision: revision,
    completeness,
    templates: [{ path: 'templates/jobs.yaml', documents: docs }],
    validation: { chart, renderRevision: revision, report: [] },
  });
const binding = (
  documentIndex: number,
  successfulJobsHistoryLimit?: unknown,
  failedJobsHistoryLimit?: unknown,
) => ({
  templatePath: 'templates/jobs.yaml',
  documentIndex,
  successfulJobsHistoryLimit,
  failedJobsHistoryLimit,
});
const compare = (
  before: ReturnType<typeof project>,
  after: ReturnType<typeof project>,
  beforeDocuments = [binding(0, 3, 1)],
  afterDocuments = [binding(0, 3, 1)],
) =>
  compareHelmCronJobHistoryRetention({
    before,
    after,
    beforeDocuments,
    afterDocuments,
    renderContext: { before: 'prod-values', after: 'prod-values' },
  });

describe('Helm CronJob history retention comparison', () => {
  it('compares success and failure independently and distinguishes zero from a retained reduction', () => {
    const result = compare(
      project('old', [cron(0)]),
      project('new', [cron(0)]),
      [binding(0, 4, 5)],
      [binding(0, 0, 2)],
    );
    expect(
      result.changes.map(({ field, code, before, after }) => [field, code, before, after]),
    ).toEqual([
      ['successfulJobsHistoryLimit', 'history-retention-reduced-to-zero', 4, 0],
      ['failedJobsHistoryLimit', 'history-retention-reduced', 5, 2],
    ]);
    expect(result.changes[0]?.beforeLocation).toEqual({
      templatePath: 'templates/jobs.yaml',
      documentIndex: 0,
    });
    expect(result.evidenceCeiling).toBe('static_tool');
  });

  it('does not hide a reduction in one field behind an increase in the other', () => {
    const result = compare(
      project('old', [cron(0)]),
      project('new', [cron(0)]),
      [binding(0, 2, 1)],
      [binding(0, 3, 0)],
    );
    expect(result.changes.map((change) => [change.field, change.before, change.after])).toEqual([
      ['failedJobsHistoryLimit', 1, 0],
    ]);
  });

  it('does not report gains, unchanged values, first introductions, removals or renamed CronJobs', () => {
    expect(
      compare(
        project('a', [cron(0)]),
        project('b', [cron(0)]),
        [binding(0, 1, 0)],
        [binding(0, 3, 1)],
      ).changes,
    ).toEqual([]);
    expect(
      compare(
        project('a', [cron(0)]),
        project('b', [cron(0, 'renamed')]),
        [binding(0, 5, 5)],
        [binding(0, 0, 0)],
      ).changes,
    ).toEqual([]);
    expect(compare(project('a', [cron(0)]), project('b', [])).changes).toEqual([]);
    expect(
      compare(project('a', []), project('b', [cron(0)]), [], [binding(0, 0, 0)]).changes,
    ).toEqual([]);
  });

  it('matches effective namespace and name across template moves and document index changes', () => {
    const moved = projectHelmRenderInventory({
      chart,
      renderRevision: 'new',
      completeness: 'complete',
      templates: [{ path: 'templates/moved.yaml', documents: [cron(7)] }],
      validation: { chart, renderRevision: 'new', report: [] },
    });
    const result = compare(
      project('old', [cron(0)]),
      moved,
      [binding(0, 4, 4)],
      [
        {
          templatePath: 'templates/moved.yaml',
          documentIndex: 7,
          successfulJobsHistoryLimit: 1,
          failedJobsHistoryLimit: 4,
        },
      ],
    );
    expect(result.changes).toHaveLength(1);
    expect(result.changes[0]?.beforeLocation).toEqual({
      templatePath: 'templates/jobs.yaml',
      documentIndex: 0,
    });
    expect(result.changes[0]?.afterLocation).toEqual({
      templatePath: 'templates/moved.yaml',
      documentIndex: 7,
    });
  });

  it('requires effective values and rejects invalid integers and duplicate source bindings', () => {
    const inventory = project('same', [cron(0)]);
    expect(
      compare(inventory, inventory, [binding(0)], [binding(0, 2, 1)]).unresolved,
    ).toContainEqual({
      code: 'missing-effective-value',
      side: 'before',
      location: { templatePath: 'templates/jobs.yaml', documentIndex: 0 },
      field: 'successfulJobsHistoryLimit',
    });
    expect(
      compare(inventory, inventory, [binding(0, -1, 1)], [binding(0, 2, 1)]).unresolved,
    ).toContainEqual({
      code: 'invalid-effective-value',
      side: 'before',
      location: { templatePath: 'templates/jobs.yaml', documentIndex: 0 },
      field: 'successfulJobsHistoryLimit',
    });
    expect(() =>
      compare(inventory, inventory, [binding(0, 2, 1), binding(0, 3, 1)], [binding(0, 2, 1)]),
    ).toThrow();
  });

  it('does not infer losses from partial inventories or mismatched render contexts', () => {
    const old = project('old', [cron(0)]);
    expect(compare(old, project('new', [], 'incomplete')).unresolved).toEqual([
      { code: 'render-unavailable' },
    ]);
    const result = compareHelmCronJobHistoryRetention({
      before: old,
      after: project('new', []),
      beforeDocuments: [binding(0, 3, 1)],
      afterDocuments: [],
      renderContext: { before: 'one', after: 'two' },
    });
    expect(result.changes).toEqual([]);
    expect(result.unresolved).toEqual([{ code: 'incomparable-render-context' }]);
  });
});
