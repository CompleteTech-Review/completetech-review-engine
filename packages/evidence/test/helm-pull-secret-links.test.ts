import { describe, expect, it } from 'vitest';
import {
  checkHelmPullSecretLinks,
  type HelmPullSecretInventory,
  type HelmPullSecretTemplate,
} from '../src/helm-pull-secret-links.js';

const chart = { name: 'shop', version: '1.0.0' };
const templates: readonly HelmPullSecretTemplate[] = [
  {
    path: 'templates/workloads.yaml',
    documents: [
      {
        apiVersion: 'apps/v1',
        kind: 'Deployment',
        metadata: { name: 'api', namespace: 'blue' },
        spec: {
          template: { spec: { imagePullSecrets: [{ name: 'registry' }, { name: 'absent' }] } },
        },
      },
    ],
  },
];
const inventory = (overrides: Partial<HelmPullSecretInventory> = {}): HelmPullSecretInventory => ({
  namespaces: [{ namespace: 'blue', status: 'authoritative' }],
  secrets: [{ namespace: 'blue', name: 'registry' }],
  ...overrides,
});
const input = (overrides: Record<string, unknown> = {}) => ({
  chart,
  renderRevision: 'render-1',
  completeness: 'complete' as const,
  templates,
  inventory: inventory(),
  ...overrides,
});

describe('Helm image pull Secret links', () => {
  it('reports absent Secrets only in a complete authoritative namespace with source evidence', () => {
    const result = checkHelmPullSecretLinks(input());
    expect(result.findings).toEqual([
      {
        code: 'missing-secret',
        evidenceLevel: 'static_tool',
        chart,
        renderRevision: 'render-1',
        templatePath: 'templates/workloads.yaml',
        documentIndex: 0,
        workload: { apiVersion: 'apps/v1', kind: 'Deployment', name: 'api', namespace: 'blue' },
        target: { namespace: 'blue', name: 'absent' },
      },
    ]);
  });

  it('resolves multiple names by namespace and ignores same-named ConfigMaps', () => {
    const twoNamespaces: HelmPullSecretTemplate[] = [
      {
        path: 'templates/pods.yaml',
        documents: [
          {
            apiVersion: 'v1',
            kind: 'Pod',
            metadata: { name: 'a', namespace: 'blue' },
            spec: { imagePullSecrets: [{ name: 'shared' }] },
          },
          {
            apiVersion: 'v1',
            kind: 'Pod',
            metadata: { name: 'b', namespace: 'green' },
            spec: { imagePullSecrets: [{ name: 'shared' }, { name: 'nope' }] },
          },
        ],
      },
    ];
    const result = checkHelmPullSecretLinks(
      input({
        templates: twoNamespaces,
        inventory: inventory({
          namespaces: [
            { namespace: 'blue', status: 'authoritative' },
            { namespace: 'green', status: 'authoritative' },
          ],
          secrets: [{ namespace: 'blue', name: 'shared' }],
        }),
      }),
    );
    expect(
      result.findings.map((finding) => [finding.target.namespace, finding.target.name]),
    ).toEqual([
      ['green', 'nope'],
      ['green', 'shared'],
    ]);
  });

  it('does not let a ConfigMap with the target name satisfy an image pull Secret link', () => {
    const result = checkHelmPullSecretLinks(
      input({
        templates: [
          {
            path: 'templates/configmap.yaml',
            documents: [
              {
                apiVersion: 'v1',
                kind: 'ConfigMap',
                metadata: { name: 'registry', namespace: 'blue' },
              },
            ],
          },
          {
            path: 'templates/pod.yaml',
            documents: [
              {
                apiVersion: 'v1',
                kind: 'Pod',
                metadata: { name: 'api', namespace: 'blue' },
                spec: { imagePullSecrets: [{ name: 'registry' }] },
              },
            ],
          },
        ],
        inventory: inventory({ secrets: [] }),
      }),
    );
    expect(result.findings.map((finding) => finding.target.name)).toEqual(['registry']);
  });

  it('separates external and uncertain references from confirmed omissions', () => {
    const result = checkHelmPullSecretLinks(
      input({
        templates: [
          {
            path: 'templates/pods.yaml',
            documents: [
              {
                apiVersion: 'v1',
                kind: 'Pod',
                metadata: { name: 'external', namespace: 'outside' },
                spec: { imagePullSecrets: [{ name: 'remote' }] },
              },
              {
                apiVersion: 'v1',
                kind: 'Pod',
                metadata: { name: 'unknown', namespace: 'blue' },
                spec: { imagePullSecrets: [{ name: 'not-listed' }] },
              },
            ],
          },
        ],
        inventory: inventory({
          namespaces: [
            { namespace: 'outside', status: 'external' },
            { namespace: 'blue', status: 'uncertain' },
          ],
          secrets: [],
        }),
      }),
    );
    expect(result.findings).toEqual([]);
    expect(result.externalReferences.map((item) => item.target.name)).toEqual(['remote']);
    expect(result.uncertainReferences.map((item) => item.target.name)).toEqual(['not-listed']);
  });

  it('returns no conclusions for incomplete renders', () => {
    const result = checkHelmPullSecretLinks(input({ completeness: 'incomplete' }));
    expect(result.findings).toEqual([]);
    expect(result.diagnostics).toEqual([
      { code: 'render-incomplete', evidenceLevel: 'static_tool' },
    ]);
  });

  it('is stable under reordered templates, documents, inventory entries and references', () => {
    const reversed = checkHelmPullSecretLinks(
      input({
        templates: [
          {
            ...templates[0]!,
            documents: [
              {
                apiVersion: 'apps/v1',
                kind: 'Deployment',
                metadata: { name: 'api', namespace: 'blue' },
                spec: {
                  template: {
                    spec: { imagePullSecrets: [{ name: 'absent' }, { name: 'registry' }] },
                  },
                },
              },
            ],
          },
        ],
        inventory: inventory({ secrets: [{ namespace: 'blue', name: 'registry' }] }),
      }),
    );
    expect(reversed.findings).toEqual(checkHelmPullSecretLinks(input()).findings);
  });

  it('rejects duplicate identities and bounds inputs', () => {
    expect(() =>
      checkHelmPullSecretLinks(
        input({
          inventory: inventory({
            secrets: [
              { namespace: 'blue', name: 'registry' },
              { namespace: 'blue', name: 'registry' },
            ],
          }),
        }),
      ),
    ).toThrow('invalid normalized input');
    expect(() =>
      checkHelmPullSecretLinks(
        input({
          inventory: inventory({
            namespaces: [
              { namespace: 'blue', status: 'authoritative' },
              { namespace: 'blue', status: 'uncertain' },
            ],
          }),
        }),
      ),
    ).toThrow('invalid normalized input');
    expect(() =>
      checkHelmPullSecretLinks(input({ templates: Array(10001).fill(templates[0]) })),
    ).toThrow('invalid normalized input');
  });

  it('reports a corrected chart without the resolved reference', () => {
    const corrected = checkHelmPullSecretLinks(
      input({
        templates: [
          {
            ...templates[0]!,
            documents: [
              {
                apiVersion: 'apps/v1',
                kind: 'Deployment',
                metadata: { name: 'api', namespace: 'blue' },
                spec: { template: { spec: { imagePullSecrets: [{ name: 'registry' }] } } },
              },
            ],
          },
        ],
      }),
    );
    expect(corrected.findings).toEqual([]);
  });
});
