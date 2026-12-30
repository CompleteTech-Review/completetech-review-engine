import { describe, expect, it } from 'vitest';
import {
  compareHelmJobDeadlineDrift,
  type HelmJobDeadlineObservation,
} from '../src/helm-job-deadline-drift.js';
import { projectHelmRenderInventory } from '../src/helm-render-inventory.js';

const chart = { name: 'batch', version: '1.2.0' };

const resource = (
  kind: string,
  name: string,
  namespace = 'jobs',
  documentIndex = 0,
  apiVersion = 'batch/v1',
) => ({
  documentIndex,
  apiVersion,
  kind,
  name,
  namespace,
});

const project = (
  revision: string,
  templates: { path: string; documents: ReturnType<typeof resource>[] }[],
  completeness: 'complete' | 'incomplete' | 'failed' = 'complete',
) =>
  projectHelmRenderInventory({
    chart,
    renderRevision: revision,
    completeness,
    templates,
    validation: { chart, renderRevision: revision, report: [] },
  });

const observation = (
  kind: 'Job' | 'CronJob',
  name: string,
  activeDeadlineSeconds: number | null,
  options: {
    namespace?: string;
    apiVersion?: string;
    podActiveDeadlineSeconds?: number | null;
  } = {},
): HelmJobDeadlineObservation => ({
  apiVersion: options.apiVersion ?? 'batch/v1',
  kind,
  name,
  namespace: options.namespace ?? 'jobs',
  activeDeadlineSeconds,
  ...(options.podActiveDeadlineSeconds === undefined
    ? {}
    : { podActiveDeadlineSeconds: options.podActiveDeadlineSeconds }),
});

const compare = (
  before: ReturnType<typeof project>,
  after: ReturnType<typeof project>,
  beforeObservations: HelmJobDeadlineObservation[],
  afterObservations: HelmJobDeadlineObservation[],
  renderContext = { before: 'values-v1', after: 'values-v1' },
) =>
  compareHelmJobDeadlineDrift({
    before,
    after,
    beforeObservations,
    afterObservations,
    renderContext,
  });

describe('Helm job deadline drift', () => {
  it('flags newly shortened effective activeDeadlineSeconds with both source references', () => {
    const before = project('old', [
      { path: 'templates/before-job.yaml', documents: [resource('Job', 'migrate', 'jobs', 0)] },
    ]);
    const after = project('new', [
      { path: 'templates/after-job.yaml', documents: [resource('Job', 'migrate', 'jobs', 2)] },
    ]);

    const result = compare(
      before,
      after,
      [observation('Job', 'migrate', 600)],
      [observation('Job', 'migrate', 300)],
    );

    expect(result.shortened).toEqual([
      {
        code: 'active-deadline-shortened',
        apiVersion: 'batch/v1',
        kind: 'Job',
        name: 'migrate',
        namespace: 'jobs',
        beforeDeadlineSeconds: 600,
        afterDeadlineSeconds: 300,
        beforeSource: { templatePath: 'templates/before-job.yaml', documentIndex: 0 },
        afterSource: { templatePath: 'templates/after-job.yaml', documentIndex: 2 },
        evidenceLevel: 'static_tool',
      },
    ]);
    expect(result.gainedLimits).toEqual([]);
    expect(result.removedLimits).toEqual([]);
    expect(result.unassessed).toEqual([]);
    expect(result.diagnostics).toEqual([]);
    expect(result.evidenceCeiling).toBe('static_tool');
  });

  it('tracks explicitly unbounded jobs gaining a limit and removed limits separately', () => {
    const docs = [resource('Job', 'gained', 'jobs', 0), resource('CronJob', 'removed', 'jobs', 1)];
    const before = project('old', [{ path: 'templates/jobs.yaml', documents: docs }]);
    const after = project('new', [{ path: 'templates/jobs.yaml', documents: docs }]);

    const result = compare(
      before,
      after,
      [observation('Job', 'gained', null), observation('CronJob', 'removed', 900)],
      [observation('Job', 'gained', 300), observation('CronJob', 'removed', null)],
    );

    expect(result.shortened).toEqual([]);
    expect(result.gainedLimits).toEqual([
      {
        code: 'deadline-limit-added',
        apiVersion: 'batch/v1',
        kind: 'Job',
        name: 'gained',
        namespace: 'jobs',
        afterDeadlineSeconds: 300,
        beforeSource: { templatePath: 'templates/jobs.yaml', documentIndex: 0 },
        afterSource: { templatePath: 'templates/jobs.yaml', documentIndex: 0 },
        evidenceLevel: 'static_tool',
      },
    ]);
    expect(result.removedLimits).toEqual([
      {
        code: 'deadline-limit-removed',
        apiVersion: 'batch/v1',
        kind: 'CronJob',
        name: 'removed',
        namespace: 'jobs',
        beforeDeadlineSeconds: 900,
        beforeSource: { templatePath: 'templates/jobs.yaml', documentIndex: 1 },
        afterSource: { templatePath: 'templates/jobs.yaml', documentIndex: 1 },
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('is deterministic across reordered templates and reordered observations', () => {
    const before = project('old', [
      { path: 'templates/a.yaml', documents: [resource('Job', 'alpha', 'ns-a', 0)] },
      { path: 'templates/b.yaml', documents: [resource('CronJob', 'beta', 'ns-b', 1)] },
    ]);
    const after = project('new', [
      { path: 'templates/b.yaml', documents: [resource('CronJob', 'beta', 'ns-b', 0)] },
      { path: 'templates/a.yaml', documents: [resource('Job', 'alpha', 'ns-a', 1)] },
    ]);

    const first = compare(
      before,
      after,
      [
        observation('Job', 'alpha', 600, { namespace: 'ns-a' }),
        observation('CronJob', 'beta', 900, { namespace: 'ns-b' }),
      ],
      [
        observation('CronJob', 'beta', 450, { namespace: 'ns-b' }),
        observation('Job', 'alpha', 120, { namespace: 'ns-a' }),
      ],
    );
    const second = compare(
      before,
      after,
      [
        observation('CronJob', 'beta', 900, { namespace: 'ns-b' }),
        observation('Job', 'alpha', 600, { namespace: 'ns-a' }),
      ],
      [
        observation('Job', 'alpha', 120, { namespace: 'ns-a' }),
        observation('CronJob', 'beta', 450, { namespace: 'ns-b' }),
      ],
    );

    expect(first).toEqual(second);
    expect(first.shortened.map((item) => item.name)).toEqual(['beta', 'alpha']);
    expect(first.shortened[0]?.beforeSource).toEqual({
      templatePath: 'templates/b.yaml',
      documentIndex: 1,
    });
    expect(first.shortened[0]?.afterSource).toEqual({
      templatePath: 'templates/b.yaml',
      documentIndex: 0,
    });
  });

  it('distinguishes equal names across namespaces', () => {
    const docs = [resource('Job', 'cleanup', 'blue', 0), resource('Job', 'cleanup', 'green', 1)];
    const before = project('old', [{ path: 'templates/cleanup.yaml', documents: docs }]);
    const after = project('new', [{ path: 'templates/cleanup.yaml', documents: docs }]);

    const result = compare(
      before,
      after,
      [
        observation('Job', 'cleanup', 600, { namespace: 'blue' }),
        observation('Job', 'cleanup', 600, { namespace: 'green' }),
      ],
      [
        observation('Job', 'cleanup', 300, { namespace: 'blue' }),
        observation('Job', 'cleanup', 600, { namespace: 'green' }),
      ],
    );

    expect(result.shortened.map((item) => item.namespace)).toEqual(['blue']);
  });

  it('keeps Job and Pod activeDeadlineSeconds distinct', () => {
    const before = project('old', [
      { path: 'templates/job.yaml', documents: [resource('Job', 'sync')] },
    ]);
    const after = project('new', [
      { path: 'templates/job.yaml', documents: [resource('Job', 'sync')] },
    ]);

    const result = compare(
      before,
      after,
      [observation('Job', 'sync', 600, { podActiveDeadlineSeconds: 300 })],
      [observation('Job', 'sync', 600, { podActiveDeadlineSeconds: 60 })],
    );

    expect(result.shortened).toEqual([]);
    expect(result.gainedLimits).toEqual([]);
    expect(result.removedLimits).toEqual([]);
    expect(result.unassessed).toEqual([]);
  });

  it('ignores equal durations and CronJob unrelated schedule edits', () => {
    const docs = [resource('Job', 'steady', 'jobs', 0), resource('CronJob', 'nightly', 'jobs', 1)];
    const before = project('old', [{ path: 'templates/jobs.yaml', documents: docs }]);
    const after = project('new', [{ path: 'templates/jobs.yaml', documents: docs }]);

    const result = compare(
      before,
      after,
      [observation('Job', 'steady', 300), observation('CronJob', 'nightly', 1200)],
      [observation('Job', 'steady', 300), observation('CronJob', 'nightly', 1200)],
    );

    expect(result.shortened).toEqual([]);
    expect(result.gainedLimits).toEqual([]);
    expect(result.removedLimits).toEqual([]);
    expect(result.unassessed).toEqual([]);
  });

  it('reports unavailable render observations separately for prior and current renders', () => {
    const docs = [
      resource('Job', 'missing-after', 'jobs', 0),
      resource('Job', 'missing-before', 'jobs', 1),
    ];
    const before = project('old', [{ path: 'templates/before.yaml', documents: docs }]);
    const after = project('new', [{ path: 'templates/after.yaml', documents: docs }]);

    const result = compare(
      before,
      after,
      [observation('Job', 'missing-after', 600)],
      [observation('Job', 'missing-before', 120)],
    );

    expect(result.shortened).toEqual([]);
    expect(result.unassessed).toEqual([
      {
        code: 'render-data-unavailable',
        apiVersion: 'batch/v1',
        kind: 'Job',
        name: 'missing-after',
        namespace: 'jobs',
        beforeSource: { templatePath: 'templates/before.yaml', documentIndex: 0 },
        afterSource: { templatePath: 'templates/after.yaml', documentIndex: 0 },
        evidenceLevel: 'static_tool',
      },
      {
        code: 'prior-render-data-unavailable',
        apiVersion: 'batch/v1',
        kind: 'Job',
        name: 'missing-before',
        namespace: 'jobs',
        beforeSource: { templatePath: 'templates/before.yaml', documentIndex: 1 },
        afterSource: { templatePath: 'templates/after.yaml', documentIndex: 1 },
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('rejects ambiguous identities and enforces input size limits', () => {
    const duplicate = project('old', [
      {
        path: 'templates/dup.yaml',
        documents: [resource('Job', 'dup', 'jobs', 0), resource('Job', 'dup', 'jobs', 1)],
      },
    ]);
    expect(() => compare(duplicate, project('new', []), [], [])).toThrow(
      'invalid normalized input',
    );

    const single = project('old', [
      { path: 'templates/one.yaml', documents: [resource('Job', 'one')] },
    ]);
    const obs = observation('Job', 'one', 300);
    expect(() => compare(single, single, [obs, obs], [obs])).toThrow('invalid normalized input');

    const tooManyResources = Array.from({ length: 10001 }, (_, index) => ({
      apiVersion: 'batch/v1',
      kind: 'Job',
      name: `job-${index}`,
      namespace: 'jobs',
      path: 'templates/many.yaml',
      documentIndex: index,
      status: 'valid' as const,
      schemaVersion: 'v1',
      evidenceLevel: 'static_tool' as const,
      source: { templatePath: 'templates/many.yaml', documentIndex: index },
    }));
    const oversizedInventory = {
      ...single,
      resources: tooManyResources,
    };
    expect(() => compare(oversizedInventory, single, [], [])).toThrow('invalid normalized input');

    const oversizedObservations = Array.from({ length: 10001 }, (_, index) =>
      observation('Job', `job-${index}`, 300),
    );
    expect(() => compare(single, single, oversizedObservations, [])).toThrow(
      'invalid normalized input',
    );
  });

  it('does not compare incomparable render contexts or incomplete renders', () => {
    const before = project('old', [
      { path: 'templates/job.yaml', documents: [resource('Job', 'one')] },
    ]);
    const after = project(
      'new',
      [{ path: 'templates/job.yaml', documents: [resource('Job', 'one')] }],
      'incomplete',
    );

    expect(
      compare(before, before, [], [], { before: 'values-v1', after: 'values-v2' }).diagnostics,
    ).toEqual([{ code: 'incomparable-render-context', evidenceLevel: 'static_tool' }]);
    expect(compare(before, after, [], []).diagnostics).toEqual([
      { code: 'render-unavailable', evidenceLevel: 'static_tool' },
    ]);
  });
});
