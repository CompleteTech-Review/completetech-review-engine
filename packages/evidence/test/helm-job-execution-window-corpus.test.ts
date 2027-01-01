import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { compareHelmCronJobSuspension } from '../src/helm-cronjob-suspension.js';
import {
  compareHelmJobDeadlineDrift,
  type HelmJobDeadlineObservation,
} from '../src/helm-job-deadline-drift.js';
import { projectHelmRenderInventory } from '../src/helm-render-inventory.js';
import type { ManifestResource } from '../src/manifest-validation-evidence.js';

type Corpus = {
  version: number;
  chart: { name: string; version: string };
  release: {
    resources: Array<{
      kind: 'Job' | 'CronJob';
      name: string;
      namespace: string;
      before: { path: string; index: number };
      after: { path: string; index: number };
      beforeSuspend?: boolean | 'omitted' | 'unavailable';
      afterSuspend?: boolean | 'omitted' | 'unavailable';
      beforeDeadline?: number | null;
      afterDeadline?: number | null;
    }>;
  };
  findingLabels: Finding[];
  cleanCases: Array<{
    id: string;
    helper: 'suspension' | 'deadline';
    beforeCompleteness?: 'failed';
    afterCompleteness?: 'incomplete';
    afterContext?: string;
  }>;
};
type Finding = Record<string, unknown>;

const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/helm-job-execution-window-v1/corpus.json', import.meta.url),
);

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    return `{${Object.entries(value)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

function score(actual: Finding[], expected: Finding[]) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const item of actual) {
    const index = remaining.findIndex((label) => canonical(label) === canonical(item));
    if (index >= 0) {
      truePositives++;
      remaining.splice(index, 1);
    }
  }
  return {
    truePositives,
    extras: actual.length - truePositives,
    misses: remaining.length,
    precision: actual.length ? truePositives / actual.length : null,
    recall: expected.length ? truePositives / expected.length : null,
  };
}

function replay(corpus: Corpus, cleanCase?: Corpus['cleanCases'][number]) {
  const resources = corpus.release.resources;
  const render = (revision: 'before' | 'after') => {
    const templates = new Map<string, ManifestResource[]>();
    for (const resource of resources) {
      const location = resource[revision];
      const documents = templates.get(location.path) ?? [];
      documents.push({
        documentIndex: location.index,
        apiVersion: 'batch/v1',
        kind: resource.kind,
        name: resource.name,
        namespace: resource.namespace,
      });
      templates.set(location.path, documents);
    }
    const completeness =
      cleanCase?.[`${revision}Completeness` as 'beforeCompleteness' | 'afterCompleteness'] ??
      'complete';
    return projectHelmRenderInventory({
      chart: corpus.chart,
      renderRevision: revision,
      completeness,
      templates: [...templates].map(([path, documents]) => ({ path, documents })),
      validation: { chart: corpus.chart, renderRevision: revision, report: [] },
    });
  };
  const before = render('before');
  const after = render('after');
  const specs = (revision: 'before' | 'after') =>
    resources.flatMap((resource) => {
      if (resource.kind !== 'CronJob') return [];
      const suspend = resource[`${revision}Suspend`];
      if (suspend === 'unavailable' || suspend === undefined) return [];
      return [
        {
          templatePath: resource[revision].path,
          documentIndex: resource[revision].index,
          ...(suspend === 'omitted' ? {} : { suspend }),
        },
      ];
    });
  const deadlineObservations = (revision: 'before' | 'after'): HelmJobDeadlineObservation[] =>
    resources.flatMap((resource) => {
      if (resource.kind !== 'Job') return [];
      const deadline = resource[`${revision}Deadline`];
      if (deadline === undefined) return [];
      return [
        {
          apiVersion: 'batch/v1',
          kind: 'Job' as const,
          name: resource.name,
          namespace: resource.namespace,
          activeDeadlineSeconds: deadline,
        },
      ];
    });

  return {
    suspension: compareHelmCronJobSuspension({
      before: {
        chart: corpus.chart,
        renderRevision: 'before',
        completeness: cleanCase?.beforeCompleteness ?? 'complete',
        templates: [...new Map(resources.map((resource) => [resource.before.path, []])).keys()].map(
          (path) => ({
            path,
            documents: resources
              .filter((resource) => resource.before.path === path)
              .map((resource) => ({
                documentIndex: resource.before.index,
                apiVersion: 'batch/v1',
                kind: resource.kind,
                name: resource.name,
                namespace: resource.namespace,
              })),
          }),
        ),
        validation: { chart: corpus.chart, renderRevision: 'before', report: [] },
      },
      after: {
        chart: corpus.chart,
        renderRevision: 'after',
        completeness: cleanCase?.afterCompleteness ?? 'complete',
        templates: [...new Map(resources.map((resource) => [resource.after.path, []])).keys()].map(
          (path) => ({
            path,
            documents: resources
              .filter((resource) => resource.after.path === path)
              .map((resource) => ({
                documentIndex: resource.after.index,
                apiVersion: 'batch/v1',
                kind: resource.kind,
                name: resource.name,
                namespace: resource.namespace,
              })),
          }),
        ),
        validation: { chart: corpus.chart, renderRevision: 'after', report: [] },
      },
      beforeSpecs: specs('before'),
      afterSpecs: specs('after'),
    }),
    deadlines: compareHelmJobDeadlineDrift({
      before,
      after,
      beforeObservations: deadlineObservations('before'),
      afterObservations: deadlineObservations('after'),
      renderContext: { before: 'same-values', after: cleanCase?.afterContext ?? 'same-values' },
    }),
  };
}

function findings(result: ReturnType<typeof replay>): Finding[] {
  const suspension = result.suspension.changes.map(
    ({ code, kind, name, namespace, before, after }) => ({
      helper: 'suspension',
      code,
      kind,
      name,
      namespace,
      before,
      after,
    }),
  );
  const deadlines = [...result.deadlines.shortened, ...result.deadlines.gainedLimits].map(
    ({ code, kind, name, namespace, beforeSource, afterSource }) => ({
      helper: 'deadline',
      code,
      kind,
      name,
      namespace,
      beforeSource,
      afterSource,
    }),
  );
  return [...suspension, ...deadlines];
}

describe('Helm job execution window corpus v1', () => {
  it('replays the fictional release and scores exact findings one to one', () => {
    const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
    expect(corpus.version).toBe(1);
    expect(new Set(corpus.findingLabels.map(canonical)).size).toBe(corpus.findingLabels.length);
    const result = replay(corpus);
    expect(score(findings(result), corpus.findingLabels)).toEqual({
      truePositives: 5,
      extras: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(result.deadlines.removedLimits).toEqual([
      expect.objectContaining({
        code: 'deadline-limit-removed',
        name: 'removed-limit',
        beforeDeadlineSeconds: 600,
        beforeSource: { templatePath: 'templates/jobs.yaml', documentIndex: 2 },
        afterSource: { templatePath: 'templates/jobs.yaml', documentIndex: 2 },
      }),
    ]);
    expect(result.suspension.unassessed).toEqual([
      expect.objectContaining({ name: 'unknown-spec', reason: 'before-spec-unavailable' }),
    ]);
    expect(findings(result)).not.toContainEqual(
      expect.objectContaining({ helper: 'deadline', kind: 'Job', name: 'scheduled-task' }),
    );
  });

  it('keeps failed, incomplete, and incomparable cases free of definite findings', () => {
    const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
    for (const cleanCase of corpus.cleanCases) {
      const result = replay(corpus, cleanCase);
      if (cleanCase.helper === 'suspension') {
        expect(result.suspension.status, cleanCase.id).toBe('inconclusive');
        expect(result.suspension.changes, cleanCase.id).toEqual([]);
      } else {
        expect(
          findings({ ...result, suspension: { ...result.suspension, changes: [] } }),
          cleanCase.id,
        ).toEqual([]);
        expect(result.deadlines.diagnostics[0]?.code, cleanCase.id).toBe(
          cleanCase.afterContext ? 'incomparable-render-context' : 'render-unavailable',
        );
      }
    }
  });
});
