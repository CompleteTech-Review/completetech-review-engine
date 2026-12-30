import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { projectConftestResourceEvidence } from '../src/conftest-resource-evidence.js';
import { projectHelmRenderInventory } from '../src/helm-render-inventory.js';

type Outcome = 'fail' | 'warn' | 'pass' | 'skip';
interface Identity {
  path: string;
  documentIndex: number;
  apiVersion: string;
  kind: string;
  name: string;
  namespace?: string;
}
interface Label extends Identity {
  ruleId: string;
  status: 'fail' | 'warn';
}
interface Corpus {
  version: number;
  chart: { name: string; version: string };
  renderRevision: string;
  toolRevision: string;
  policyRevision: string;
  templates: { path: string; documents: Omit<Identity, 'path'>[] }[];
  labels: Label[];
  observations: (Identity & {
    ruleId: string;
    status: Outcome;
    policyRevision?: string;
  })[];
  conflict: Identity & { ruleId: string; status: Outcome };
  staleCoordinate: Identity & { ruleId: string; status: Outcome };
}

const corpus = JSON.parse(
  readFileSync(
    new URL('../../../fixtures/evaluation/render-policy-corpus-v1/corpus.json', import.meta.url),
    'utf8',
  ),
) as Corpus;

function project(observations = corpus.observations) {
  const render = projectHelmRenderInventory({
    chart: corpus.chart,
    renderRevision: corpus.renderRevision,
    completeness: 'complete',
    templates: corpus.templates,
    validation: {
      chart: corpus.chart,
      renderRevision: corpus.renderRevision,
      report: [],
    },
  });
  const inventory = [...new Set(render.resources.map((resource) => resource.path))].map((path) => ({
    path,
    resources: render.resources
      .filter((resource) => resource.path === path)
      .map(({ source, apiVersion, kind, name, namespace }) => ({
        documentIndex: source.documentIndex,
        apiVersion,
        kind,
        name,
        ...(namespace === undefined ? {} : { namespace }),
      })),
  }));
  const result = projectConftestResourceEvidence({
    toolRevision: corpus.toolRevision,
    policyRevision: corpus.policyRevision,
    executionAttributed: true,
    inventory,
    report: observations.map((entry) => ({
      ...entry,
      toolRevision: corpus.toolRevision,
      policyRevision: entry.policyRevision ?? corpus.policyRevision,
    })),
  });
  return { render, result };
}

const key = ({ path, documentIndex, apiVersion, kind, name, namespace, ruleId, status }: Label) =>
  JSON.stringify([path, documentIndex, apiVersion, kind, name, namespace ?? null, ruleId, status]);

function score(expected: Label[], actual: Label[]) {
  const remaining = new Map<string, number>();
  for (const item of actual) remaining.set(key(item), (remaining.get(key(item)) ?? 0) + 1);
  let truePositives = 0;
  for (const item of expected) {
    const id = key(item);
    const count = remaining.get(id) ?? 0;
    if (count > 0) {
      truePositives += 1;
      remaining.set(id, count - 1);
    }
  }
  const falsePositives = actual.length - truePositives;
  const falseNegatives = expected.length - truePositives;
  return {
    truePositives,
    falsePositives,
    falseNegatives,
    precision: truePositives / actual.length,
    recall: truePositives / expected.length,
  };
}

function failuresAndWarnings(result: ReturnType<typeof project>['result']): Label[] {
  return result.resources.flatMap((resource) =>
    resource.rules.flatMap((rule) =>
      rule.status === 'fail' || rule.status === 'warn'
        ? [
            {
              path: resource.path,
              documentIndex: resource.documentIndex,
              apiVersion: resource.apiVersion,
              kind: resource.kind,
              name: resource.name,
              ...(resource.namespace === undefined ? {} : { namespace: resource.namespace }),
              ruleId: rule.ruleId,
              status: rule.status,
            },
          ]
        : [],
    ),
  );
}

describe('InfraSentry render-policy corpus v1', () => {
  it('scores hand-labeled fail and warn outcomes one to one after Helm identity projection', () => {
    expect(corpus.version).toBe(1);
    const { render, result } = project();
    expect(render.resources.map(({ name, namespace }) => [name, namespace])).toContainEqual([
      'shared',
      'blue',
    ]);
    expect(render.resources.map(({ name, namespace }) => [name, namespace])).toContainEqual([
      'shared',
      'green',
    ]);
    expect(render.resources.find(({ name }) => name === 'worker')?.source).toEqual({
      templatePath: 'templates/first.yaml',
      documentIndex: 1,
    });
    expect(score(corpus.labels, failuresAndWarnings(result))).toEqual({
      truePositives: 4,
      falsePositives: 0,
      falseNegatives: 0,
      precision: 1,
      recall: 1,
    });
  });

  it('keeps pass and skip distinct, deduplicates repeats, and rejects stale coordinates', () => {
    const { result } = project();
    const green = result.resources.find(
      ({ name, namespace }) => name === 'shared' && namespace === 'green',
    );
    const worker = result.resources.find(({ name }) => name === 'worker');
    expect(green?.rules.find(({ ruleId }) => ruleId === 'SEC005')?.status).toBe('pass');
    expect(worker?.rules.find(({ ruleId }) => ruleId === 'SEC006')?.status).toBe('skip');
    expect(green?.rules.find(({ ruleId }) => ruleId === 'SEC002')?.status).toBe('warn');

    const stale = project([...corpus.observations, corpus.staleCoordinate]).result;
    expect(
      stale.resources.find(({ name, namespace }) => name === 'shared' && namespace === 'blue')
        ?.rules,
    ).toContainEqual({ ruleId: 'SEC001', status: 'fail', evidenceLevel: 'static_tool' });
    expect(stale.diagnostics).toContainEqual(
      expect.objectContaining({
        code: 'unmatched-resource',
        path: 'templates/first.yaml',
        ruleId: 'SEC001',
      }),
    );
  });

  it('reports conflicting outcomes and rejects a policy revision mismatch', () => {
    const conflict = project([...corpus.observations, corpus.conflict]).result;
    expect(
      conflict.resources
        .find(({ name }) => name === 'settings')
        ?.rules.find(({ ruleId }) => ruleId === 'SEC004')?.status,
    ).toBe('conflict');
    expect(conflict.diagnostics).toContainEqual(
      expect.objectContaining({ code: 'conflicting-results', ruleId: 'SEC004' }),
    );
    expect(() =>
      project([
        { ...corpus.observations[0]!, policyRevision: 'stale-policy' },
        ...corpus.observations.slice(1),
      ]),
    ).toThrow('revision mismatch');
  });

  it('detects a hand-label drift that moves a finding to another resource', () => {
    const moved = corpus.labels.map((label, index) =>
      index === 0 ? { ...label, name: 'settings', namespace: 'green' } : label,
    );
    expect(score(moved, failuresAndWarnings(project().result))).toEqual({
      truePositives: 3,
      falsePositives: 1,
      falseNegatives: 1,
      precision: 0.75,
      recall: 0.75,
    });
  });
});
