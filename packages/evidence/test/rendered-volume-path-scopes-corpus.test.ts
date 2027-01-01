import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { describe, expect, it } from 'vitest';
import {
  checkHelmDownwardVolumePaths,
  type HelmDownwardPathFinding,
} from '../src/helm-downward-volume-paths.js';
import {
  reviewHelmContainerVolumeMounts,
  type HelmVolumeMountObservation,
  type HelmVolumeMountPathCollision,
} from '../src/helm-init-volume-mounts.js';
import type { HelmChartIdentity, HelmRenderCompleteness } from '../src/helm-render-inventory.js';

interface Container {
  name: string;
  volumeMounts: { name: string; mountPath: string }[];
}

interface Pod {
  apiVersion: 'v1';
  kind: 'Pod';
  metadata: { name: string; namespace: string };
  spec: { volumes: unknown[]; containers: Container[]; initContainers: Container[] };
}

interface Render {
  chart: HelmChartIdentity;
  renderRevision: string;
  completeness: HelmRenderCompleteness;
  templates: { path: string; documents: Pod[] }[];
}

interface CorpusCase {
  id: string;
  input: Render;
  expected: {
    diagnostic?: 'render-unavailable';
    files: HelmDownwardPathFinding[];
    mounts: HelmVolumeMountPathCollision[];
  };
}

const corpusPath = new URL(
  '../../../fixtures/evaluation/rendered-volume-path-scopes-corpus-v1/corpus.json',
  import.meta.url,
);
const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as {
  version: number;
  cases: CorpusCase[];
};

function replay(input: Render) {
  const { templates, ...render } = input;
  const observations: HelmVolumeMountObservation[] = [];
  for (const { path, documents } of templates) {
    documents.forEach(({ apiVersion, kind, metadata, spec }, documentIndex) => {
      const workload = { apiVersion, kind, ...metadata };
      for (const [containerKind, containers] of [
        ['container', spec.containers],
        ['initContainer', spec.initContainers],
      ] as const) {
        for (const container of containers) {
          container.volumeMounts.forEach(({ name, mountPath }, mountIndex) => {
            observations.push({
              workload,
              container: { kind: containerKind, name: container.name },
              volumeName: name,
              mountPath,
              source: { templatePath: path, documentIndex, mountIndex },
            });
          });
        }
      }
    });
  }
  return {
    files: checkHelmDownwardVolumePaths(input),
    mounts: reviewHelmContainerVolumeMounts({ ...render, observations }),
  };
}

interface Sample<T> {
  expected: readonly T[];
  actual: readonly T[];
}

function score<T>(samples: Sample<T>[]) {
  let truePositives = 0;
  let falsePositives = 0;
  let misses = 0;
  for (const { expected, actual } of samples) {
    // A witness can be consumed only once, and only within its own render.
    const remaining = [...expected];
    for (const finding of actual) {
      const index = remaining.findIndex((label) => isDeepStrictEqual(label, finding));
      if (index === -1) {
        falsePositives++;
      } else {
        remaining.splice(index, 1);
        truePositives++;
      }
    }
    misses += remaining.length;
  }
  const observed = truePositives + falsePositives;
  const labelled = truePositives + misses;
  return {
    truePositives,
    falsePositives,
    misses,
    precision: observed ? truePositives / observed : null,
    recall: labelled ? truePositives / labelled : null,
  };
}

describe('InfraSentry rendered volume path scopes v1', () => {
  it('scores file pairs and container collisions separately, excluding unavailable renders', () => {
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map(({ id }) => id)).toEqual([
      'seeded-scopes',
      'clean-shared-paths',
      'partial-render',
    ]);
    const fileSamples: Sample<HelmDownwardPathFinding>[] = [];
    const mountSamples: Sample<HelmVolumeMountPathCollision>[] = [];
    const unavailable: string[] = [];

    for (const { id, input, expected } of corpus.cases) {
      const { files, mounts } = replay(input);
      for (const result of [files, mounts]) {
        expect(result, id).toMatchObject({
          chart: input.chart,
          renderRevision: input.renderRevision,
          completeness: input.completeness,
          evidenceCeiling: 'static_tool',
        });
      }
      if (expected.diagnostic) {
        unavailable.push(id);
        expect(input.completeness).toBe('incomplete');
        const diagnostic = { code: expected.diagnostic, evidenceLevel: 'static_tool' };
        expect(expected.files).toEqual([]);
        expect(expected.mounts).toEqual([]);
        expect(files.findings).toEqual([]);
        expect(files.diagnostics).toEqual([diagnostic]);
        expect(mounts.status).toBe('inconclusive');
        expect(mounts.collisions).toEqual([]);
        expect(mounts.groups).toEqual([]);
        expect(mounts.diagnostics).toEqual([{ ...diagnostic, completeness: 'incomplete' }]);
        continue;
      }
      expect(input.completeness, id).toBe('complete');
      expect(files.diagnostics, id).toEqual([]);
      expect(mounts.status, id).toBe('complete');
      expect(mounts.diagnostics, id).toEqual([]);
      expect(mounts.uncertainMounts, id).toEqual([]);
      fileSamples.push({ expected: expected.files, actual: files.findings });
      mountSamples.push({ expected: expected.mounts, actual: mounts.collisions });
    }

    const scores = { files: score(fileSamples), mounts: score(mountSamples), unavailable };
    console.info('Rendered volume path scopes v1', scores);
    expect(scores).toEqual({
      files: { truePositives: 3, falsePositives: 0, misses: 0, precision: 1, recall: 1 },
      mounts: { truePositives: 2, falsePositives: 0, misses: 0, precision: 1, recall: 1 },
      unavailable: ['partial-render'],
    });
  });

  it('keeps distinct children and different volumes mounted at the same path by siblings clean', () => {
    const clean = corpus.cases.find(({ id }) => id === 'clean-shared-paths')!;
    expect(clean.input.templates[0]!.documents[0]!.spec.volumes[1]).toMatchObject({
      projected: {
        sources: [
          { downwardAPI: { items: [{ path: 'identity/labels' }, { path: 'profile/name' }] } },
          { configMap: { name: 'defaults' } },
          { downwardAPI: { items: [{ path: 'profile/namespace' }, { path: 'identity/uid' }] } },
        ],
      },
    });
    const { files, mounts } = replay(clean.input);
    expect(files.findings).toEqual([]);
    expect(mounts.collisions).toEqual([]);
    expect(mounts.groups).toMatchObject([
      {
        container: { kind: 'container', name: 'loader' },
        mounts: [{ volumeName: 'facts', mountPath: '/run/import' }],
      },
      {
        container: { kind: 'container', name: 'reporter' },
        mounts: [{ volumeName: 'work', mountPath: '/run/import' }],
      },
      { container: { kind: 'initContainer', name: 'prepare' } },
    ]);
  });

  it('would find both collisions if the partial inventory were marked complete', () => {
    const { input } = corpus.cases.find(({ id }) => id === 'partial-render')!;
    const { files, mounts } = replay({ ...input, completeness: 'complete' });
    expect(files.findings.map(({ code }) => code)).toEqual(['duplicate-path']);
    expect(mounts.collisions.map(({ code }) => code)).toEqual(['volume-mount-path-collision']);
  });

  it('penalizes a mislabelled projected item and a mislabelled mount source', () => {
    const { input, expected } = corpus.cases.find(({ id }) => id === 'seeded-scopes')!;
    const { files, mounts } = replay(input);
    const wrongFiles = expected.files.map((label) =>
      label.code === 'duplicate-path'
        ? { ...label, secondItem: { sourceIndex: 2, itemIndex: 1 } }
        : label,
    );
    expect(score([{ expected: wrongFiles, actual: files.findings }])).toEqual({
      truePositives: 2,
      falsePositives: 1,
      misses: 1,
      precision: 2 / 3,
      recall: 2 / 3,
    });

    const wrongMounts = expected.mounts.map((label) => {
      if (label.workload.namespace !== 'blue') return label;
      const [facts, work] = label.volumes;
      return {
        ...label,
        volumes: [
          { volumeName: 'facts', sources: work!.sources },
          { volumeName: 'work', sources: facts!.sources },
        ],
      };
    });
    expect(score([{ expected: wrongMounts, actual: mounts.collisions }])).toEqual({
      truePositives: 1,
      falsePositives: 1,
      misses: 1,
      precision: 0.5,
      recall: 0.5,
    });
  });

  it('counts a repeated observation as an extra without reducing recall', () => {
    const { input, expected } = corpus.cases.find(({ id }) => id === 'seeded-scopes')!;
    const { collisions } = replay(input).mounts;
    const actual = [...collisions, collisions[0]!];
    expect(score([{ expected: expected.mounts, actual }])).toEqual({
      truePositives: 2,
      falsePositives: 1,
      misses: 0,
      precision: 2 / 3,
      recall: 1,
    });
  });
});
