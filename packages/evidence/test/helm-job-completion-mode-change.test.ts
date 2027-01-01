import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  compareHelmJobCompletionModeChange,
  type HelmJobCompletionModeObservation,
} from '../src/helm-job-completion-mode-change.js';
import { projectHelmRenderInventory } from '../src/helm-render-inventory.js';

const chart = { name: 'batch', version: '1.0.0' };
const doc = (kind: 'Job' | 'CronJob', name: string, namespace = 'jobs', documentIndex = 0) => ({
  documentIndex,
  apiVersion: 'batch/v1',
  kind,
  name,
  namespace,
});
const render = (
  revision: string,
  documents: ReturnType<typeof doc>[],
  path = 'templates/jobs.yaml',
  completeness: 'complete' | 'incomplete' | 'failed' = 'complete',
) =>
  projectHelmRenderInventory({
    chart,
    renderRevision: revision,
    completeness,
    templates: [{ path, documents }],
    validation: { chart, renderRevision: revision, report: [] },
  });
const obs = (
  kind: 'Job' | 'CronJob',
  name: string,
  effectiveMode?: 'Indexed' | 'NonIndexed',
  namespace = 'jobs',
): HelmJobCompletionModeObservation => ({
  apiVersion: 'batch/v1',
  kind,
  name,
  namespace,
  ...(effectiveMode === undefined ? {} : { effectiveMode }),
});
const compare = (
  before: ReturnType<typeof render>,
  after: ReturnType<typeof render>,
  beforeObservations: HelmJobCompletionModeObservation[],
  afterObservations: HelmJobCompletionModeObservation[],
  renderContext = { before: 'same-values', after: 'same-values' },
) =>
  compareHelmJobCompletionModeChange({
    before,
    after,
    beforeObservations,
    afterObservations,
    renderContext,
  });

describe('Helm Job completion mode changes', () => {
  it('reports both transition directions and separates direct Jobs from CronJob templates', () => {
    const documents = [
      doc('Job', 'forward', 'jobs', 0),
      doc('Job', 'reverse', 'jobs', 1),
      doc('CronJob', 'scheduled', 'jobs', 2),
    ];
    const before = render('old', documents, 'templates/old.yaml');
    const after = render('new', documents, 'templates/new.yaml');
    const result = compare(
      before,
      after,
      [
        obs('Job', 'forward', 'NonIndexed'),
        obs('Job', 'reverse', 'Indexed'),
        obs('CronJob', 'scheduled', 'NonIndexed'),
      ],
      [
        obs('Job', 'forward', 'Indexed'),
        obs('Job', 'reverse', 'NonIndexed'),
        obs('CronJob', 'scheduled', 'Indexed'),
      ],
    );
    expect(
      result.jobChanges.map(({ name, beforeMode, afterMode }) => ({ name, beforeMode, afterMode })),
    ).toEqual([
      { name: 'forward', beforeMode: 'NonIndexed', afterMode: 'Indexed' },
      { name: 'reverse', beforeMode: 'Indexed', afterMode: 'NonIndexed' },
    ]);
    expect(result.cronJobTemplateChanges.map((change) => change.name)).toEqual(['scheduled']);
    expect(result.jobChanges[0]?.beforeSource).toEqual({
      templatePath: 'templates/old.yaml',
      documentIndex: 0,
    });
    expect(result.jobChanges[0]?.afterSource).toEqual({
      templatePath: 'templates/new.yaml',
      documentIndex: 0,
    });
    expect(result.evidenceCeiling).toBe('static_tool');
  });

  it('ignores count-only changes and template relocation when modes are unchanged', () => {
    const before = render('old', [doc('Job', 'steady')], 'templates/a.yaml');
    const after = render('new', [doc('Job', 'steady', 'jobs', 3)], 'templates/moved.yaml');
    const result = compare(
      before,
      after,
      [obs('Job', 'steady', 'Indexed')],
      [obs('Job', 'steady', 'Indexed')],
    );
    expect(result.jobChanges).toEqual([]);
    expect(result.uncertain).toEqual([]);
  });

  it('keeps same-name Job and CronJob and namespace identities independent', () => {
    const documents = [
      doc('Job', 'batch', 'blue', 0),
      doc('CronJob', 'batch', 'blue', 1),
      doc('Job', 'batch', 'green', 2),
    ];
    const result = compare(
      render('old', documents),
      render('new', documents),
      [
        obs('Job', 'batch', 'NonIndexed', 'blue'),
        obs('CronJob', 'batch', 'NonIndexed', 'blue'),
        obs('Job', 'batch', 'Indexed', 'green'),
      ],
      [
        obs('Job', 'batch', 'Indexed', 'blue'),
        obs('CronJob', 'batch', 'Indexed', 'blue'),
        obs('Job', 'batch', 'Indexed', 'green'),
      ],
    );
    expect(result.jobChanges.map((change) => change.namespace)).toEqual(['blue']);
    expect(result.cronJobTemplateChanges.map((change) => change.kind)).toEqual(['CronJob']);
  });

  it('preserves missing and contradictory observations as uncertainty', () => {
    const documents = [doc('Job', 'missing', 'jobs', 0), doc('CronJob', 'conflict', 'jobs', 1)];
    const result = compare(
      render('old', documents),
      render('new', documents),
      [obs('Job', 'missing', 'NonIndexed'), obs('CronJob', 'conflict', 'NonIndexed')],
      [
        obs('Job', 'missing'),
        obs('CronJob', 'conflict', 'Indexed'),
        obs('CronJob', 'conflict', 'NonIndexed'),
      ],
    );
    expect(result.uncertain.map(({ code, name, revision }) => ({ code, name, revision }))).toEqual([
      { code: 'contradictory-completion-mode-observations', name: 'conflict', revision: 'after' },
      { code: 'completion-mode-observation-missing', name: 'missing', revision: 'after' },
    ]);
    expect(result.cronJobTemplateChanges).toEqual([]);
  });

  it('returns stable diagnostics and no comparisons for partial renders or incomparable contexts', () => {
    const complete = render('old', [doc('Job', 'x')]);
    const partial = render('new', [doc('Job', 'x')], 'templates/jobs.yaml', 'incomplete');
    expect(compare(complete, partial, [], []).diagnostics).toEqual([
      { code: 'render-unavailable', evidenceLevel: 'static_tool' },
    ]);
    expect(
      compare(complete, complete, [], [], { before: 'one', after: 'two' }).diagnostics,
    ).toEqual([{ code: 'incomparable-render-context', evidenceLevel: 'static_tool' }]);
  });

  it('rejects observations that do not match rendered resource identities', () => {
    const inventory = render('one', [doc('Job', 'x')]);
    expect(() => compare(inventory, inventory, [obs('CronJob', 'x')], [])).toThrow(
      'invalid normalized input',
    );
  });

  it('scores the local seeded, clean, and uncertain fixture labels independently', () => {
    const corpus = JSON.parse(
      readFileSync(
        resolve(
          process.cwd(),
          '../../fixtures/evaluation/helm-job-completion-mode-change-v1/corpus.json',
        ),
        'utf8',
      ),
    ) as {
      cases: {
        id: string;
        input: {
          before: {
            kind: 'Job' | 'CronJob';
            name: string;
            namespace: string;
            documentIndex: number;
            mode?: 'Indexed' | 'NonIndexed';
          }[];
          after: {
            kind: 'Job' | 'CronJob';
            name: string;
            namespace: string;
            documentIndex: number;
            mode?: 'Indexed' | 'NonIndexed';
          }[];
        };
        expected: { resources: string[]; sourceDocuments: string[]; uncertain: string[] };
      }[];
    };
    const expectedResources: string[] = [];
    const actualResources: string[] = [];
    const expectedSources: string[] = [];
    const actualSources: string[] = [];
    const expectedUncertain: string[] = [];
    const actualUncertain: string[] = [];
    for (const testCase of corpus.cases) {
      const beforePath = 'templates/before.yaml';
      const afterPath =
        testCase.id === 'clean-relocation-and-count-only-change'
          ? 'templates/moved.yaml'
          : 'templates/after.yaml';
      const beforeDocs = testCase.input.before.map((item) =>
        doc(item.kind, item.name, item.namespace, item.documentIndex),
      );
      const afterDocs = testCase.input.after.map((item) =>
        doc(item.kind, item.name, item.namespace, item.documentIndex),
      );
      const result = compare(
        render('before', beforeDocs, beforePath),
        render('after', afterDocs, afterPath),
        testCase.input.before.map((item) => obs(item.kind, item.name, item.mode, item.namespace)),
        testCase.input.after.map((item) => obs(item.kind, item.name, item.mode, item.namespace)),
      );
      const changes = [...result.jobChanges, ...result.cronJobTemplateChanges];
      expectedResources.push(...testCase.expected.resources);
      actualResources.push(
        ...changes.map((item) => `${item.apiVersion}|${item.kind}|${item.namespace}|${item.name}`),
      );
      expectedSources.push(...testCase.expected.sourceDocuments);
      actualSources.push(
        ...changes.map(
          (item) =>
            `${item.beforeSource.templatePath}#${item.beforeSource.documentIndex}>${item.afterSource.templatePath}#${item.afterSource.documentIndex}`,
        ),
      );
      expectedUncertain.push(...testCase.expected.uncertain);
      actualUncertain.push(
        ...result.uncertain.map(
          (item) =>
            `${item.code}|${item.revision}|${item.apiVersion}|${item.kind}|${item.namespace}|${item.name}`,
        ),
      );
    }
    const score = (expected: string[], actual: string[]) => {
      const remaining = [...expected];
      const truePositives = actual.filter((item) => {
        const index = remaining.indexOf(item);
        if (index < 0) return false;
        remaining.splice(index, 1);
        return true;
      }).length;
      return {
        precision: actual.length ? truePositives / actual.length : expected.length ? 0 : 1,
        recall: expected.length ? truePositives / expected.length : actual.length ? 0 : 1,
      };
    };
    expect(score(expectedResources, actualResources)).toEqual({ precision: 1, recall: 1 });
    expect(score(expectedSources, actualSources)).toEqual({ precision: 1, recall: 1 });
    expect(score(expectedUncertain, actualUncertain)).toEqual({ precision: 1, recall: 1 });
  });
});
