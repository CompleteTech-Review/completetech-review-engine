import { describe, expect, it } from 'vitest';
import { compareHelmCronJobSuspension } from '../src/helm-cronjob-suspension.js';
import type {
  HelmRenderCompleteness,
  HelmTemplateInventory,
} from '../src/helm-render-inventory.js';
import type { ManifestReportEntry, ManifestResource } from '../src/manifest-validation-evidence.js';

const chart = { name: 'shop', version: '2.1.0' };
const resource = (documentIndex: number, name: string, namespace?: string): ManifestResource => ({
  documentIndex,
  apiVersion: 'batch/v1',
  kind: 'CronJob',
  name,
  ...(namespace === undefined ? {} : { namespace }),
});
const render = (
  templates: readonly HelmTemplateInventory[],
  completeness: HelmRenderCompleteness = 'complete',
) => ({
  chart,
  renderRevision: 'render-1',
  completeness,
  templates,
  validation: { chart, renderRevision: 'render-1', report: [] as readonly ManifestReportEntry[] },
});
const template = (path: string, ...documents: ManifestResource[]): HelmTemplateInventory => ({
  path,
  documents,
});
const observation = (templatePath: string, documentIndex: number, suspend?: boolean) => ({
  templatePath,
  documentIndex,
  ...(suspend === undefined ? {} : { suspend }),
});
const compare = (
  beforeDocs: readonly HelmTemplateInventory[],
  afterDocs: readonly HelmTemplateInventory[],
  beforeSpecs: readonly ReturnType<typeof observation>[],
  afterSpecs: readonly ReturnType<typeof observation>[],
  beforeCompleteness: HelmRenderCompleteness = 'complete',
  afterCompleteness: HelmRenderCompleteness = 'complete',
) =>
  compareHelmCronJobSuspension({
    before: render(beforeDocs, beforeCompleteness),
    after: render(afterDocs, afterCompleteness),
    beforeSpecs,
    afterSpecs,
  });

describe('Helm CronJob suspension comparison', () => {
  it('accepts inventory paths with leading underscores or dots and paths up to 512 characters', () => {
    for (const path of ['_jobs/cron.yaml', '.jobs/cron.yaml', `charts/${'a'.repeat(505)}`]) {
      const result = compare(
        [template(path, resource(0, 'job'))],
        [template(path, resource(0, 'job'))],
        [observation(path, 0, false)],
        [observation(path, 0, true)],
      );
      expect(result.changes).toEqual([
        expect.objectContaining({
          name: 'job',
          before: { templatePath: path, documentIndex: 0 },
          after: { templatePath: path, documentIndex: 0 },
        }),
      ]);
    }
  });

  it('reports explicit false becoming true and confirmed omitted suspend becoming true', () => {
    const result = compare(
      [template('templates/jobs.yaml', resource(0, 'explicit'), resource(1, 'defaulted'))],
      [template('templates/jobs.yaml', resource(0, 'explicit'), resource(1, 'defaulted'))],
      [observation('templates/jobs.yaml', 0, false), observation('templates/jobs.yaml', 1)],
      [observation('templates/jobs.yaml', 0, true), observation('templates/jobs.yaml', 1, true)],
    );

    expect(result.changes).toHaveLength(2);
    expect(result.changes.map((change) => change.name)).toEqual(['defaulted', 'explicit']);
    expect(result.changes[0]).toMatchObject({ beforeSuspend: false, afterSuspend: true });
    expect(result.evidenceCeiling).toBe('static_tool');
  });

  it('does not report resumed, already suspended, or replacement-name schedules', () => {
    const result = compare(
      [
        template(
          'templates/a.yaml',
          resource(0, 'resume'),
          resource(1, 'stays'),
          resource(2, 'old'),
        ),
      ],
      [
        template(
          'templates/a.yaml',
          resource(0, 'resume'),
          resource(1, 'stays'),
          resource(2, 'new'),
        ),
      ],
      [
        observation('templates/a.yaml', 0, true),
        observation('templates/a.yaml', 1, true),
        observation('templates/a.yaml', 2, false),
      ],
      [
        observation('templates/a.yaml', 0, false),
        observation('templates/a.yaml', 1, true),
        observation('templates/a.yaml', 2, true),
      ],
    );

    expect(result.changes).toEqual([]);
    expect(result.unassessed).toEqual([]);
  });

  it('matches by kind, namespace, and name regardless of document order', () => {
    const result = compare(
      [template('templates/a.yaml', resource(0, 'job', 'prod'), resource(1, 'job', 'dev'))],
      [template('templates/a.yaml', resource(0, 'job', 'dev'), resource(1, 'job', 'prod'))],
      [observation('templates/a.yaml', 0, false), observation('templates/a.yaml', 1, false)],
      [observation('templates/a.yaml', 0, false), observation('templates/a.yaml', 1, true)],
    );

    expect(result.changes).toHaveLength(1);
    expect(result.changes[0]).toMatchObject({
      namespace: 'prod',
      name: 'job',
      beforeSuspend: false,
      afterSuspend: true,
    });
    expect(result.changes[0]?.before).toEqual({
      templatePath: 'templates/a.yaml',
      documentIndex: 0,
    });
    expect(result.changes[0]?.after).toEqual({
      templatePath: 'templates/a.yaml',
      documentIndex: 1,
    });
  });

  it('reports duplicate identities by revision and does not compare them', () => {
    const result = compare(
      [
        template('templates/a.yaml', resource(0, 'job')),
        template('templates/b.yaml', resource(4, 'job')),
      ],
      [template('templates/c.yaml', resource(2, 'job'))],
      [observation('templates/a.yaml', 0, false), observation('templates/b.yaml', 4, false)],
      [observation('templates/c.yaml', 2, true)],
    );

    expect(result.changes).toEqual([]);
    expect(result.duplicates).toEqual([
      {
        revision: 'before',
        apiVersion: 'batch/v1',
        kind: 'CronJob',
        name: 'job',
        locations: [
          { templatePath: 'templates/a.yaml', documentIndex: 0 },
          { templatePath: 'templates/b.yaml', documentIndex: 4 },
        ],
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('distinguishes unavailable spec metadata from a confirmed omitted suspend field', () => {
    const result = compare(
      [template('templates/a.yaml', resource(0, 'unknown'), resource(1, 'defaulted'))],
      [template('templates/a.yaml', resource(0, 'unknown'), resource(1, 'defaulted'))],
      [observation('templates/a.yaml', 1)],
      [observation('templates/a.yaml', 0, true), observation('templates/a.yaml', 1, true)],
    );

    expect(result.changes.map((change) => change.name)).toEqual(['defaulted']);
    expect(result.unassessed).toEqual([
      expect.objectContaining({ name: 'unknown', reason: 'before-spec-unavailable' }),
    ]);
  });

  it('marks failed and incomplete renders inconclusive without change findings', () => {
    for (const state of ['failed', 'incomplete'] as const) {
      const result = compare(
        [template('templates/a.yaml', resource(0, 'job'))],
        [template('templates/a.yaml', resource(0, 'job'))],
        [observation('templates/a.yaml', 0, false)],
        [observation('templates/a.yaml', 0, true)],
        state,
        'complete',
      );
      expect(result.status).toBe('inconclusive');
      expect(result.changes).toEqual([]);
      expect(result.diagnostics).toEqual([
        {
          code: 'render-unavailable',
          revision: 'before',
          completeness: state,
          evidenceLevel: 'static_tool',
        },
      ]);
    }
  });
});
