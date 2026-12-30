import { describe, expect, it } from 'vitest';
import { compareHelmStatefulOrdinalShift } from '../src/helm-stateful-ordinal-shift.js';
import { projectHelmRenderInventory } from '../src/helm-render-inventory.js';

const chart = { name: 'shop', version: '1.0.0' };
const project = (
  docs: { name: string; namespace?: string; path?: string; index?: number }[],
  completeness: 'complete' | 'incomplete' | 'failed' = 'complete',
) => {
  const grouped = new Map<
    string,
    { documentIndex: number; apiVersion: string; kind: string; name: string; namespace?: string }[]
  >();
  for (const doc of docs) {
    const path = doc.path ?? 'templates/statefulset.yaml';
    const documents = grouped.get(path) ?? [];
    documents.push({
      documentIndex: doc.index ?? documents.length,
      apiVersion: 'apps/v1',
      kind: 'StatefulSet',
      name: doc.name,
      ...(doc.namespace === undefined ? {} : { namespace: doc.namespace }),
    });
    grouped.set(path, documents);
  }
  return projectHelmRenderInventory({
    chart,
    renderRevision: completeness === 'complete' ? 'render-complete' : 'render-partial',
    completeness,
    templates: [...grouped].map(([path, documents]) => ({ path, documents })),
    validation: {
      chart,
      renderRevision: completeness === 'complete' ? 'render-complete' : 'render-partial',
      report: [],
    },
  });
};
const state = (value: number) => ({ kind: 'value' as const, value });
const omitted = { kind: 'omitted' as const };
const unavailable = { kind: 'unavailable' as const };
const workload = (
  documentIndex: number,
  replicas: ReturnType<typeof state> | typeof omitted | typeof unavailable,
  startOrdinal: ReturnType<typeof state> | typeof omitted | typeof unavailable,
  templatePath = 'templates/statefulset.yaml',
) => ({ templatePath, documentIndex, replicas, startOrdinal });
const compare = (
  beforeDocs: Parameters<typeof project>[0],
  beforeWorkloads: ReturnType<typeof workload>[],
  afterDocs: Parameters<typeof project>[0],
  afterWorkloads: ReturnType<typeof workload>[],
  effectiveNamespace = 'demo',
) =>
  compareHelmStatefulOrdinalShift({
    before: project(beforeDocs),
    after: project(afterDocs),
    effectiveNamespace,
    beforeWorkloads,
    afterWorkloads,
  });

describe('Helm StatefulSet ordinal shifts', () => {
  it('reports compact lost intervals after upward and downward start shifts', () => {
    const beforeDocs = [{ name: 'db' }];
    const afterDocs = [{ name: 'db', path: 'templates/db.yaml' }];
    const result = compare(beforeDocs, [workload(0, state(5), state(0))], afterDocs, [
      workload(0, state(5), state(2), 'templates/db.yaml'),
    ]);
    expect(result.findings[0]).toMatchObject({
      code: 'statefulset-ordinal-shift-loss',
      workload: { name: 'db', namespace: 'demo' },
      beforeSource: { templatePath: 'templates/statefulset.yaml', documentIndex: 0 },
      afterSource: { templatePath: 'templates/db.yaml', documentIndex: 0 },
      lostOrdinals: [{ start: 0, end: 1 }],
      evidenceLevel: 'static_tool',
    });

    const downward = compare(beforeDocs, [workload(0, state(3), state(5))], beforeDocs, [
      workload(0, state(3), state(2)),
    ]);
    expect(downward.findings[0]?.lostOrdinals).toEqual([{ start: 5, end: 7 }]);
  });

  it('reports disjoint old ranges as one compact inclusive interval', () => {
    const result = compare(
      [{ name: 'db' }],
      [workload(0, state(4), state(1))],
      [{ name: 'db' }],
      [workload(0, state(2), state(8))],
    );
    expect(result.findings[0]?.lostOrdinals).toEqual([{ start: 1, end: 4 }]);
  });

  it('keeps both separated lost intervals when the new range sits inside the old range', () => {
    const result = compare(
      [{ name: 'db' }],
      [workload(0, state(9), state(0))],
      [{ name: 'db' }],
      [workload(0, state(3), state(3))],
    );
    expect(result.findings[0]?.lostOrdinals).toEqual([
      { start: 0, end: 2 },
      { start: 6, end: 8 },
    ]);
  });

  it('does not report scaling alone or an unchanged start', () => {
    const result = compare(
      [{ name: 'db' }],
      [workload(0, state(5), state(0))],
      [{ name: 'db' }],
      [workload(0, state(2), state(0))],
    );
    expect(result.findings).toEqual([]);
  });

  it('applies omitted defaults and preserves unavailable values as unresolved', () => {
    const defaulted = compare(
      [{ name: 'db' }],
      [workload(0, omitted, omitted)],
      [{ name: 'db' }],
      [workload(0, state(1), state(1))],
    );
    expect(defaulted.findings[0]?.lostOrdinals).toEqual([{ start: 0, end: 0 }]);

    const unknown = compare(
      [{ name: 'db' }],
      [workload(0, unavailable, omitted)],
      [{ name: 'db' }],
      [workload(0, state(1), state(2))],
    );
    expect(unknown.findings).toEqual([]);
    expect(unknown.diagnostics[0]?.code).toBe('ordinal-comparison-unavailable');
  });

  it('handles zero replicas without inventing assigned ordinals', () => {
    const result = compare(
      [{ name: 'db' }],
      [workload(0, state(0), state(0))],
      [{ name: 'db' }],
      [workload(0, state(3), state(4))],
    );
    expect(result.findings).toEqual([]);
  });

  it('uses exact namespaces and validates malformed values and duplicate workloads', () => {
    const namespaced = compare(
      [{ name: 'db', namespace: 'blue' }],
      [workload(0, state(2), state(0))],
      [{ name: 'db', namespace: 'green' }],
      [workload(0, state(2), state(1))],
    );
    expect(namespaced.findings).toEqual([]);

    const inventory = project([{ name: 'db' }]);
    expect(() =>
      compareHelmStatefulOrdinalShift({
        before: inventory,
        after: inventory,
        effectiveNamespace: 'demo',
        beforeWorkloads: [workload(0, state(-1), omitted)],
        afterWorkloads: [],
      }),
    ).toThrow('invalid normalized input');
    expect(() =>
      compareHelmStatefulOrdinalShift({
        before: inventory,
        after: inventory,
        effectiveNamespace: 'demo',
        beforeWorkloads: [workload(0, state(1), omitted), workload(0, state(1), omitted)],
        afterWorkloads: [],
      }),
    ).toThrow('invalid normalized input');
    expect(() =>
      compareHelmStatefulOrdinalShift({
        before: inventory,
        after: inventory,
        effectiveNamespace: 'demo',
        beforeWorkloads: [workload(0, state(Number.MAX_SAFE_INTEGER), state(2))],
        afterWorkloads: [workload(0, state(1), state(2))],
      }),
    ).toThrow('invalid normalized input');
  });
});
