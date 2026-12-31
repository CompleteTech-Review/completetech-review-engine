import { describe, expect, it } from 'vitest';
import { compareHelmPodDnsPolicies } from '../src/helm-pod-dns-policy-fit.js';
import type {
  HelmPodDnsPolicy,
  HelmPodDnsPolicyDocument,
  HelmPodDnsPolicyRender,
} from '../src/helm-pod-dns-policy-fit.js';

const doc = (
  options: {
    namespace?: string;
    kind?: string;
    name?: string;
    hostNetwork?: boolean;
    dnsPolicy?: HelmPodDnsPolicy;
    documentIndex?: number;
  } = {},
): HelmPodDnsPolicyDocument => ({
  documentIndex: options.documentIndex ?? 0,
  workload: {
    kind: options.kind ?? 'Deployment',
    name: options.name ?? 'api',
    ...(options.namespace === undefined ? {} : { namespace: options.namespace }),
    podTemplate: {
      ...(options.hostNetwork === undefined ? {} : { hostNetwork: options.hostNetwork }),
      ...(options.dnsPolicy === undefined ? {} : { dnsPolicy: options.dnsPolicy }),
    },
  },
});

const render = (
  documents: readonly HelmPodDnsPolicyDocument[],
  path = 'templates/workload.yaml',
): HelmPodDnsPolicyRender => ({
  completeness: 'complete',
  templates: [{ path, documents }],
});

const compare = (
  before: readonly HelmPodDnsPolicyDocument[],
  after: readonly HelmPodDnsPolicyDocument[],
) => compareHelmPodDnsPolicies({ before: render(before), after: render(after) });

describe('Helm pod DNS policy fit comparison', () => {
  it('flags a Deployment switching to hostNetwork while relying on defaulted ClusterFirst', () => {
    const result = compare(
      [doc({ namespace: 'prod', kind: 'Deployment', name: 'gateway' })],
      [doc({ namespace: 'prod', kind: 'Deployment', name: 'gateway', hostNetwork: true })],
    );
    expect(result.status).toBe('complete');
    expect(result.evidenceCeiling).toBe('static_tool');
    expect(result.diagnostics).toEqual([]);
    expect(result.findings).toEqual([
      {
        code: 'cluster-first-host-network-fallback',
        workload: { namespace: 'prod', kind: 'Deployment', name: 'gateway' },
        beforeLocation: { templatePath: 'templates/workload.yaml', documentIndex: 0 },
        afterLocation: { templatePath: 'templates/workload.yaml', documentIndex: 0 },
        from: {
          hostNetwork: false,
          dnsPolicy: 'ClusterFirst',
          hostNetworkDefaulted: true,
          dnsPolicyDefaulted: true,
        },
        to: {
          hostNetwork: true,
          dnsPolicy: 'ClusterFirst',
          hostNetworkDefaulted: false,
          dnsPolicyDefaulted: true,
        },
        message:
          'Workload pod template enables hostNetwork with effective dnsPolicy ClusterFirst, which falls back to node DNS; host configuration and runtime name resolution were not inspected.',
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('flags a StatefulSet switching from explicit hostNetwork false to true with explicit ClusterFirst', () => {
    const result = compare(
      [
        doc({
          namespace: 'data',
          kind: 'StatefulSet',
          name: 'db',
          hostNetwork: false,
          dnsPolicy: 'ClusterFirst',
        }),
      ],
      [
        doc({
          namespace: 'data',
          kind: 'StatefulSet',
          name: 'db',
          hostNetwork: true,
          dnsPolicy: 'ClusterFirst',
        }),
      ],
    );
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]).toMatchObject({
      code: 'cluster-first-host-network-fallback',
      workload: { namespace: 'data', kind: 'StatefulSet', name: 'db' },
      from: {
        hostNetwork: false,
        dnsPolicy: 'ClusterFirst',
        hostNetworkDefaulted: false,
        dnsPolicyDefaulted: false,
      },
      to: {
        hostNetwork: true,
        dnsPolicy: 'ClusterFirst',
        hostNetworkDefaulted: false,
        dnsPolicyDefaulted: false,
      },
      evidenceLevel: 'static_tool',
    });
  });

  it('does not flag a simultaneous change to ClusterFirstWithHostNet, Default, or None', () => {
    for (const dnsPolicy of ['ClusterFirstWithHostNet', 'Default', 'None'] as const) {
      const result = compare(
        [doc({ kind: 'Deployment', name: 'api', hostNetwork: false })],
        [doc({ kind: 'Deployment', name: 'api', hostNetwork: true, dnsPolicy })],
      );
      expect(result.findings).toEqual([]);
      expect(result.diagnostics).toEqual([]);
    }
  });

  it('ignores unchanged pre-existing hostNetwork with ClusterFirst combinations', () => {
    const explicit = compare(
      [doc({ hostNetwork: true, dnsPolicy: 'ClusterFirst' })],
      [doc({ hostNetwork: true, dnsPolicy: 'ClusterFirst' })],
    );
    const defaulted = compare(
      [doc({ hostNetwork: true })],
      [doc({ hostNetwork: true, dnsPolicy: 'ClusterFirst' })],
    );
    const explicitToDefaulted = compare(
      [doc({ hostNetwork: true, dnsPolicy: 'ClusterFirst' })],
      [doc({ hostNetwork: true })],
    );
    expect(explicit.findings).toEqual([]);
    expect(defaulted.findings).toEqual([]);
    expect(explicitToDefaulted.findings).toEqual([]);
  });

  it('flags a hostNetwork workload changing dnsPolicy from ClusterFirstWithHostNet, Default, or None to ClusterFirst', () => {
    for (const priorPolicy of ['ClusterFirstWithHostNet', 'Default', 'None'] as const) {
      const result = compare(
        [doc({ kind: 'StatefulSet', name: 'cache', hostNetwork: true, dnsPolicy: priorPolicy })],
        [doc({ kind: 'StatefulSet', name: 'cache', hostNetwork: true })],
      );
      expect(result.findings).toHaveLength(1);
      expect(result.findings[0]).toMatchObject({
        workload: { kind: 'StatefulSet', name: 'cache' },
        from: { hostNetwork: true, dnsPolicy: priorPolicy },
        to: { hostNetwork: true, dnsPolicy: 'ClusterFirst', dnsPolicyDefaulted: true },
      });
    }
  });

  it('pairs retained workloads across reordered templates and returns deterministic findings', () => {
    const before: HelmPodDnsPolicyRender = {
      completeness: 'complete',
      templates: [
        {
          path: 'templates/zeta.yaml',
          documents: [doc({ namespace: 'b', kind: 'StatefulSet', name: 'zeta', documentIndex: 0 })],
        },
        {
          path: 'templates/alpha.yaml',
          documents: [doc({ namespace: 'a', kind: 'Deployment', name: 'alpha', documentIndex: 0 })],
        },
      ],
    };
    const after: HelmPodDnsPolicyRender = {
      completeness: 'complete',
      templates: [
        {
          path: 'other/all.yaml',
          documents: [
            doc({
              namespace: 'a',
              kind: 'Deployment',
              name: 'alpha',
              hostNetwork: true,
              documentIndex: 1,
            }),
            doc({
              namespace: 'b',
              kind: 'StatefulSet',
              name: 'zeta',
              hostNetwork: true,
              documentIndex: 0,
            }),
          ],
        },
      ],
    };
    const result = compareHelmPodDnsPolicies({ before, after });
    expect(result.findings.map((finding) => finding.workload)).toEqual([
      { namespace: 'a', kind: 'Deployment', name: 'alpha' },
      { namespace: 'b', kind: 'StatefulSet', name: 'zeta' },
    ]);
    expect(result.findings[0]?.beforeLocation).toEqual({
      templatePath: 'templates/alpha.yaml',
      documentIndex: 0,
    });
    expect(result.findings[0]?.afterLocation).toEqual({
      templatePath: 'other/all.yaml',
      documentIndex: 1,
    });
    expect(result.findings[1]?.beforeLocation).toEqual({
      templatePath: 'templates/zeta.yaml',
      documentIndex: 0,
    });
    expect(result.findings[1]?.afterLocation).toEqual({
      templatePath: 'other/all.yaml',
      documentIndex: 0,
    });
  });

  it('ignores newly added and removed workloads', () => {
    const result = compare(
      [doc({ name: 'removed', hostNetwork: false })],
      [doc({ name: 'added', hostNetwork: true })],
    );
    expect(result.findings).toEqual([]);
    expect(result.diagnostics).toEqual([]);
  });

  it('reports duplicate workload identities as ambiguous with namespace, kind, and template coordinates', () => {
    const before = render([
      doc({ namespace: 'ops', kind: 'Deployment', name: 'agent', documentIndex: 1 }),
      doc({ namespace: 'ops', kind: 'Deployment', name: 'agent', documentIndex: 0 }),
    ]);
    const after = render([
      doc({
        namespace: 'ops',
        kind: 'Deployment',
        name: 'agent',
        hostNetwork: true,
        documentIndex: 0,
      }),
    ]);
    const result = compareHelmPodDnsPolicies({ before, after });
    expect(result.findings).toEqual([]);
    expect(result.diagnostics).toEqual([
      {
        code: 'ambiguous-workload',
        side: 'before',
        workload: { namespace: 'ops', kind: 'Deployment', name: 'agent' },
        locations: [
          { templatePath: 'templates/workload.yaml', documentIndex: 0 },
          { templatePath: 'templates/workload.yaml', documentIndex: 1 },
        ],
      },
    ]);
  });

  it('returns inconclusive with no findings for incomplete or failed renders', () => {
    for (const completeness of ['incomplete', 'failed'] as const) {
      expect(
        compareHelmPodDnsPolicies({
          before: render([doc()]),
          after: { completeness, templates: [] },
        }),
      ).toEqual({
        status: 'inconclusive',
        findings: [],
        diagnostics: [{ code: 'render-unavailable', side: 'after', completeness }],
        evidenceCeiling: 'static_tool',
      });
    }
  });

  it('rejects malformed and out-of-bounds normalized inputs', () => {
    const invalid: HelmPodDnsPolicyRender[] = [
      { ...render([doc()]), templates: [{ path: '../unsafe.yaml', documents: [doc()] }] },
      render([doc({ hostNetwork: 'true' as unknown as boolean })]),
      render([doc({ dnsPolicy: 'InvalidPolicy' as HelmPodDnsPolicy })]),
      render([doc({ documentIndex: -1 })]),
      render([doc({ documentIndex: 0 }), doc({ documentIndex: 0 })]),
      render([
        {
          documentIndex: 0,
          workload: {
            kind: 'Deployment',
            name: 'api',
            podTemplate: null as unknown as HelmPodDnsPolicyDocument['workload']['podTemplate'],
          },
        },
      ]),
    ];
    for (const before of invalid) {
      expect(() => compareHelmPodDnsPolicies({ before, after: render([doc()]) })).toThrow(
        'invalid normalized input',
      );
    }
  });
});
