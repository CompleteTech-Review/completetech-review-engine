import { describe, expect, it } from 'vitest';
import { projectHelmNamedProbePorts } from '../src/helm-named-probe-ports.js';
import {
  compareHelmPodNamedPortAmbiguity,
  type HelmPodNamedPortDocument,
  type HelmPodNamedPortRender,
} from '../src/helm-pod-named-port-ambiguity.js';

const identity = { apiVersion: 'apps/v1', kind: 'Deployment', name: 'api', namespace: 'blue' };
const web = { name: 'web', containerPort: 8080 };
const server = { name: 'server', ports: [web], readinessProbe: { httpGet: { port: 'web' } } };
const proxy = { name: 'proxy', ports: [{ ...web, containerPort: 9090, protocol: 'UDP' as const }] };
const unique = { ...identity, documentIndex: 0, containers: [server] };
const ambiguous = { ...unique, containers: [server, proxy] };
const path = 'templates/api.yaml';
const render = (...documents: HelmPodNamedPortDocument[]) => ({
  completeness: 'complete' as const,
  templates: [{ path, documents }],
});
const compare = (base: HelmPodNamedPortDocument, head: HelmPodNamedPortDocument) =>
  compareHelmPodNamedPortAmbiguity({ base: render(base), head: render(head) });

describe('Helm Pod named port ambiguity', () => {
  it('reports the new cross-container name even though the same named probe still resolves locally', () => {
    for (const workload of [unique, ambiguous]) {
      const probes = projectHelmNamedProbePorts({
        completeness: 'complete',
        templates: [{ path, documents: [{ documentIndex: 0, workload }] }],
      });
      expect(probes.observations).toMatchObject([{ target: 'web', status: 'resolved' }]);
    }

    const moved = { templatePath: 'templates/renamed.yaml', documentIndex: 3 };
    const original = { container: 'server', containerPort: 8080, protocol: 'TCP' };
    const result = compareHelmPodNamedPortAmbiguity({
      base: render(unique),
      head: {
        completeness: 'complete',
        templates: [{ path: moved.templatePath, documents: [{ ...ambiguous, documentIndex: 3 }] }],
      },
    });
    expect(result).toEqual({
      status: 'complete',
      diagnostics: [],
      evidenceCeiling: 'static_tool',
      findings: [
        {
          code: 'pod-named-port-ambiguity',
          workload: identity,
          portName: 'web',
          base: { ...original, templatePath: path, documentIndex: 0 },
          head: [
            { container: 'proxy', containerPort: 9090, protocol: 'UDP', ...moved },
            { ...original, ...moved },
          ],
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('collapses repeated observations but keeps identical numbers in different containers', () => {
    const repeated = { ...server, ports: [web, web, { ...web, protocol: 'TCP' as const }] };
    const base = { ...unique, containers: [repeated] };
    expect(compare(unique, base).findings).toEqual([]);
    const head = { ...unique, containers: [repeated, { ...repeated, name: 'other' }] };
    expect(compare(base, head).findings).toMatchObject([
      {
        head: [{ container: 'other' }, { container: 'server' }],
      },
    ]);
  });

  it('ignores host port overlap, unnamed ports, other names, init and ephemeral containers and Services', () => {
    const port = { ...web, hostPort: 8000 };
    const head = {
      ...unique,
      containers: [
        { ...server, ports: [port] },
        { name: 'sidecar', ports: [{ ...port, name: 'metrics' }, { containerPort: 8080 }] },
      ],
      initContainers: [proxy],
      ephemeralContainers: [proxy],
    };
    const service = {
      ...identity,
      apiVersion: 'v1',
      kind: 'Service',
      documentIndex: 1,
      ports: [{ name: 'web', port: 80, targetPort: 'web' }],
    };
    expect(
      compareHelmPodNamedPortAmbiguity({
        base: render(unique, service),
        head: render(head, service),
      }),
    ).toMatchObject({ status: 'complete', findings: [], diagnostics: [] });
  });

  it('requires a unique base declaration and at least two distinct head containers', () => {
    const absent = { ...unique, containers: [{ name: 'server', ports: [] }] };
    const withinOne = {
      ...unique,
      containers: [{ ...server, ports: [...server.ports, ...proxy.ports] }],
    };
    for (const [base, head] of [
      [absent, ambiguous],
      [ambiguous, ambiguous],
      [ambiguous, unique],
      [unique, absent],
      [unique, withinOne],
      [withinOne, ambiguous],
      [unique, { ...unique, containers: [proxy] }],
    ] as const) {
      expect(compare(base, head)).toMatchObject({ status: 'complete', findings: [] });
    }
  });

  it('isolates namespaces including omitted namespace, workload names, kinds and API versions', () => {
    const { namespace: _namespace, ...unnamespaced } = ambiguous;
    for (const other of [
      { ...ambiguous, namespace: 'green' },
      unnamespaced,
      { ...ambiguous, name: 'queue' },
      { ...ambiguous, kind: 'StatefulSet' },
      { ...ambiguous, apiVersion: 'custom/v1' },
    ]) {
      expect(compare(unique, other).findings).toEqual([]);
    }
    expect(compare({ ...unique, namespace: 'default' }, unnamespaced).findings).toEqual([]);
    expect(
      compareHelmPodNamedPortAmbiguity({
        base: render(unique),
        head: render(unique, {
          ...unique,
          namespace: 'green',
          documentIndex: 1,
          containers: [proxy],
        }),
      }).findings,
    ).toEqual([]);
  });

  it.each([
    ['v1', 'Pod'],
    ['apps/v1', 'Deployment'],
    ['apps/v1', 'DaemonSet'],
    ['apps/v1', 'ReplicaSet'],
    ['apps/v1', 'StatefulSet'],
    ['batch/v1', 'Job'],
    ['batch/v1', 'CronJob'],
  ])('checks normalized ordinary containers of %s %s', (apiVersion, kind) => {
    expect(
      compare({ ...unique, apiVersion, kind }, { ...ambiguous, apiVersion, kind }).findings,
    ).toHaveLength(1);
  });

  it('orders workloads, names and declarations independently of traversal order', () => {
    const ports = [web, { name: 'admin', containerPort: 65535, protocol: 'SCTP' as const }];
    const base = { ...unique, containers: [{ ...server, ports }] };
    const head = {
      ...unique,
      containers: [
        { ...server, ports },
        { ...proxy, ports },
        { name: 'agent', ports: [web, { ...web, containerPort: 1 }] },
      ],
    };
    const inventory = (doc: typeof base | typeof head, reverse: boolean) => {
      const ordered = <T>(items: T[]) => (reverse ? [...items].reverse() : items);
      const containers = ordered(doc.containers.map((c) => ({ ...c, ports: ordered(c.ports) })));
      return {
        completeness: 'complete' as const,
        templates: ordered(
          ['z', 'a'].map((prefix) => ({
            path: prefix + '.yaml',
            documents: ordered(
              [1, 0].map((documentIndex) => ({
                ...identity,
                name: prefix + documentIndex,
                documentIndex,
                containers,
              })),
            ),
          })),
        ),
      };
    };
    const run = (reverse: boolean) =>
      compareHelmPodNamedPortAmbiguity({
        base: inventory(base, reverse),
        head: inventory(head, reverse),
      });
    const result = run(false);
    expect(run(true)).toEqual(result);
    expect(result.findings.map((f) => [f.workload.name, f.portName])).toEqual(
      ['a0', 'a1', 'z0', 'z1'].flatMap((name) => [
        [name, 'admin'],
        [name, 'web'],
      ]),
    );
    expect(result.findings[0]?.base.protocol).toBe('SCTP');
    expect(result.findings[1]?.head.map((p) => p.containerPort)).toEqual([1, 8080, 8080, 8080]);
  });

  it.each(['base', 'head'] as const)(
    'marks conflicting %s identities inconclusive without merging documents',
    (side) => {
      const documents = [
        ambiguous,
        { ...unique, documentIndex: 12 },
        { ...unique, documentIndex: 2 },
      ];
      const run = (docs: HelmPodNamedPortDocument[]) =>
        compareHelmPodNamedPortAmbiguity({
          base: render(...(side === 'base' ? docs : [unique])),
          head: render(...(side === 'head' ? docs : [ambiguous])),
        });
      const result = run(documents);
      expect(run([...documents].reverse())).toEqual(result);
      expect(result).toMatchObject({
        status: 'inconclusive',
        findings: [],
        diagnostics: [
          {
            code: 'ambiguous-workload',
            side,
            workload: identity,
            locations: [0, 2, 12].map((documentIndex) => ({ templatePath: path, documentIndex })),
          },
        ],
      });
    },
  );

  it('keeps confirmed findings for independent workloads when another identity conflicts', () => {
    const other = { ...unique, name: 'other', documentIndex: 1 };
    const result = compareHelmPodNamedPortAmbiguity({
      base: render(unique, other),
      head: render(ambiguous, other, { ...other, documentIndex: 2 }),
    });
    expect(result).toMatchObject({
      status: 'inconclusive',
      findings: [{ workload: identity, evidenceLevel: 'static_tool' }],
      diagnostics: [{ code: 'ambiguous-workload', workload: { name: 'other' } }],
    });
  });

  it.each(['incomplete', 'failed'] as const)(
    'suppresses findings for either %s render',
    (completeness) => {
      for (const side of ['base', 'head'] as const) {
        const input: { base: HelmPodNamedPortRender; head: HelmPodNamedPortRender } = {
          base: render(unique),
          head: render(ambiguous),
        };
        input[side] = { ...input[side], completeness };
        expect(compareHelmPodNamedPortAmbiguity(input)).toEqual({
          status: 'inconclusive',
          findings: [],
          evidenceCeiling: 'static_tool',
          diagnostics: [{ code: 'render-unavailable', side, completeness }],
        });
      }
    },
  );

  it('rejects malformed normalized input without exposing arbitrary fields', () => {
    const withPorts = (ports: unknown) => ({ ...unique, containers: [{ ...server, ports }] });
    const invalidDocuments = [
      null,
      { ...unique, documentIndex: -1 },
      { ...unique, documentIndex: 1.5 },
      { ...unique, name: '' },
      { ...unique, namespace: null },
      { ...unique, kind: 'a b' },
      { ...unique, apiVersion: 'x'.repeat(257) },
      { ...unique, containers: null },
      { ...unique, containers: [server, server] },
      { ...unique, containers: [{ name: '', ports: [] }] },
      withPorts('bad'),
      withPorts([null]),
      withPorts([{ ...web, name: '' }]),
      withPorts([{ ...web, protocol: 'tcp' }]),
      withPorts([{ ...web, protocol: null }]),
      ...[0, 65536, 0.1, '80', NaN, undefined].map((containerPort) =>
        withPorts([{ ...web, containerPort }]),
      ),
    ];
    for (const base of [
      null,
      { completeness: 'unknown', templates: [] },
      { completeness: 'complete', templates: {} },
      render(unique, unique),
      ...['../bad', '/absolute', 'a/./b', 'a'.repeat(513)].map((path) => ({
        completeness: 'complete',
        templates: [{ path, documents: [unique] }],
      })),
      ...invalidDocuments.map((doc) => render(doc as HelmPodNamedPortDocument)),
    ]) {
      expect(() =>
        compareHelmPodNamedPortAmbiguity({
          base: base as HelmPodNamedPortRender,
          head: render(ambiguous),
        }),
      ).toThrow(/^invalid normalized input$/);
    }
  });

  it('bounds raw inventories across templates and containers before deduplication', () => {
    const many = Array.from({ length: 10000 }, () => web);
    const full = { ...unique, containers: [{ ...server, ports: many }] };
    expect(compare(full, ambiguous).findings).toHaveLength(1);
    const containers = Array.from({ length: 10000 }, (_, i) => ({ name: 'c' + i, ports: [] }));
    const documents = Array.from({ length: 10000 }, (_, documentIndex) => ({
      ...identity,
      documentIndex,
      name: 'app' + documentIndex,
      containers: [],
    }));
    const empty = { path: 'empty.yaml', documents: [] };
    for (const templates of [
      Array.from({ length: 10001 }, () => empty),
      [
        { path, documents },
        { path: 'other.yaml', documents: [unique] },
      ],
      [
        {
          path,
          documents: [
            { ...unique, containers },
            { ...unique, documentIndex: 1, name: 'other' },
          ],
        },
      ],
      [{ path, documents: [{ ...full, containers: [...full.containers, proxy] }] }],
    ]) {
      expect(() =>
        compareHelmPodNamedPortAmbiguity({
          base: render(unique),
          head: { completeness: 'complete', templates },
        }),
      ).toThrow('invalid normalized input');
    }
  });
});
