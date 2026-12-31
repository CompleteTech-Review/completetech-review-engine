import { describe, expect, it } from 'vitest';
import { checkHelmDownwardVolumePaths } from '../src/helm-downward-volume-paths.js';

const chart = { name: 'shop', version: '2.1.0' };
const workload = (volumes: unknown[]) => ({
  apiVersion: 'v1',
  kind: 'Pod',
  metadata: { name: 'api', namespace: 'prod' },
  spec: { volumes },
});
const item = (path: string, extra: object = {}) => ({
  path,
  fieldRef: { fieldPath: 'metadata.name' },
  ...extra,
});
const template = (documents: unknown[]) => ({ path: 'templates/pod.yaml', documents });
const input = (
  documents: unknown[],
  completeness: 'complete' | 'incomplete' | 'failed' = 'complete',
) => ({
  chart,
  renderRevision: 'render-1',
  completeness,
  templates: [template(documents)],
});

describe('Helm downwardAPI volume path conflicts', () => {
  it('reports duplicates and file-directory prefixes with workload, volume and item positions', () => {
    const result = checkHelmDownwardVolumePaths(
      input([
        workload([
          {
            name: 'metadata',
            downwardAPI: { items: [item('meta/name'), item('meta/name'), item('meta')] },
          },
        ]),
      ]),
    );

    expect(result.findings).toEqual([
      {
        code: 'duplicate-path',
        evidenceLevel: 'static_tool',
        workload: {
          apiVersion: 'v1',
          kind: 'Pod',
          name: 'api',
          namespace: 'prod',
          source: { templatePath: 'templates/pod.yaml', documentIndex: 0 },
        },
        volume: { name: 'metadata', index: 0 },
        firstItem: { sourceIndex: 0, itemIndex: 0 },
        secondItem: { sourceIndex: 0, itemIndex: 1 },
      },
      {
        code: 'file-directory-prefix',
        evidenceLevel: 'static_tool',
        workload: {
          apiVersion: 'v1',
          kind: 'Pod',
          name: 'api',
          namespace: 'prod',
          source: { templatePath: 'templates/pod.yaml', documentIndex: 0 },
        },
        volume: { name: 'metadata', index: 0 },
        firstItem: { sourceIndex: 0, itemIndex: 2 },
        secondItem: { sourceIndex: 0, itemIndex: 0 },
      },
      {
        code: 'file-directory-prefix',
        evidenceLevel: 'static_tool',
        workload: {
          apiVersion: 'v1',
          kind: 'Pod',
          name: 'api',
          namespace: 'prod',
          source: { templatePath: 'templates/pod.yaml', documentIndex: 0 },
        },
        volume: { name: 'metadata', index: 0 },
        firstItem: { sourceIndex: 0, itemIndex: 2 },
        secondItem: { sourceIndex: 0, itemIndex: 1 },
      },
    ]);
    expect(JSON.stringify(result)).not.toContain('meta/name');
    expect(result.evidenceCeiling).toBe('static_tool');
  });

  it('normalizes valid relative POSIX paths, allows shared directories, and checks projected blocks together', () => {
    const result = checkHelmDownwardVolumePaths(
      input([
        workload([
          { name: 'ok', downwardAPI: { items: [item('shared/./one')] } },
          { name: 'separate', downwardAPI: { items: [item('shared/one')] } },
          {
            name: 'projected',
            projected: {
              sources: [
                { downwardAPI: { items: [item('tree/left')] } },
                { downwardAPI: { items: [item('tree//right'), item('tree')] } },
              ],
            },
          },
        ]),
      ]),
    );
    expect(result.findings.map((f) => [f.code, f.volume.index, f.firstItem, f.secondItem])).toEqual(
      [
        [
          'file-directory-prefix',
          2,
          { sourceIndex: 1, itemIndex: 1 },
          { sourceIndex: 0, itemIndex: 0 },
        ],
        [
          'file-directory-prefix',
          2,
          { sourceIndex: 1, itemIndex: 1 },
          { sourceIndex: 1, itemIndex: 0 },
        ],
      ],
    );
  });

  it('ignores invalid traversal paths and unrelated volumes', () => {
    const result = checkHelmDownwardVolumePaths(
      input([
        workload([
          { name: 'a', downwardAPI: { items: [item('../escape'), item('safe')] } },
          { name: 'b', downwardAPI: { items: [item('safe')] } },
        ]),
      ]),
    );
    expect(result.findings).toEqual([]);
    expect(result.diagnostics).toEqual([
      {
        code: 'invalid-downward-path',
        evidenceLevel: 'static_tool',
        workload: expect.anything(),
        volume: { name: 'a', index: 0 },
        sourceIndex: 0,
        itemIndex: 0,
      },
    ]);
  });

  it('reports unresolved render identity and partial renders without claiming completeness', () => {
    const unresolved = checkHelmDownwardVolumePaths(
      input([
        {
          apiVersion: 'v1',
          kind: 'Pod',
          metadata: {},
          spec: { volumes: [{ name: 'x', downwardAPI: { items: [item('a'), item('a')] } }] },
        },
      ]),
    );
    expect(unresolved.diagnostics[0]?.code).toBe('unresolved-workload-identity');
    expect(unresolved.findings).toEqual([]);
    const unresolvedSource = checkHelmDownwardVolumePaths(
      input([workload([{ name: 'projected', projected: { sources: [{ downwardAPI: {} }] } }])]),
    );
    expect(unresolvedSource.diagnostics[0]?.code).toBe('unresolved-downward-source');
    expect(unresolvedSource.diagnostics[0]).toMatchObject({ volumeIndex: 0 });
    for (const completeness of ['incomplete', 'failed'] as const) {
      const partial = checkHelmDownwardVolumePaths(input([workload([])], completeness));
      expect(partial.completeness).toBe(completeness);
      expect(partial.findings).toEqual([]);
      expect(partial.diagnostics[0]?.code).toBe('render-unavailable');
    }
  });

  it('diagnoses downwardAPI volumes without a usable name and malformed volume lists', () => {
    for (const name of [undefined, '{{ .Values.volumeName }}']) {
      const unresolved = checkHelmDownwardVolumePaths(
        input([
          workload([
            {
              ...(name === undefined ? {} : { name }),
              downwardAPI: { items: [item('meta/name'), item('meta/name')] },
            },
          ]),
        ]),
      );
      expect(unresolved.findings).toEqual([]);
      expect(unresolved.diagnostics).toEqual([
        {
          code: 'unresolved-downward-source',
          evidenceLevel: 'static_tool',
          workloadSource: { templatePath: 'templates/pod.yaml', documentIndex: 0 },
          volumeIndex: 0,
        },
      ]);
    }

    const malformed = checkHelmDownwardVolumePaths(
      input([
        {
          apiVersion: 'v1',
          kind: 'Pod',
          metadata: { name: 'api' },
          spec: { volumes: { name: 'metadata', downwardAPI: { items: [item('meta/name')] } } },
        },
      ]),
    );
    expect(malformed.diagnostics).toEqual([
      {
        code: 'unresolved-downward-source',
        evidenceLevel: 'static_tool',
        workloadSource: { templatePath: 'templates/pod.yaml', documentIndex: 0 },
        volumeIndex: null,
      },
    ]);
  });

  it('rejects malformed envelopes and enforces the render inventory document limit', () => {
    expect(() =>
      checkHelmDownwardVolumePaths({ ...input([]), renderRevision: '../bad' }),
    ).toThrow();
    expect(() => checkHelmDownwardVolumePaths(input(Array(10_001).fill(workload([]))))).toThrow();
  });
});
