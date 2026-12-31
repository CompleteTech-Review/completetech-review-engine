import { describe, expect, it } from 'vitest';
import {
  compareHelmContainerMountShadow,
  type HelmMountShadowRender,
  type HelmShadowMount,
  type HelmShadowWorkload,
} from '../src/helm-container-mount-shadow.js';

const files = ['tls/client.crt', 'tls/private/client.key', 'tls-old/ca.crt', 'app.ini'].map(
  (path, itemIndex) => ({ path, itemIndex, sourceIndex: 2, key: 'file-' + itemIndex }),
);
const settings = { volumeName: 'settings', files };
const scratch = { volumeName: 'scratch', files: [] };
const parent = { volumeName: 'settings', mountPath: '/config', mountIndex: 0 };
const nested = { volumeName: 'scratch', mountPath: '/config/tls', mountIndex: 1 };
const app = { kind: 'container', name: 'web' } as const;
const oldSource = { templatePath: 'templates/old.yaml', documentIndex: 1 };
const newSource = { templatePath: 'templates/web.yaml', documentIndex: 0 };

function workload(
  mounts: readonly HelmShadowMount[],
  overrides: Partial<HelmShadowWorkload> = {},
): HelmShadowWorkload {
  return {
    apiVersion: 'apps/v1',
    kind: 'Deployment',
    name: 'frontend',
    source: newSource,
    volumes: [settings, scratch],
    containers: [{ ...app, mounts }],
    ...overrides,
  };
}

function render(revision: string, workloads: readonly HelmShadowWorkload[]): HelmMountShadowRender {
  return {
    chart: { name: 'shop', version: '1.0.' + revision },
    renderRevision: revision,
    completeness: 'complete',
    workloads,
  };
}

const before = render('1', [workload([parent], { source: oldSource })]);
const after = render('2', [workload([parent, nested])]);
const pair = { before, after, renderContext: { before: 'staging', after: 'staging' } };
function compare(current: HelmShadowWorkload, prior = before.workloads[0]!) {
  return compareHelmContainerMountShadow({
    ...pair,
    before: render('1', [prior]),
    after: render('2', [current]),
  });
}

describe('Helm container mount shadows', () => {
  it('attributes each retained file under a new directory mount to both renders and the new mount', () => {
    const moved = { ...parent, mountIndex: 3 };
    const result = compare(workload([nested, moved]));
    expect(result).toMatchObject({
      status: 'complete',
      evidenceCeiling: 'static_tool',
      diagnostics: [],
      before: { chart: before.chart, renderRevision: '1' },
      after: { chart: after.chart, renderRevision: '2' },
    });
    expect(result.findings).toEqual(
      files.slice(0, 2).map((file) => ({
        code: 'projected-file-shadowed',
        evidenceLevel: 'static_tool',
        workload: { apiVersion: 'apps/v1', kind: 'Deployment', name: 'frontend' },
        container: app,
        filePath: '/config/' + file.path,
        before: { source: oldSource, mount: parent, file },
        after: { source: newSource, mount: moved, file },
        obscuringMount: nested,
      })),
    );
  });

  it('includes exact file targets and handles a root mount with a static directory subPath', () => {
    const root = { ...parent, mountPath: '/', subPath: 'tls' };
    const cover = { ...nested, mountPath: '/client.crt' };
    const result = compare(workload([root, cover]), workload([root]));
    expect(result.findings).toMatchObject([{ filePath: '/client.crt', obscuringMount: cover }]);
  });

  it.each(['/config/t', '/config/tls/client', '/config/tls/client.crt/more', '/config2/tls', '/'])(
    'leaves unrelated files visible for %s',
    (mountPath) => {
      expect(compare(workload([parent, { ...nested, mountPath }])).findings).toEqual([]);
    },
  );

  it('ignores unchanged visible files, existing overlaps and replacements of an existing overlap', () => {
    expect(compare(workload([parent])).findings).toEqual([]);
    expect(compare(workload([parent, nested]), workload([nested, parent])).findings).toEqual([]);
    const deeper = { ...nested, mountPath: '/config/tls/private' };
    expect(compare(workload([parent, deeper]), workload([parent, nested])).findings).toEqual([]);
  });

  it('reports one first covering mount per file and ignores files re-exposed by static subPath', () => {
    const restore = {
      ...parent,
      mountPath: '/config/tls/client.crt',
      mountIndex: 2,
      subPath: 'tls/client.crt',
    };
    const deeper = { ...nested, mountIndex: 3, mountPath: '/config/tls/private' };
    expect(compare(workload([deeper, restore, parent, nested])).findings).toMatchObject([
      { filePath: '/config/tls/private/client.key', obscuringMount: nested },
    ]);
  });

  it('attributes a shadow to the first mount that actually changes the exposed volume path', () => {
    const sameDirectory = { ...nested, volumeName: 'settings', subPath: 'tls' };
    const blocker = { ...nested, mountIndex: 2, mountPath: '/config/tls/private' };
    expect(compare(workload([parent, sameDirectory, blocker])).findings).toMatchObject([
      { filePath: '/config/tls/private/client.key', obscuringMount: blocker },
    ]);
  });

  it('requires a retained projection, mount and volume', () => {
    const empty = { volumes: [{ ...settings, files: [] }, scratch] };
    const current = workload([parent, nested]);
    expect(compare(workload([parent, nested], empty))).toMatchObject({
      status: 'complete',
      findings: [],
      diagnostics: [],
    });
    expect(compare(current, workload([parent], empty)).findings).toEqual([]);
    expect(compare(current, workload([{ ...parent, mountPath: '/other' }])).findings).toEqual([]);
    expect(
      compare(
        current,
        workload([{ ...parent, volumeName: 'other' }], {
          volumes: [{ ...settings, volumeName: 'other' }],
        }),
      ).findings,
    ).toEqual([]);
    expect(compare(workload([nested])).findings).toEqual([]);
    expect(
      compare(
        workload([parent, nested], {
          volumes: [{ ...settings, files: files.map((f) => ({ ...f, key: 'changed' })) }, scratch],
        }),
      ).findings,
    ).toEqual([]);
  });

  it.each([
    { name: 'backend' },
    { namespace: 'default' },
    { apiVersion: 'apps/v2' },
    { kind: 'DaemonSet' },
  ])('matches every workload identity component exactly %j', (identity) => {
    expect(compare(workload([parent, nested], identity)).findings).toEqual([]);
  });

  it('isolates namespaces, sibling containers and init containers with the same name', () => {
    const init = { ...app, kind: 'initContainer' } as const;
    const split = workload([], {
      containers: [
        { ...app, mounts: [parent] },
        { ...init, mounts: [nested] },
        { ...app, name: 'worker', mounts: [nested] },
      ],
    });
    expect(compare(split).findings).toEqual([]);
    const mounts = [parent, nested];
    const current = workload([], {
      namespace: 'blue',
      containers: [
        { ...init, mounts },
        { ...app, mounts },
      ],
    });
    const prior = workload([], { namespace: 'blue', containers: [{ ...init, mounts: [parent] }] });
    expect(compare(current, prior).findings.map((f) => f.container)).toEqual([init, init]);
    expect(
      compare(workload(mounts, { namespace: 'red' }), workload([parent], { namespace: 'blue' }))
        .findings,
    ).toEqual([]);
  });

  it('distinguishes unavailable projections from empty inventories on either side', () => {
    const unknown = { volumes: [{ volumeName: 'settings' }, scratch] };
    const result = compare(workload([parent, nested], unknown));
    expect(result).toMatchObject({
      status: 'inconclusive',
      findings: [],
      diagnostics: [
        {
          code: 'projection-unavailable',
          side: 'after',
          workload: { source: newSource },
          volumeName: 'settings',
          evidenceLevel: 'static_tool',
        },
      ],
    });
    expect(compare(workload([parent, nested]), workload([parent], unknown))).toMatchObject({
      findings: [],
      diagnostics: [{ code: 'projection-unavailable', side: 'before' }],
    });
    const unlisted = compare(
      workload([parent, nested], { volumes: [settings, { volumeName: 'scratch' }] }),
    );
    expect(unlisted.findings).toHaveLength(2);
    expect(unlisted.status).toBe('inconclusive');
  });

  it('leaves dynamic subPaths uncertain without echoing or expanding them', () => {
    const dynamic = { subPathExpr: '$(FOLDER)' };
    for (const result of [
      compare(workload([parent, { ...nested, ...dynamic }])),
      compare(workload([{ ...parent, ...dynamic }, nested])),
      compare(workload([parent, nested]), workload([{ ...parent, ...dynamic }])),
      compare(workload([parent, nested]), workload([parent, { ...nested, ...dynamic }])),
    ]) {
      expect(result).toMatchObject({
        status: 'inconclusive',
        findings: [],
        diagnostics: [{ code: 'dynamic-sub-path', container: app, evidenceLevel: 'static_tool' }],
      });
      expect(JSON.stringify(result)).not.toContain('FOLDER');
    }
  });

  it('keeps the result stable when the inventory order changes', () => {
    const reversed = workload([nested, parent], {
      volumes: [scratch, { ...settings, files: [...files].reverse() }],
    });
    expect(compare(reversed)).toEqual(compareHelmContainerMountShadow(pair));
  });

  it('orders independent diagnostics and keeps unrelated findings', () => {
    const other = { ...nested, mountIndex: 2, mountPath: '/other', subPathExpr: '$(DIR)' };
    const unknown = [{ volumeName: 'one' }, { volumeName: 'two' }];
    const volumes = [settings, scratch, ...unknown];
    const a = compare(workload([parent, nested, other], { volumes }));
    const b = compare(workload([other, nested, parent], { volumes: volumes.reverse() }));
    expect(a).toEqual(b);
    expect(a.diagnostics).toHaveLength(3);
    expect(a.findings).toHaveLength(2);
  });

  it('withholds findings for unavailable or incomparable renders', () => {
    for (const input of [
      { ...pair, before: { ...before, completeness: 'incomplete' as const } },
      { ...pair, after: { ...after, completeness: 'failed' as const } },
    ]) {
      expect(compareHelmContainerMountShadow(input)).toMatchObject({
        status: 'inconclusive',
        findings: [],
        diagnostics: [{ code: 'render-unavailable', evidenceLevel: 'static_tool' }],
      });
    }
    expect(
      compareHelmContainerMountShadow({
        ...pair,
        renderContext: { before: 'staging', after: 'prod' },
      }),
    ).toMatchObject({
      status: 'inconclusive',
      findings: [],
      diagnostics: [{ code: 'incomparable-render-context', evidenceLevel: 'static_tool' }],
    });
    expect(() =>
      compareHelmContainerMountShadow({
        ...pair,
        after: { ...after, chart: { ...after.chart, name: 'other' } },
      }),
    ).toThrow('invalid normalized input');
  });

  it('rejects ambiguous identities, missing volumes and invalid coordinates', () => {
    const current = workload([parent]);
    for (const invalid of [
      [current, { ...current, source: oldSource }],
      [current, { ...current, name: 'other' }],
      [{ ...current, source: { ...newSource, templatePath: '../web.yaml' } }],
      [{ ...current, volumes: [settings, settings] }],
      [{ ...current, volumes: [] }],
      [{ ...current, containers: [...current.containers, ...current.containers] }],
      [workload([parent, { ...nested, mountIndex: 0 }])],
      [workload([parent, { ...nested, mountPath: '/config' }])],
      [workload([{ ...parent, mountIndex: -1 }])],
    ]) {
      expect(() =>
        compareHelmContainerMountShadow({ ...pair, after: render('2', invalid) }),
      ).toThrow('invalid normalized input');
    }
  });

  it('rejects payloads and unsafe or oversized metadata before comparison', () => {
    const current = workload([parent, nested]);
    const invalid = [
      { ...current, data: {} },
      { ...current, source: { ...newSource, content: 'unexpected' } },
      { ...current, volumes: [{ ...settings, secretName: 'unexpected' }, scratch] },
      workload([{ ...parent, values: {} } as HelmShadowMount]),
      workload([{ ...parent, subPathExpr: '$(NAME)', subPath: 'tls' }]),
      ...['relative', '/a/../b', '/a//b', '/a/./b', '/a\\b', '/$(NAME)', '/' + 'x'.repeat(512)].map(
        (mountPath) => workload([{ ...parent, mountPath }]),
      ),
      ...[
        { value: 'unexpected' },
        { path: '/root' },
        { path: '../x' },
        { path: 'a/./b' },
        { key: 'x'.repeat(254) },
      ].map((patch) => ({
        ...current,
        volumes: [{ ...settings, files: [{ ...files[0]!, ...patch }] }, scratch],
      })),
      { ...current, name: 'x'.repeat(257) },
    ];
    for (const input of invalid) expect(() => compare(input)).toThrow('invalid normalized input');
  });

  it('bounds mount expansion and fails rather than returning truncated findings', () => {
    const volumes = [
      {
        volumeName: 'settings',
        files: Array.from({ length: 500 }, (_, itemIndex) => ({
          path: 'tls/f' + itemIndex,
          itemIndex,
          sourceIndex: 0,
        })),
      },
      scratch,
    ];
    function scaled(count: number, cover: boolean) {
      return workload([], {
        volumes,
        containers: Array.from({ length: count }, (_, i) => ({
          ...app,
          name: 'web' + i,
          mounts: cover ? [parent, nested] : [parent],
        })),
      });
    }
    expect(() => compare(scaled(101, false), scaled(101, false))).toThrow('resource limit');
    expect(() => compare(scaled(21, true), scaled(21, false))).toThrow('resource limit');
  });

  it('bounds per-volume and total files and the number of volumes', () => {
    const manyFiles = Array.from({ length: 501 }, (_, i) => ({
      path: 'f' + i,
      itemIndex: i,
      sourceIndex: 0,
    }));
    const manyVolumes = Array.from({ length: 201 }, (_, i) => ({
      volumeName: 'v' + i,
      files: manyFiles.slice(0, 500),
    }));
    for (const volumes of [
      [{ ...settings, files: manyFiles }],
      manyVolumes.slice(0, 101),
      manyVolumes.map((v) => ({ ...v, files: [] })),
    ]) {
      expect(() => compare(workload([], { volumes }))).toThrow('invalid normalized input');
    }
  });
});
