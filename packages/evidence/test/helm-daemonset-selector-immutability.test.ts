import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  compareHelmDaemonSetSelectorImmutability,
  type HelmDaemonSetSelectorObservation,
} from '../src/helm-daemonset-selector-immutability.js';
import { projectHelmRenderInventory } from '../src/helm-render-inventory.js';

const chart = { name: 'edge', version: '1.0.0' };
const resource = (name: string, documentIndex: number, namespace = 'blue', kind = 'DaemonSet') => ({
  apiVersion: 'apps/v1',
  kind,
  name,
  namespace,
  documentIndex,
});
const project = (
  revision: string,
  docs: ReturnType<typeof resource>[],
  completeness: 'complete' | 'incomplete' | 'failed' = 'complete',
  path = 'templates/agents.yaml',
) =>
  projectHelmRenderInventory({
    chart,
    renderRevision: revision,
    completeness,
    templates: [{ path, documents: docs }],
    validation: { chart, renderRevision: revision, report: [] },
  });
const obs = (
  path: string,
  documentIndex: number,
  selector: HelmDaemonSetSelectorObservation['selector'],
): HelmDaemonSetSelectorObservation => ({ templatePath: path, documentIndex, selector });
const compare = (
  before: ReturnType<typeof project>,
  after: ReturnType<typeof project>,
  beforeObservations: HelmDaemonSetSelectorObservation[],
  afterObservations: HelmDaemonSetSelectorObservation[],
) =>
  compareHelmDaemonSetSelectorImmutability({
    before,
    after,
    beforeObservations,
    afterObservations,
  });

describe('Helm DaemonSet selector immutability', () => {
  it('canonicalizes map order, expression order, and In value order while preserving distinct requirements', () => {
    const prior = {
      matchLabels: { app: 'agent', tier: 'node' },
      matchExpressions: [
        { key: 'zone', operator: 'In', values: ['west', 'east'] },
        { key: 'ready', operator: 'Exists' },
      ],
    };
    const reordered = {
      matchExpressions: [
        { key: 'ready', operator: 'Exists' },
        { key: 'zone', operator: 'In', values: ['east', 'west'] },
      ],
      matchLabels: { tier: 'node', app: 'agent' },
    };
    const result = compare(
      project('a', [resource('watcher', 0)]),
      project('b', [resource('watcher', 9)]),
      [obs('templates/agents.yaml', 0, prior)],
      [obs('templates/agents.yaml', 9, reordered)],
    );
    expect(result.changes).toEqual([]);
  });

  it('reports changed In values and label removal with both source coordinates', () => {
    const result = compare(
      project('a', [resource('watcher', 1)], 'complete', 'templates/old.yaml'),
      project('b', [resource('watcher', 4)], 'complete', 'templates/new.yaml'),
      [
        obs('templates/old.yaml', 1, {
          matchLabels: { app: 'watcher', team: 'ops' },
          matchExpressions: [{ key: 'track', operator: 'In', values: ['stable', 'canary'] }],
        }),
      ],
      [
        obs('templates/new.yaml', 4, {
          matchLabels: { app: 'watcher' },
          matchExpressions: [{ key: 'track', operator: 'In', values: ['stable'] }],
        }),
      ],
    );
    expect(result.changes).toEqual([
      {
        code: 'daemonset-selector-changed',
        apiVersion: 'apps/v1',
        kind: 'DaemonSet',
        name: 'watcher',
        namespace: 'blue',
        before: { templatePath: 'templates/old.yaml', documentIndex: 1 },
        after: { templatePath: 'templates/new.yaml', documentIndex: 4 },
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('does not match a namespace move or similarly named distinct workloads', () => {
    const before = project('a', [
      resource('agent', 0, 'blue'),
      resource('agent-sidecar', 1, 'blue'),
    ]);
    const after = project('b', [
      resource('agent', 2, 'green'),
      resource('agent-sidecar', 3, 'blue'),
    ]);
    const result = compare(
      before,
      after,
      [
        obs('templates/agents.yaml', 0, { matchLabels: { app: 'old' } }),
        obs('templates/agents.yaml', 1, { matchLabels: { app: 'sidecar' } }),
      ],
      [
        obs('templates/agents.yaml', 2, { matchLabels: { app: 'new' } }),
        obs('templates/agents.yaml', 3, { matchLabels: { app: 'sidecar' } }),
      ],
    );
    expect(result.changes).toEqual([]);
  });

  it('does not report a template relocation when the selector is unchanged', () => {
    expect(
      compare(
        project('a', [resource('agent', 0)], 'complete', 'templates/old.yaml'),
        project('b', [resource('agent', 7)], 'complete', 'templates/new.yaml'),
        [obs('templates/old.yaml', 0, { matchLabels: { app: 'agent' } })],
        [obs('templates/new.yaml', 7, { matchLabels: { app: 'agent' } })],
      ).changes,
    ).toEqual([]);
  });

  it('keeps incomplete render diagnostics and duplicate identities separate from changes', () => {
    const incomplete = compare(
      project('a', [resource('agent', 0)]),
      project('b', [resource('agent', 0)], 'incomplete'),
      [obs('templates/agents.yaml', 0, { matchLabels: { app: 'old' } })],
      [obs('templates/agents.yaml', 0, { matchLabels: { app: 'new' } })],
    );
    expect(incomplete.changes).toEqual([]);
    expect(incomplete.diagnostics).toEqual([
      {
        code: 'render-unavailable',
        revision: 'after',
        completeness: 'incomplete',
        evidenceLevel: 'static_tool',
      },
    ]);
    const duplicate = project('a', [resource('agent', 0), resource('agent', 1)]);
    const result = compare(
      duplicate,
      project('b', [resource('agent', 2)]),
      [],
      [obs('templates/agents.yaml', 2, { matchLabels: { app: 'agent' } })],
    );
    expect(result.changes).toEqual([]);
    expect(result.duplicates).toMatchObject([
      {
        revision: 'before',
        name: 'agent',
        locations: [
          { templatePath: 'templates/agents.yaml', documentIndex: 0 },
          { templatePath: 'templates/agents.yaml', documentIndex: 1 },
        ],
      },
    ]);
  });

  it('scores seeded and clean fixture cases with independent resource and source labels', () => {
    const corpus = JSON.parse(
      readFileSync(
        new URL(
          '../../../fixtures/evaluation/helm-daemonset-selector-immutability-v1/corpus.json',
          import.meta.url,
        ),
        'utf8',
      ),
    ) as {
      cases: {
        id: string;
        score: boolean;
        before: { resources: ReturnType<typeof resource>[]; path: string };
        after: { resources: ReturnType<typeof resource>[]; path: string };
        beforeObservations: HelmDaemonSetSelectorObservation[];
        afterObservations: HelmDaemonSetSelectorObservation[];
        labels: {
          resource: { kind: string; namespace: string; name: string };
          beforeSource: { templatePath: string; documentIndex: number };
          afterSource: { templatePath: string; documentIndex: number };
          expectedChange: boolean;
        }[];
      }[];
    };
    const counts = { tp: 0, fp: 0, fn: 0 };
    for (const testCase of corpus.cases) {
      const before = project(
        `${testCase.id}-before`,
        testCase.before.resources,
        'complete',
        testCase.before.path,
      );
      const after = project(
        `${testCase.id}-after`,
        testCase.after.resources,
        'complete',
        testCase.after.path,
      );
      const result = compare(
        before,
        after,
        testCase.beforeObservations,
        testCase.afterObservations,
      );
      if (!testCase.score) continue;
      const actual = new Set(
        result.changes.map((change) =>
          JSON.stringify({
            resource: { kind: change.kind, namespace: change.namespace, name: change.name },
            beforeSource: change.before,
            afterSource: change.after,
          }),
        ),
      );
      const expected = new Set(
        testCase.labels
          .filter((label) => label.expectedChange)
          .map(({ expectedChange: _expectedChange, ...label }) => JSON.stringify(label)),
      );
      for (const value of actual) {
        if (expected.has(value)) counts.tp++;
        else counts.fp++;
      }
      for (const value of expected) if (!actual.has(value)) counts.fn++;
    }
    const precision = counts.tp / (counts.tp + counts.fp);
    const recall = counts.tp / (counts.tp + counts.fn);
    expect(counts).toEqual({ tp: 2, fp: 0, fn: 0 });
    expect({ precision, recall }).toEqual({ precision: 1, recall: 1 });
  });
});
