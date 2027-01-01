import { describe, expect, it } from 'vitest';
import {
  compareHelmEnvFromShadowing,
  type HelmEnvFromShadowSnapshot,
} from '../src/helm-env-from-shadowing.js';

const object = (name: string, keys: readonly string[], documentIndex: number) => ({
  kind: 'ConfigMap' as const,
  name,
  namespace: 'demo',
  keys,
  source: { templatePath: 'templates/config.yaml', documentIndex },
});
const ref = (targetName: string, prefix?: string) => ({
  targetKind: 'ConfigMap' as const,
  targetName,
  ...(prefix === undefined ? {} : { prefix }),
});
const make = (
  objects: HelmEnvFromShadowSnapshot['objects'],
  envFrom: HelmEnvFromShadowSnapshot['workloads'][number]['containers'][number]['envFrom'],
  options: Partial<HelmEnvFromShadowSnapshot> = {},
): HelmEnvFromShadowSnapshot => ({
  chart: { name: 'shop', version: '1.0.0' },
  renderRevision: 'render-1',
  completeness: 'complete',
  authority: 'authoritative',
  externalInventoryComplete: true,
  objects,
  workloads: [
    {
      workload: {
        apiVersion: 'apps/v1',
        kind: 'Deployment',
        name: 'api',
        namespace: 'demo',
        source: { templatePath: 'templates/workload.yaml', documentIndex: 0 },
      },
      containers: [{ name: 'app', envFrom, explicitEnvNames: [] }],
    },
  ],
  ...options,
});
const compare = (before: HelmEnvFromShadowSnapshot, after: HelmEnvFromShadowSnapshot) =>
  compareHelmEnvFromShadowing({ before, after });

describe('Helm envFrom shadowing', () => {
  it('reports a same-key collision only when reordered sources change the winner', () => {
    const objects = [object('base', ['MODE', 'PORT'], 0), object('override', ['MODE'], 1)];
    const result = compare(
      make(objects, [ref('base'), ref('override')]),
      make(objects, [ref('override'), ref('base')]),
    );
    expect(result.findings).toEqual([
      expect.objectContaining({
        key: 'MODE',
        before: { kind: 'ConfigMap', name: 'override', source: objects[1]!.source },
        after: { kind: 'ConfigMap', name: 'base', source: objects[0]!.source },
      }),
    ]);
    expect(result.evidenceCeiling).toBe('static_tool');
  });

  it('resolves prefixed keys and ignores non-overlapping names', () => {
    const objects = [object('one', ['A'], 0), object('two', ['B'], 1)];
    const result = compare(
      make(objects, [ref('one', 'LEFT_'), ref('two', 'RIGHT_')]),
      make(objects, [ref('two', 'RIGHT_'), ref('one', 'LEFT_')]),
    );
    expect(result.findings).toEqual([]);
    expect(result.diagnostics).toEqual([]);
  });

  it('honors explicit env overrides on both sides', () => {
    const objects = [object('one', ['MODE'], 0), object('two', ['MODE'], 1)];
    const before = make(objects, [ref('one'), ref('two')], {
      workloads: make(objects, []).workloads.map((w) => ({
        ...w,
        containers: [
          { ...w.containers[0]!, envFrom: [ref('one'), ref('two')], explicitEnvNames: ['MODE'] },
        ],
      })),
    });
    const after = make(objects, [ref('two'), ref('one')], {
      workloads: make(objects, []).workloads.map((w) => ({
        ...w,
        containers: [
          { ...w.containers[0]!, envFrom: [ref('two'), ref('one')], explicitEnvNames: ['MODE'] },
        ],
      })),
    });
    expect(compare(before, after).findings).toEqual([]);
  });

  it('detects switches in either order and produces deterministic results', () => {
    const objects = [object('one', ['MODE'], 0), object('two', ['MODE'], 1)];
    const a = make(objects, [ref('one'), ref('two')]);
    const b = make(objects, [ref('two'), ref('one')]);
    expect(compare(a, b).findings[0]).toMatchObject({
      before: { name: 'two' },
      after: { name: 'one' },
    });
    expect(compare(b, a).findings[0]).toMatchObject({
      before: { name: 'one' },
      after: { name: 'two' },
    });
    expect(compare(a, b)).toEqual(compare(a, b));
  });

  it('ignores optional absent objects without treating the result as incomplete', () => {
    const result = compare(
      make([], [{ ...ref('optional'), optional: true }]),
      make([], [{ ...ref('optional'), optional: true }]),
    );
    expect(result).toMatchObject({ findings: [], diagnostics: [] });
  });

  it('distinguishes partial external inventories from clean comparisons', () => {
    const result = compare(
      make([object('known', ['MODE'], 0)], [ref('known')]),
      make([object('known', ['MODE'], 0)], [ref('known')], { externalInventoryComplete: false }),
    );
    expect(result).toMatchObject({
      findings: [],
      diagnostics: [{ code: 'external-inventory-incomplete', evidenceLevel: 'static_tool' }],
    });
  });

  it('does not expose object values and marks missing required inventory incomplete', () => {
    const incomplete = compare(make([], [ref('missing')]), make([], [ref('missing')]));
    expect(incomplete.diagnostics[0]?.code).toBe('source-inventory-incomplete');
    expect(JSON.stringify(incomplete)).not.toMatch(/value|secret/i);
  });
});
