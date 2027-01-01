import { describe, expect, it } from 'vitest';
import {
  compareHelmIngressHostTlsFit,
  type HelmIngressHostTlsIngress,
  type HelmIngressHostTlsRenderIdentity,
  type HelmIngressHostTlsRule,
  type HelmIngressHostTlsSnapshot,
  type HelmIngressHostTlsTlsEntry,
} from '../src/helm-ingress-host-tls-fit.js';

const beforeRender: HelmIngressHostTlsRenderIdentity = {
  chart: { name: 'edge-chart', version: '1.2.3' },
  renderRevision: 'rev-1',
};

const afterRender: HelmIngressHostTlsRenderIdentity = {
  chart: { name: 'edge-chart', version: '1.2.4' },
  renderRevision: 'rev-2',
};

const ingress = (
  render: HelmIngressHostTlsRenderIdentity,
  name: string,
  namespace: string | undefined,
  spec: {
    readonly rules?: readonly HelmIngressHostTlsRule[];
    readonly tls?: readonly HelmIngressHostTlsTlsEntry[];
  },
  options: {
    readonly path?: string;
    readonly documentIndex?: number;
  } = {},
): HelmIngressHostTlsIngress => ({
  render,
  path: options.path ?? 'templates/ingress.yaml',
  resource: {
    documentIndex: options.documentIndex ?? 0,
    apiVersion: 'networking.k8s.io/v1',
    kind: 'Ingress',
    name,
    ...(namespace === undefined ? {} : { namespace }),
  },
  spec,
});

const snapshot = (
  render: HelmIngressHostTlsRenderIdentity,
  ingresses: readonly HelmIngressHostTlsIngress[],
): HelmIngressHostTlsSnapshot => ({
  render,
  ingresses,
});

describe('Helm Ingress host TLS fit comparison', () => {
  it('flags a retained literal rule host omitted from TLS entries in the same Ingress', () => {
    const result = compareHelmIngressHostTlsFit({
      before: snapshot(beforeRender, [
        ingress(beforeRender, 'edge', 'blue', {
          rules: [{ host: 'app.example.com' }, { host: 'api.example.com' }],
          tls: [
            {
              hosts: ['app.example.com', 'api.example.com'],
              secretName: 'edge-tls',
            },
          ],
        }),
      ]),
      after: snapshot(afterRender, [
        ingress(
          afterRender,
          'edge',
          'blue',
          {
            rules: [{ host: 'app.example.com' }, { host: 'api.example.com' }],
            tls: [
              {
                hosts: ['app.example.com'],
                secretName: 'edge-tls',
              },
            ],
          },
          { path: 'templates/edge-ingress.yaml', documentIndex: 2 },
        ),
      ]),
    });

    expect(result.evidenceCeiling).toBe('static_tool');
    expect(result.beforeRender).toEqual(beforeRender);
    expect(result.afterRender).toEqual(afterRender);
    expect(result.findings).toEqual([
      {
        code: 'ingress-host-tls-omitted',
        host: 'api.example.com',
        namespace: 'blue',
        resourceName: 'edge',
        beforeSource: {
          path: 'templates/ingress.yaml',
          resource: {
            documentIndex: 0,
            apiVersion: 'networking.k8s.io/v1',
            kind: 'Ingress',
            name: 'edge',
            namespace: 'blue',
          },
        },
        afterSource: {
          path: 'templates/edge-ingress.yaml',
          resource: {
            documentIndex: 2,
            apiVersion: 'networking.k8s.io/v1',
            kind: 'Ingress',
            name: 'edge',
            namespace: 'blue',
          },
        },
        beforeRuleIndices: [1],
        afterRuleIndices: [1],
        beforeTlsIndices: [0],
        beforeSecretNames: ['edge-tls'],
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('defaults omitted namespaces to default when matching Ingresses across renders', () => {
    const result = compareHelmIngressHostTlsFit({
      before: snapshot(beforeRender, [
        ingress(beforeRender, 'root-edge', undefined, {
          rules: [{ host: 'root.example' }],
          tls: [{ hosts: ['root.example'], secretName: 'root-tls' }],
        }),
      ]),
      after: snapshot(afterRender, [
        ingress(afterRender, 'root-edge', 'default', {
          rules: [{ host: 'root.example' }],
          tls: [],
        }),
      ]),
    });

    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]?.namespace).toBe('default');
    expect(result.findings[0]?.resourceName).toBe('root-edge');
  });

  it('handles multiple TLS entries and reports only hosts omitted from all of them', () => {
    const result = compareHelmIngressHostTlsFit({
      before: snapshot(beforeRender, [
        ingress(beforeRender, 'multi', 'blue', {
          rules: [{ host: 'one.example' }, { host: 'two.example' }, { host: 'three.example' }],
          tls: [
            { hosts: ['one.example'], secretName: 'tls-one' },
            { hosts: ['two.example', 'three.example'], secretName: 'tls-two' },
          ],
        }),
      ]),
      after: snapshot(afterRender, [
        ingress(afterRender, 'multi', 'blue', {
          rules: [{ host: 'one.example' }, { host: 'two.example' }, { host: 'three.example' }],
          tls: [
            { hosts: ['two.example'], secretName: 'tls-a' },
            { hosts: ['one.example'], secretName: 'tls-b' },
          ],
        }),
      ]),
    });

    expect(result.findings.map((item) => item.host)).toEqual(['three.example']);
    expect(result.findings[0]?.beforeTlsIndices).toEqual([1]);
    expect(result.findings[0]?.beforeSecretNames).toEqual(['tls-two']);
  });

  it('deduplicates repeated rule and TLS hosts while preserving all locations', () => {
    const result = compareHelmIngressHostTlsFit({
      before: snapshot(beforeRender, [
        ingress(beforeRender, 'dup', 'blue', {
          rules: [{ host: 'App.Example.' }, { host: 'app.example' }],
          tls: [
            { hosts: ['app.example', 'APP.EXAMPLE.'], secretName: 'tls-a' },
            { hosts: ['app.example'], secretName: 'tls-b' },
          ],
        }),
      ]),
      after: snapshot(afterRender, [
        ingress(afterRender, 'dup', 'blue', {
          rules: [{ host: 'app.example' }, { host: 'app.example.' }],
        }),
      ]),
    });

    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]?.host).toBe('app.example');
    expect(result.findings[0]?.beforeRuleIndices).toEqual([0, 1]);
    expect(result.findings[0]?.afterRuleIndices).toEqual([0, 1]);
    expect(result.findings[0]?.beforeTlsIndices).toEqual([0, 1]);
    expect(result.findings[0]?.beforeSecretNames).toEqual(['tls-a', 'tls-b']);
  });

  it('does not report a host when a renamed Secret retains TLS coverage', () => {
    const result = compareHelmIngressHostTlsFit({
      before: snapshot(beforeRender, [
        ingress(beforeRender, 'edge', 'blue', {
          rules: [{ host: 'app.example' }],
          tls: [{ hosts: ['app.example'], secretName: 'edge-tls-v1' }],
        }),
      ]),
      after: snapshot(afterRender, [
        ingress(afterRender, 'edge', 'blue', {
          rules: [{ host: 'app.example' }],
          tls: [{ hosts: ['app.example'], secretName: 'edge-tls-v2' }],
        }),
      ]),
    });

    expect(result.findings).toEqual([]);
  });

  it('does not report a removed route or a removed Ingress', () => {
    const result = compareHelmIngressHostTlsFit({
      before: snapshot(beforeRender, [
        ingress(
          beforeRender,
          'edge',
          'blue',
          {
            rules: [{ host: 'kept.example' }, { host: 'removed.example' }],
            tls: [{ hosts: ['kept.example', 'removed.example'], secretName: 'edge-tls' }],
          },
          { documentIndex: 0 },
        ),
        ingress(
          beforeRender,
          'retired',
          'blue',
          {
            rules: [{ host: 'retired.example' }],
            tls: [{ hosts: ['retired.example'], secretName: 'retired-tls' }],
          },
          { documentIndex: 1 },
        ),
      ]),
      after: snapshot(afterRender, [
        ingress(
          afterRender,
          'edge',
          'blue',
          {
            rules: [{ host: 'kept.example' }],
            tls: [{ hosts: ['kept.example'], secretName: 'edge-tls' }],
          },
          { documentIndex: 0 },
        ),
      ]),
    });

    expect(result.findings).toEqual([]);
  });

  it('still reports an omitted host even if another Ingress lists the same host in TLS', () => {
    const result = compareHelmIngressHostTlsFit({
      before: snapshot(beforeRender, [
        ingress(
          beforeRender,
          'edge-a',
          'blue',
          {
            rules: [{ host: 'shared.example' }],
            tls: [{ hosts: ['shared.example'], secretName: 'tls-a' }],
          },
          { documentIndex: 0 },
        ),
        ingress(
          beforeRender,
          'edge-b',
          'blue',
          {
            rules: [{ host: 'shared.example' }],
            tls: [{ hosts: ['shared.example'], secretName: 'tls-b' }],
          },
          { documentIndex: 1 },
        ),
      ]),
      after: snapshot(afterRender, [
        ingress(
          afterRender,
          'edge-a',
          'blue',
          {
            rules: [{ host: 'shared.example' }],
            tls: [],
          },
          { documentIndex: 0 },
        ),
        ingress(
          afterRender,
          'edge-b',
          'blue',
          {
            rules: [{ host: 'shared.example' }],
            tls: [{ hosts: ['shared.example'], secretName: 'tls-b' }],
          },
          { documentIndex: 1 },
        ),
      ]),
    });

    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]?.resourceName).toBe('edge-a');
    expect(result.findings[0]?.host).toBe('shared.example');
  });

  it('does not flag wildcard rule hosts, default empty hosts, or hosts covered by wildcard or default TLS entries', () => {
    const result = compareHelmIngressHostTlsFit({
      before: snapshot(beforeRender, [
        ingress(
          beforeRender,
          'wildcard-and-default',
          'blue',
          {
            rules: [
              { host: '*.wildcard.example' },
              {},
              { host: 'app.wild.example' },
              { host: 'literal.example' },
            ],
            tls: [
              {
                hosts: ['*.wildcard.example', 'app.wild.example', 'literal.example'],
                secretName: 'tls-a',
              },
            ],
          },
          { documentIndex: 0 },
        ),
        ingress(
          beforeRender,
          'default-tls',
          'blue',
          {
            rules: [{ host: 'covered-by-default.example' }],
            tls: [{ hosts: ['covered-by-default.example'], secretName: 'tls-b' }],
          },
          { documentIndex: 1 },
        ),
      ]),
      after: snapshot(afterRender, [
        ingress(
          afterRender,
          'wildcard-and-default',
          'blue',
          {
            rules: [
              { host: '*.wildcard.example' },
              {},
              { host: 'app.wild.example' },
              { host: 'literal.example' },
            ],
            tls: [{ hosts: ['*.wild.example'], secretName: 'tls-a' }],
          },
          { documentIndex: 0 },
        ),
        ingress(
          afterRender,
          'default-tls',
          'blue',
          {
            rules: [{ host: 'covered-by-default.example' }],
            tls: [{ secretName: 'default-cert' }],
          },
          { documentIndex: 1 },
        ),
      ]),
    });

    expect(result.findings.map((item) => item.host)).toEqual(['literal.example']);
    expect(result.skipped).toEqual({
      wildcardRuleHosts: 2,
      defaultRuleHosts: 2,
      wildcardTlsHosts: 2,
      defaultTlsEntries: 1,
      ambiguousCoverageHosts: 2,
    });
  });

  it('produces deterministic output independent of input ordering', () => {
    const first = compareHelmIngressHostTlsFit({
      before: snapshot(beforeRender, [
        ingress(
          beforeRender,
          'z-edge',
          'green',
          {
            rules: [{ host: 'z.example' }, { host: 'a.example' }],
            tls: [{ hosts: ['z.example', 'a.example'], secretName: 'z-tls' }],
          },
          { path: 'templates/z.yaml', documentIndex: 1 },
        ),
        ingress(
          beforeRender,
          'a-edge',
          'blue',
          {
            rules: [{ host: 'b.example' }],
            tls: [{ hosts: ['b.example'], secretName: 'a-tls' }],
          },
          { path: 'templates/a.yaml', documentIndex: 0 },
        ),
      ]),
      after: snapshot(afterRender, [
        ingress(
          afterRender,
          'z-edge',
          'green',
          { rules: [{ host: 'z.example' }, { host: 'a.example' }] },
          { path: 'templates/z.yaml', documentIndex: 1 },
        ),
        ingress(
          afterRender,
          'a-edge',
          'blue',
          { rules: [{ host: 'b.example' }] },
          { path: 'templates/a.yaml', documentIndex: 0 },
        ),
      ]),
    });

    const second = compareHelmIngressHostTlsFit({
      before: snapshot(beforeRender, [
        ingress(
          beforeRender,
          'a-edge',
          'blue',
          {
            rules: [{ host: 'b.example' }],
            tls: [{ hosts: ['b.example'], secretName: 'a-tls' }],
          },
          { path: 'templates/a.yaml', documentIndex: 0 },
        ),
        ingress(
          beforeRender,
          'z-edge',
          'green',
          {
            rules: [{ host: 'z.example' }, { host: 'a.example' }],
            tls: [{ hosts: ['a.example', 'z.example'], secretName: 'z-tls' }],
          },
          { path: 'templates/z.yaml', documentIndex: 1 },
        ),
      ]),
      after: snapshot(afterRender, [
        ingress(
          afterRender,
          'a-edge',
          'blue',
          { rules: [{ host: 'b.example' }] },
          { path: 'templates/a.yaml', documentIndex: 0 },
        ),
        ingress(
          afterRender,
          'z-edge',
          'green',
          { rules: [{ host: 'z.example' }, { host: 'a.example' }] },
          { path: 'templates/z.yaml', documentIndex: 1 },
        ),
      ]),
    });

    expect(first).toEqual(second);
    expect(first.findings.map((item) => [item.namespace, item.resourceName, item.host])).toEqual([
      ['blue', 'a-edge', 'b.example'],
      ['green', 'z-edge', 'a.example'],
      ['green', 'z-edge', 'z.example'],
    ]);
  });

  it('rejects cross-chart comparisons and render identity mismatches within a snapshot', () => {
    const otherChart: HelmIngressHostTlsRenderIdentity = {
      chart: { name: 'other-chart', version: '1.2.4' },
      renderRevision: 'rev-2',
    };

    expect(() =>
      compareHelmIngressHostTlsFit({
        before: snapshot(beforeRender, []),
        after: snapshot(otherChart, []),
      }),
    ).toThrow('chart identity mismatch');

    expect(() =>
      compareHelmIngressHostTlsFit({
        before: snapshot(beforeRender, [ingress(afterRender, 'edge', 'blue', {})]),
        after: snapshot(afterRender, []),
      }),
    ).toThrow('render identity mismatch');
  });

  it('rejects invalid inputs, unexpected Secret fields, duplicate Ingress identities and oversized lists', () => {
    expect(() =>
      compareHelmIngressHostTlsFit({
        before: snapshot(beforeRender, [
          {
            ...ingress(beforeRender, 'edge', 'blue', {}),
            secrets: [{ data: { 'tls.key': 'redacted' } }],
          } as unknown as HelmIngressHostTlsIngress,
        ]),
        after: snapshot(afterRender, []),
      }),
    ).toThrow('invalid normalized input');

    expect(() =>
      compareHelmIngressHostTlsFit({
        before: snapshot(beforeRender, [
          ingress(beforeRender, 'edge', 'blue', {}, { path: 'templates/a.yaml', documentIndex: 0 }),
          ingress(beforeRender, 'edge', 'blue', {}, { path: 'templates/b.yaml', documentIndex: 1 }),
        ]),
        after: snapshot(afterRender, []),
      }),
    ).toThrow('invalid normalized input');

    expect(() =>
      compareHelmIngressHostTlsFit({
        before: snapshot(beforeRender, [
          ingress(beforeRender, 'a', 'blue', {}, { path: 'templates/a.yaml', documentIndex: 0 }),
          ingress(beforeRender, 'b', 'blue', {}, { path: 'templates/a.yaml', documentIndex: 0 }),
        ]),
        after: snapshot(afterRender, []),
      }),
    ).toThrow('invalid normalized input');

    expect(() =>
      compareHelmIngressHostTlsFit({
        before: snapshot(beforeRender, [
          ingress(beforeRender, 'edge', 'blue', {
            rules: Array.from({ length: 10001 }, () => ({ host: 'a.example' })),
          }),
        ]),
        after: snapshot(afterRender, []),
      }),
    ).toThrow('invalid normalized input');

    expect(() =>
      compareHelmIngressHostTlsFit({
        before: snapshot(beforeRender, [
          ingress(beforeRender, 'edge', 'blue', {
            tls: [{ hosts: ['app.example'], secretName: 'bad name' }],
          }),
        ]),
        after: snapshot(afterRender, []),
      }),
    ).toThrow('invalid normalized input');
  });
});
