import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { describe, expect, it } from 'vitest';
import {
  findHelmPodSpreadSelectorConflicts,
  type HelmPodSpreadWorkload,
} from '../src/helm-pod-spread-selectors.js';

type Snapshot = Pick<HelmPodSpreadWorkload, 'templateLabels' | 'constraints'>;
type Source = HelmPodSpreadWorkload['source'];
type Label = Source & { constraintIndex: number; topologyKey: string };
type Scenario = {
  renderRevision: string;
  declarations: (Source & { snapshot: string })[];
  labels: Label[];
};
type Corpus = {
  version: number;
  chart: { name: string; version: string };
  workload: Omit<HelmPodSpreadWorkload, keyof Snapshot | 'source'>;
  snapshots: Record<string, Snapshot>;
  cases: Scenario[];
  unsupported: Scenario;
};

const corpusPath = new URL(
  '../../../fixtures/evaluation/spread-selector-alignment-corpus-v1/corpus.json',
  import.meta.url,
);
const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
const { chart, workload } = corpus;

function replay(renderRevision: string, workloads: HelmPodSpreadWorkload[]) {
  const documents = new Map<string, (typeof workload & { documentIndex: number })[]>();
  for (const { source } of workloads) {
    const entries = documents.get(source.templatePath) ?? [];
    entries.push({ ...workload, documentIndex: source.documentIndex });
    documents.set(source.templatePath, entries);
  }
  // Keep resource order meaningful even in a single-workload render.
  const templates = Array.from(documents, ([path, entries]) => ({
    path,
    documents: [
      { documentIndex: 0, apiVersion: 'v1', kind: 'ConfigMap', name: 'ink-colors' },
      ...entries,
    ],
  }));
  const render = {
    chart,
    renderRevision,
    completeness: 'complete' as const,
    templates,
    validation: { chart, renderRevision, report: [] },
  };
  const result = findHelmPodSpreadSelectorConflicts({ render, workloads });
  expect(result).toMatchObject({
    chart,
    renderRevision,
    completeness: 'complete',
    status: 'complete',
    evidenceCeiling: 'static_tool',
    diagnostics: [],
    validationDiagnostics: [],
  });
  const reordered = templates.toReversed().map(({ path, documents }) => ({
    path,
    documents: documents.toReversed(),
  }));
  expect(
    findHelmPodSpreadSelectorConflicts({ render: { ...render, templates: reordered }, workloads }),
  ).toStrictEqual(result);
  expect(
    findHelmPodSpreadSelectorConflicts({ render, workloads: workloads.toReversed() }),
  ).toStrictEqual(result);
  return result;
}

function declarations(scenario: Scenario) {
  return scenario.declarations.map(({ snapshot, ...source }) => ({
    ...workload,
    source,
    ...corpus.snapshots[snapshot]!,
  }));
}

function finding(label: Label, code = 'pod-spread-selector-mismatch') {
  return { code, workload, ...label, evidenceLevel: 'static_tool' };
}

// NotIn accepts a missing key even though Exists rejects it.
const expressions = [
  { operator: 'In', matches: { member: true, other: false, absent: false } },
  { operator: 'NotIn', matches: { member: false, other: true, absent: true } },
  { operator: 'Exists', matches: { member: true, other: true, absent: false } },
  { operator: 'DoesNotExist', matches: { member: false, other: false, absent: true } },
];
const states = [
  { id: 'member', labels: { track: 'violet' } },
  { id: 'other', labels: { track: 'amber' } },
  { id: 'absent', labels: {} },
] as const;

function expressionCases() {
  const source = { templatePath: 'templates/press.yaml', documentIndex: 2 };
  const topologyKey = 'zone';
  return expressions.flatMap(({ operator, matches }) =>
    states.flatMap(({ id, labels }) =>
      ['folio', 'quill'].map((app) => {
        const expression = {
          key: 'track',
          operator,
          ...(operator === 'In' || operator === 'NotIn' ? { values: ['indigo', 'violet'] } : {}),
        };
        const labelSelector = { matchLabels: { app: 'folio' }, matchExpressions: [expression] };
        const selects = app === 'folio' && matches[id];
        return {
          renderRevision: `matrix-${operator}-${id}-${app}`,
          workloads: [
            {
              ...workload,
              source,
              templateLabels: { app, ...labels },
              constraints: [{ topologyKey, labelSelector }],
            },
          ],
          labels: selects ? [] : [{ ...source, constraintIndex: 0, topologyKey }],
        };
      }),
    ),
  );
}

type Identity = { chart: typeof chart; renderRevision: string; finding: Record<string, unknown> };

function score(expected: Identity[], actual: Identity[]) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const row of actual) {
    const index = remaining.findIndex((label) => isDeepStrictEqual(label, row));
    if (index === -1) continue;
    remaining.splice(index, 1);
    truePositives++;
  }
  return {
    truePositives,
    falsePositives: actual.length - truePositives,
    misses: remaining.length,
    precision: truePositives / actual.length,
    recall: truePositives / expected.length,
  };
}

const scored = [
  ...corpus.cases.map((entry) => ({ ...entry, workloads: declarations(entry) })),
  ...expressionCases(),
];

function evaluate() {
  const expected: Identity[] = [];
  const actual: Identity[] = [];
  for (const { renderRevision, workloads, labels } of scored) {
    const result = replay(renderRevision, workloads);
    expect(result.unassessed, renderRevision).toEqual([]);
    const conflicts = labels.map((label) => finding(label));
    expect(result.conflicts, renderRevision).toStrictEqual(conflicts);
    expected.push(...conflicts.map((finding) => ({ chart, renderRevision, finding })));
    actual.push(
      ...result.conflicts.map((finding) => ({
        chart: result.chart,
        renderRevision: result.renderRevision,
        finding,
      })),
    );
  }
  return { expected, actual };
}

describe('Helm spread selector alignment corpus v1', () => {
  it('isolates the unrepaired constraint across the three revisions', () => {
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map((entry) => entry.renderRevision)).toEqual([
      'baseline',
      'partial-rename',
      'coordinated-rename',
      'duplicate-declarations',
    ]);
    const before = scored[0]!.workloads[0]!;
    const partial = scored[1]!.workloads[0]!;
    const after = scored[2]!.workloads[0]!;
    expect(before.source).toEqual(partial.source);
    expect(after.source).toEqual(partial.source);
    expect(after.constraints).toHaveLength(2);
    expect(partial.constraints[0]).not.toEqual(before.constraints[0]);
    expect(before.constraints).toHaveLength(2);
    expect(partial.templateLabels).not.toEqual(before.templateLabels);
    expect(partial.templateLabels).toEqual(after.templateLabels);
    expect(partial.constraints).toEqual([after.constraints[0], before.constraints[1]]);
    expect(scored[0]!.labels).toEqual([]);
    expect(scored[2]!.labels).toEqual([]);
    expect(scored[1]!.labels).toEqual([
      {
        templatePath: 'templates/press.yaml',
        documentIndex: 2,
        constraintIndex: 1,
        topologyKey: 'host',
      },
    ]);
  });

  it('scores complete identities once per render, including clean controls', () => {
    expect(scored).toHaveLength(28);
    expect(new Set(scored.map((entry) => entry.renderRevision)).size).toBe(28);
    expect(scored.filter((entry) => entry.labels.length === 0)).toHaveLength(8);
    const { expected, actual } = evaluate();
    expect(score(expected, actual)).toEqual({
      truePositives: 22,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
  });

  it('charges a changed constraint identity as both a surplus and a miss', () => {
    const { expected, actual } = evaluate();
    const changed = structuredClone(expected);
    changed.find((row) => row.renderRevision === 'partial-rename')!.finding.constraintIndex = 0;
    expect(score(changed, actual)).toEqual({
      truePositives: 21,
      falsePositives: 1,
      misses: 1,
      precision: 21 / 22,
      recall: 21 / 22,
    });
    expect(score(expected, [...actual, actual[0]!])).toMatchObject({
      truePositives: 22,
      falsePositives: 1,
    });
    expect(score([...expected, expected[0]!], actual)).toMatchObject({
      truePositives: 22,
      misses: 1,
    });
  });

  it('keeps the unsupported operator out of both the scores and the clean controls', () => {
    const entry = corpus.unsupported;
    const result = replay(entry.renderRevision, declarations(entry));
    expect(result.conflicts).toEqual([]);
    expect(entry.labels).toHaveLength(1);
    expect(result.unassessed).toStrictEqual(
      entry.labels.map((label) => finding(label, 'selector-inconclusive')),
    );
  });
});
