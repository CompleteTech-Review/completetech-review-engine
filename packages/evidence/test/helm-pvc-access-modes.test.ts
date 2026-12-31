import { describe, expect, it } from 'vitest';
import {
  compareHelmPvcAccessModes,
  type HelmPvcObservation,
} from '../src/helm-pvc-access-modes.js';
import { projectHelmRenderInventory } from '../src/helm-render-inventory.js';

const chart = { name: 'storage-app', version: '1.0.0' };
const pvc = (documentIndex: number, name: string, namespace?: string) => ({
  documentIndex,
  apiVersion: 'v1',
  kind: 'PersistentVolumeClaim',
  name,
  ...(namespace === undefined ? {} : { namespace }),
});
const pod = (documentIndex: number, name: string, namespace?: string) => ({
  documentIndex,
  apiVersion: 'v1',
  kind: 'Pod',
  name,
  ...(namespace === undefined ? {} : { namespace }),
});
const project = (
  revision: string,
  templates: readonly { path: string; documents: ReturnType<typeof pvc>[] }[],
  completeness: 'complete' | 'incomplete' | 'failed' = 'complete',
  version = chart.version,
) =>
  projectHelmRenderInventory({
    chart: { ...chart, version },
    renderRevision: revision,
    completeness,
    templates,
    validation: {
      chart: { ...chart, version },
      renderRevision: revision,
      report: [],
    },
  });
const claim = (
  name: string,
  accessModes: readonly string[] | undefined,
  namespace?: string,
): HelmPvcObservation => ({
  apiVersion: 'v1',
  kind: 'PersistentVolumeClaim',
  name,
  ...(namespace === undefined ? {} : { namespace }),
  ...(accessModes === undefined ? {} : { accessModes }),
});
const compare = (
  before: ReturnType<typeof project>,
  after: ReturnType<typeof project>,
  beforeObservations: readonly HelmPvcObservation[],
  afterObservations: readonly HelmPvcObservation[],
  beforeContext = 'prod-values-v1',
  afterContext = beforeContext,
) =>
  compareHelmPvcAccessModes({
    before,
    after,
    beforeObservations,
    afterObservations,
    renderContext: { before: beforeContext, after: afterContext },
  });

describe('Helm PVC access mode comparison', () => {
  it('reports loss of ReadWriteMany while ReadWriteOnce remains and preserves source across template moves', () => {
    const before = project('rev-1', [
      { path: 'templates/storage.yaml', documents: [pvc(0, 'shared', 'apps')] },
    ]);
    const after = project(
      'rev-2',
      [{ path: 'templates/claims/shared.yaml', documents: [pvc(4, 'shared', 'apps')] }],
      'complete',
      '1.1.0',
    );
    const result = compare(
      before,
      after,
      [claim('shared', ['ReadWriteOnce', 'ReadWriteMany'], 'apps')],
      [claim('shared', ['ReadWriteOnce'], 'apps')],
    );
    expect(result).toEqual({
      losses: [
        {
          code: 'access-mode-lost',
          apiVersion: 'v1',
          kind: 'PersistentVolumeClaim',
          name: 'shared',
          namespace: 'apps',
          removedModes: ['ReadWriteMany'],
          beforeModes: ['ReadWriteMany', 'ReadWriteOnce'],
          afterModes: ['ReadWriteOnce'],
          beforeSource: { templatePath: 'templates/storage.yaml', documentIndex: 0 },
          source: { templatePath: 'templates/claims/shared.yaml', documentIndex: 4 },
          evidenceLevel: 'static_tool',
        },
      ],
      unassessed: [],
      diagnostics: [],
      evidenceCeiling: 'static_tool',
    });
  });

  it('reports replacement of an access mode by another mode', () => {
    const before = project('rev-1', [
      { path: 'templates/pvc.yaml', documents: [pvc(1, 'uploads', 'media')] },
    ]);
    const after = project('rev-2', [
      { path: 'templates/pvc.yaml', documents: [pvc(2, 'uploads', 'media')] },
    ]);
    const result = compare(
      before,
      after,
      [claim('uploads', ['ReadWriteMany'], 'media')],
      [claim('uploads', ['ReadOnlyMany'], 'media')],
    );
    expect(result.losses).toEqual([
      {
        code: 'access-mode-lost',
        apiVersion: 'v1',
        kind: 'PersistentVolumeClaim',
        name: 'uploads',
        namespace: 'media',
        removedModes: ['ReadWriteMany'],
        beforeModes: ['ReadWriteMany'],
        afterModes: ['ReadOnlyMany'],
        beforeSource: { templatePath: 'templates/pvc.yaml', documentIndex: 1 },
        source: { templatePath: 'templates/pvc.yaml', documentIndex: 2 },
        evidenceLevel: 'static_tool',
      },
    ]);
    expect(result.unassessed).toEqual([]);
  });

  it('treats additive changes, reordering, duplicates and ReadWriteOncePod as clean when no mode is lost', () => {
    const before = project('rev-1', [
      {
        path: 'templates/pvc.yaml',
        documents: [pvc(0, 'data', 'apps'), pvc(1, 'pod-vol', 'apps')],
      },
    ]);
    const after = project('rev-2', [
      {
        path: 'templates/pvc.yaml',
        documents: [pvc(2, 'pod-vol', 'apps'), pvc(0, 'data', 'apps')],
      },
    ]);
    const result = compare(
      before,
      after,
      [
        claim('data', ['ReadWriteMany', 'ReadWriteOnce', 'ReadWriteOnce'], 'apps'),
        claim('pod-vol', ['ReadWriteOncePod'], 'apps'),
      ],
      [
        claim('pod-vol', ['ReadWriteOncePod', 'ReadOnlyMany'], 'apps'),
        claim('data', ['ReadWriteOnce', 'ReadOnlyMany', 'ReadWriteMany'], 'apps'),
      ],
    );
    expect(result).toEqual({
      losses: [],
      unassessed: [],
      diagnostics: [],
      evidenceCeiling: 'static_tool',
    });
  });

  it('keeps same claim names in different namespaces distinct and ignores non-PVC resources', () => {
    const before = project('rev-1', [
      {
        path: 'templates/pvc.yaml',
        documents: [pvc(0, 'data', 'alpha'), pvc(1, 'data', 'beta'), pod(2, 'data', 'alpha')],
      },
    ]);
    const after = project('rev-2', [
      {
        path: 'templates/pvc.yaml',
        documents: [pvc(0, 'data', 'beta'), pvc(1, 'data', 'alpha'), pod(2, 'data', 'alpha')],
      },
    ]);
    const result = compare(
      before,
      after,
      [
        claim('data', ['ReadWriteMany', 'ReadWriteOnce'], 'alpha'),
        claim('data', ['ReadWriteOnce'], 'beta'),
      ],
      [
        claim('data', ['ReadWriteMany', 'ReadWriteOnce'], 'alpha'),
        claim('data', ['ReadWriteOnce'], 'beta'),
      ],
    );
    expect(result.losses).toEqual([]);
    expect(result.unassessed).toEqual([]);
  });

  it('matches claims with omitted namespace only against claims with omitted namespace', () => {
    const before = project('rev-1', [
      { path: 'templates/pvc.yaml', documents: [pvc(0, 'cache'), pvc(1, 'cache', 'prod')] },
    ]);
    const after = project('rev-2', [
      { path: 'templates/pvc.yaml', documents: [pvc(3, 'cache'), pvc(4, 'cache', 'prod')] },
    ]);
    const result = compare(
      before,
      after,
      [claim('cache', ['ReadWriteMany']), claim('cache', ['ReadWriteOnce'], 'prod')],
      [claim('cache', ['ReadWriteOnce']), claim('cache', ['ReadWriteOnce'], 'prod')],
    );
    expect(result.losses).toHaveLength(1);
    expect(result.losses[0]?.namespace).toBeUndefined();
    expect(result.losses[0]?.removedModes).toEqual(['ReadWriteMany']);
  });

  it('keeps missing declarations and unsupported access modes distinct from clean comparisons', () => {
    const before = project('rev-1', [
      {
        path: 'templates/pvc.yaml',
        documents: [
          pvc(0, 'missing-after', 'apps'),
          pvc(1, 'missing-before', 'apps'),
          pvc(2, 'empty-after', 'apps'),
          pvc(3, 'unknown-after', 'apps'),
          pvc(4, 'unknown-before', 'apps'),
        ],
      },
    ]);
    const after = project('rev-2', [
      {
        path: 'templates/pvc.yaml',
        documents: [
          pvc(10, 'missing-after', 'apps'),
          pvc(11, 'missing-before', 'apps'),
          pvc(12, 'empty-after', 'apps'),
          pvc(13, 'unknown-after', 'apps'),
          pvc(14, 'unknown-before', 'apps'),
        ],
      },
    ]);
    const result = compare(
      before,
      after,
      [
        claim('missing-after', ['ReadWriteMany'], 'apps'),
        claim('empty-after', ['ReadWriteMany'], 'apps'),
        claim('unknown-after', ['ReadWriteOnce'], 'apps'),
        claim('unknown-before', ['CustomVendorMode'], 'apps'),
      ],
      [
        claim('missing-before', ['ReadWriteOnce'], 'apps'),
        claim('empty-after', [], 'apps'),
        claim('unknown-after', ['CustomVendorMode'], 'apps'),
        claim('unknown-before', ['ReadWriteOnce'], 'apps'),
      ],
    );
    expect(result.losses).toEqual([]);
    expect(result.diagnostics).toEqual([]);
    expect(result.unassessed).toEqual([
      {
        code: 'access-modes-unavailable',
        apiVersion: 'v1',
        kind: 'PersistentVolumeClaim',
        name: 'empty-after',
        namespace: 'apps',
        source: { templatePath: 'templates/pvc.yaml', documentIndex: 12 },
        evidenceLevel: 'static_tool',
      },
      {
        code: 'access-modes-unavailable',
        apiVersion: 'v1',
        kind: 'PersistentVolumeClaim',
        name: 'missing-after',
        namespace: 'apps',
        source: { templatePath: 'templates/pvc.yaml', documentIndex: 10 },
        evidenceLevel: 'static_tool',
      },
      {
        code: 'prior-access-modes-unavailable',
        apiVersion: 'v1',
        kind: 'PersistentVolumeClaim',
        name: 'missing-before',
        namespace: 'apps',
        source: { templatePath: 'templates/pvc.yaml', documentIndex: 11 },
        evidenceLevel: 'static_tool',
      },
      {
        code: 'unsupported-access-mode',
        apiVersion: 'v1',
        kind: 'PersistentVolumeClaim',
        name: 'unknown-after',
        namespace: 'apps',
        source: { templatePath: 'templates/pvc.yaml', documentIndex: 13 },
        evidenceLevel: 'static_tool',
      },
      {
        code: 'prior-unsupported-access-mode',
        apiVersion: 'v1',
        kind: 'PersistentVolumeClaim',
        name: 'unknown-before',
        namespace: 'apps',
        source: { templatePath: 'templates/pvc.yaml', documentIndex: 14 },
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('produces deterministic ordering independent of input order', () => {
    const docsA = [pvc(0, 'b', 'ns1'), pvc(1, 'a', 'ns2'), pvc(2, 'a', 'ns1')];
    const docsB = [pvc(2, 'a', 'ns2'), pvc(0, 'a', 'ns1'), pvc(1, 'b', 'ns1')];
    const obsBefore = [
      claim('b', ['ReadWriteMany', 'ReadWriteOnce'], 'ns1'),
      claim('a', ['ReadWriteMany', 'ReadWriteOnce'], 'ns2'),
      claim('a', ['ReadWriteMany', 'ReadWriteOnce'], 'ns1'),
    ];
    const obsAfter = [
      claim('a', ['ReadWriteOnce'], 'ns2'),
      claim('b', ['ReadWriteOnce'], 'ns1'),
      claim('a', ['ReadWriteOnce'], 'ns1'),
    ];
    const first = compare(
      project('rev-1', [{ path: 'templates/pvc.yaml', documents: docsA }]),
      project('rev-2', [{ path: 'templates/pvc.yaml', documents: docsB }]),
      obsBefore,
      obsAfter,
    );
    const second = compare(
      project('rev-1', [{ path: 'templates/pvc.yaml', documents: [...docsA].reverse() }]),
      project('rev-2', [{ path: 'templates/pvc.yaml', documents: [...docsB].reverse() }]),
      [...obsBefore].reverse(),
      [...obsAfter].reverse(),
    );
    expect(first).toEqual(second);
    expect(first.losses.map((loss) => [loss.namespace, loss.name])).toEqual([
      ['ns1', 'a'],
      ['ns1', 'b'],
      ['ns2', 'a'],
    ]);
  });

  it('reports diagnostics instead of losses for incomplete, failed or incomparable renders', () => {
    const complete = project('rev-1', [
      { path: 'templates/pvc.yaml', documents: [pvc(0, 'data', 'apps')] },
    ]);
    for (const completeness of ['incomplete', 'failed'] as const) {
      const result = compare(
        complete,
        project('rev-2', [], completeness),
        [claim('data', ['ReadWriteMany'], 'apps')],
        [],
      );
      expect(result).toEqual({
        losses: [],
        unassessed: [],
        diagnostics: [{ code: 'render-unavailable', evidenceLevel: 'static_tool' }],
        evidenceCeiling: 'static_tool',
      });
    }
    const mismatch = compare(
      complete,
      project('rev-2', [{ path: 'templates/pvc.yaml', documents: [pvc(0, 'data', 'apps')] }]),
      [claim('data', ['ReadWriteMany'], 'apps')],
      [claim('data', ['ReadWriteOnce'], 'apps')],
      'context-a',
      'context-b',
    );
    expect(mismatch).toEqual({
      losses: [],
      unassessed: [],
      diagnostics: [{ code: 'incomparable-render-context', evidenceLevel: 'static_tool' }],
      evidenceCeiling: 'static_tool',
    });
  });

  it('rejects malformed, mismatched and duplicate inputs', () => {
    const before = project('rev-1', [
      { path: 'templates/pvc.yaml', documents: [pvc(0, 'data', 'apps')] },
    ]);
    const after = project('rev-2', [
      { path: 'templates/pvc.yaml', documents: [pvc(0, 'data', 'apps')] },
    ]);
    const otherChart = projectHelmRenderInventory({
      chart: { name: 'other', version: '1.0.0' },
      renderRevision: 'rev-2',
      completeness: 'complete',
      templates: [],
      validation: {
        chart: { name: 'other', version: '1.0.0' },
        renderRevision: 'rev-2',
        report: [],
      },
    });

    expect(() =>
      compare(before, otherChart, [claim('data', ['ReadWriteOnce'], 'apps')], []),
    ).toThrow('invalid normalized input');
    expect(() =>
      compare(
        before,
        after,
        [claim('data', ['ReadWriteOnce'], 'apps'), claim('data', ['ReadWriteMany'], 'apps')],
        [claim('data', ['ReadWriteOnce'], 'apps')],
      ),
    ).toThrow('invalid normalized input');
    expect(() =>
      compare(
        before,
        after,
        [claim('unknown', ['ReadWriteOnce'], 'apps')],
        [claim('data', ['ReadWriteOnce'], 'apps')],
      ),
    ).toThrow('invalid normalized input');
    expect(() =>
      compare(
        before,
        after,
        [claim('data', [''], 'apps')],
        [claim('data', ['ReadWriteOnce'], 'apps')],
      ),
    ).toThrow('invalid normalized input');
    expect(() =>
      compare(
        before,
        after,
        [{ ...claim('data', ['ReadWriteOnce'], 'apps'), kind: 'Pod' as 'PersistentVolumeClaim' }],
        [claim('data', ['ReadWriteOnce'], 'apps')],
      ),
    ).toThrow('invalid normalized input');
    expect(() =>
      compare(
        before,
        after,
        [
          {
            ...claim('data', ['ReadWriteOnce'], 'apps'),
            accessModes: 'ReadWriteOnce' as unknown as string[],
          },
        ],
        [claim('data', ['ReadWriteOnce'], 'apps')],
      ),
    ).toThrow('invalid normalized input');
    expect(() =>
      compare(
        project('rev-1', [
          {
            path: 'templates/pvc.yaml',
            documents: [pvc(0, 'data', 'apps'), pvc(1, 'data', 'apps')],
          },
        ]),
        after,
        [claim('data', ['ReadWriteOnce'], 'apps')],
        [claim('data', ['ReadWriteOnce'], 'apps')],
      ),
    ).toThrow('invalid normalized input');
    expect(() =>
      compare(
        before,
        after,
        [claim('data', ['ReadWriteOnce'], 'apps')],
        [claim('data', ['ReadWriteOnce'], 'apps')],
        '',
      ),
    ).toThrow('invalid normalized input');
  });

  it('bounds observations and resources to 10,000 entries', () => {
    const before = project('rev-1', []);
    const after = project('rev-2', []);
    const tooMany = Array.from({ length: 10001 }, (_, i) => claim(`pvc-${i}`, ['ReadWriteOnce']));
    expect(() => compare(before, after, tooMany, [])).toThrow('invalid normalized input');
    expect(() => compare(before, after, [], tooMany)).toThrow('invalid normalized input');
  });
});
