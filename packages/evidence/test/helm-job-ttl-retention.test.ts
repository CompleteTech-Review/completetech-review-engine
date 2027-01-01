import { describe, expect, it } from 'vitest';
import {
  compareHelmJobTtlRetention,
  type HelmJobTtlObservation,
} from '../src/helm-job-ttl-retention.js';
import { projectHelmRenderInventory } from '../src/helm-render-inventory.js';

const chart = { name: 'batch', version: '1.2.0' };
const resource = (kind: string, name: string, namespace = 'jobs', documentIndex = 0) => ({
  documentIndex,
  apiVersion: 'batch/v1',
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
  ttlSecondsAfterFinished: number | null,
  namespace = 'jobs',
): HelmJobTtlObservation => ({
  apiVersion: 'batch/v1',
  kind,
  name,
  namespace,
  ttlSecondsAfterFinished,
});
const compare = (
  before: ReturnType<typeof project>,
  after: ReturnType<typeof project>,
  beforeObservations: HelmJobTtlObservation[],
  afterObservations: HelmJobTtlObservation[],
  renderContext = { before: 'values-v1', after: 'values-v1' },
) =>
  compareHelmJobTtlRetention({
    before,
    after,
    beforeObservations,
    afterObservations,
    renderContext,
  });

describe('Helm job TTL retention', () => {
  it('finds a newly imposed zero TTL on a rendered Job and a shortened CronJob template TTL', () => {
    const docs = [resource('Job', 'cleanup', 'jobs', 0), resource('CronJob', 'nightly', 'jobs', 1)];
    const before = project('old', [{ path: 'templates/before.yaml', documents: docs }]);
    const after = project('new', [{ path: 'templates/after.yaml', documents: docs }]);

    const result = compare(
      before,
      after,
      [observation('Job', 'cleanup', null), observation('CronJob', 'nightly', 900)],
      [observation('Job', 'cleanup', 0), observation('CronJob', 'nightly', 300)],
    );

    expect(result.imposed).toEqual([
      {
        code: 'ttl-retention-imposed',
        apiVersion: 'batch/v1',
        kind: 'Job',
        name: 'cleanup',
        namespace: 'jobs',
        beforeTtlSecondsAfterFinished: null,
        afterTtlSecondsAfterFinished: 0,
        beforeSource: { templatePath: 'templates/before.yaml', documentIndex: 0 },
        afterSource: { templatePath: 'templates/after.yaml', documentIndex: 0 },
        evidenceLevel: 'static_tool',
      },
    ]);
    expect(result.shortened).toEqual([
      {
        code: 'ttl-retention-shortened',
        apiVersion: 'batch/v1',
        kind: 'CronJob',
        name: 'nightly',
        namespace: 'jobs',
        beforeTtlSecondsAfterFinished: 900,
        afterTtlSecondsAfterFinished: 300,
        beforeSource: { templatePath: 'templates/before.yaml', documentIndex: 1 },
        afterSource: { templatePath: 'templates/after.yaml', documentIndex: 1 },
        evidenceLevel: 'static_tool',
      },
    ]);
    expect(result.unassessed).toEqual([]);
    expect(result.evidenceCeiling).toBe('static_tool');
  });

  it('ignores unchanged and increased TTLs while distinguishing a known absent setting', () => {
    const docs = [resource('Job', 'same', 'jobs', 0), resource('CronJob', 'longer', 'jobs', 1)];
    const inventory = project('same', [{ path: 'templates/jobs.yaml', documents: docs }]);
    const result = compare(
      inventory,
      inventory,
      [observation('Job', 'same', null), observation('CronJob', 'longer', 300)],
      [observation('Job', 'same', null), observation('CronJob', 'longer', 600)],
    );
    expect(result.imposed).toEqual([]);
    expect(result.shortened).toEqual([]);
    expect(result.unassessed).toEqual([]);
  });

  it('marks missing observations as unavailable template details with both locations', () => {
    const docs = [resource('Job', 'unknown')];
    const before = project('old', [{ path: 'templates/old.yaml', documents: docs }]);
    const after = project('new', [{ path: 'templates/new.yaml', documents: docs }]);
    const result = compare(before, after, [], []);
    expect(result.unassessed).toEqual([
      {
        code: 'template-details-unavailable',
        apiVersion: 'batch/v1',
        kind: 'Job',
        name: 'unknown',
        namespace: 'jobs',
        beforeSource: { templatePath: 'templates/old.yaml', documentIndex: 0 },
        afterSource: { templatePath: 'templates/new.yaml', documentIndex: 0 },
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('matches by kind, namespace and name, including namespace reuse', () => {
    const docs = [resource('Job', 'same', 'blue', 0), resource('Job', 'same', 'green', 1)];
    const inventory = project('rev', [{ path: 'templates/jobs.yaml', documents: docs }]);
    const result = compare(
      inventory,
      inventory,
      [observation('Job', 'same', 600, 'blue'), observation('Job', 'same', null, 'green')],
      [observation('Job', 'same', 300, 'blue'), observation('Job', 'same', 300, 'green')],
    );
    expect(result.shortened.map((item) => item.namespace)).toEqual(['blue']);
    expect(result.imposed.map((item) => item.namespace)).toEqual(['green']);
  });

  it('rejects duplicate inventory and observation identities and invalid seconds', () => {
    const duplicate = project('dup', [
      {
        path: 'templates/dup.yaml',
        documents: [resource('Job', 'dup', 'jobs', 0), resource('Job', 'dup', 'jobs', 1)],
      },
    ]);
    expect(() => compare(duplicate, duplicate, [], [])).toThrow('invalid normalized input');
    const inventory = project('one', [
      { path: 'templates/one.yaml', documents: [resource('Job', 'one')] },
    ]);
    const valid = observation('Job', 'one', 10);
    expect(() => compare(inventory, inventory, [valid, valid], [])).toThrow(
      'invalid normalized input',
    );
    for (const seconds of [-1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
      expect(() => compare(inventory, inventory, [observation('Job', 'one', seconds)], [])).toThrow(
        'invalid normalized input',
      );
    }
  });

  it('does not compare mismatched contexts and reports failed renders as unavailable', () => {
    const complete = project('ok', [
      { path: 'templates/job.yaml', documents: [resource('Job', 'one')] },
    ]);
    const failed = project(
      'failed',
      [{ path: 'templates/job.yaml', documents: [resource('Job', 'one')] }],
      'failed',
    );
    expect(compare(complete, complete, [], [], { before: 'a', after: 'b' }).diagnostics).toEqual([
      { code: 'incomparable-render-context', evidenceLevel: 'static_tool' },
    ]);
    expect(compare(complete, failed, [], []).diagnostics).toEqual([
      { code: 'render-unavailable', evidenceLevel: 'static_tool' },
    ]);
    expect(() => compare(complete, complete, [observation('Job', 'stray', null)], [])).toThrow(
      'invalid normalized input',
    );
  });
});
