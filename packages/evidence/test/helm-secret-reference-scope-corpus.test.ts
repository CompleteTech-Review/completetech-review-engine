import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { describe, expect, it } from 'vitest';
import {
  inspectHelmIngressTlsReferences,
  type HelmIngressTlsIngress,
  type HelmIngressTlsSecret,
  type HelmIngressTlsStatus,
} from '../src/helm-ingress-tls-references.js';
import {
  checkHelmPullSecretLinks,
  type HelmPullSecretNamespace,
  type HelmPullSecretReferenceEvidence,
} from '../src/helm-pull-secret-links.js';
import type { HelmChartIdentity } from '../src/helm-render-inventory.js';

type PodSpec = { imagePullSecrets: { name: string }[] };
type Document = {
  apiVersion: string;
  metadata: { name: string; namespace?: string };
} & (
  | { kind: 'Secret' | 'ConfigMap' }
  | { kind: 'Ingress'; spec: HelmIngressTlsIngress['spec'] }
  | { kind: 'Pod'; spec: PodSpec }
  | { kind: 'Deployment'; spec: { template: { spec: PodSpec } } }
);

interface Label {
  consumer: string;
  documentIndex: number;
  referenceKind: 'ingress-tls' | 'image-pull';
  namespace: string | null;
  secretName: string;
  status: HelmIngressTlsStatus | 'uncertain';
}

interface CorpusCase {
  id: string;
  namespaces: HelmPullSecretNamespace[];
  documents: Document[];
  labels: Label[];
}

const corpus = JSON.parse(
  readFileSync(
    new URL(
      '../../../fixtures/evaluation/helm-secret-reference-scope-corpus-v1/corpus.json',
      import.meta.url,
    ),
    'utf8',
  ),
) as { version: number; chart: HelmChartIdentity; cases: CorpusCase[] };

function replay({ id, namespaces, documents }: CorpusCase): Label[] {
  const render = { chart: corpus.chart, renderRevision: id };
  const path = 'templates/scope.yaml';
  const ingresses: HelmIngressTlsIngress[] = [];
  const secrets: HelmIngressTlsSecret[] = [];
  for (const [documentIndex, doc] of documents.entries()) {
    const resource = { documentIndex, apiVersion: doc.apiVersion, kind: doc.kind, ...doc.metadata };
    if (doc.kind === 'Secret') secrets.push({ render, path, resource });
    if (doc.kind === 'Ingress') ingresses.push({ render, path, resource, spec: doc.spec });
  }

  const tls = inspectHelmIngressTlsReferences({
    render,
    completeNamespaces: namespaces
      .filter((n) => n.status === 'authoritative')
      .map((n) => n.namespace),
    secrets,
    ingresses,
  });
  const pull = checkHelmPullSecretLinks({
    ...render,
    completeness: 'complete',
    templates: [{ path, documents }],
    inventory: {
      namespaces,
      secrets: secrets.map(({ resource }) => ({
        namespace: resource.namespace ?? 'default',
        name: resource.name,
      })),
    },
  });
  expect(tls.evidenceCeiling, id).toBe('static_tool');
  expect(pull.evidenceCeiling, id).toBe('static_tool');
  expect(tls.skippedEntries, id).toBe(0);
  expect(pull.diagnostics, id).toEqual([]);
  expect(pull.externalReferences, id).toEqual([]);

  const labels = tls.observations.map(({ source, secret, status, secretSource }): Label => {
    const { kind, name, namespace, documentIndex } = source.resource;
    expect(secret.namespace, id).toBe(namespace ?? 'default');
    if (status === 'resolved') {
      expect(secretSource?.resource.name, id).toBe(secret.name);
      expect(secretSource?.resource.namespace ?? 'default', id).toBe(secret.namespace);
    }
    return {
      consumer: `${kind}/${name}`,
      documentIndex,
      referenceKind: 'ingress-tls',
      namespace: secret.namespace,
      secretName: secret.name,
      status,
    };
  });
  function pullLabel(
    { workload, target, documentIndex }: HelmPullSecretReferenceEvidence,
    status: 'missing-secret' | 'uncertain',
  ): Label {
    expect(target.namespace, id).toBe(workload.namespace);
    return {
      consumer: `${workload.kind}/${workload.name}`,
      documentIndex,
      referenceKind: 'image-pull',
      namespace: target.namespace ?? null,
      secretName: target.name,
      status,
    };
  }
  return [
    ...labels,
    ...pull.findings.map((f) => pullLabel(f, f.code)),
    ...pull.uncertainReferences.map((ref) => pullLabel(ref, 'uncertain')),
  ];
}

const missing = (label: Label) => label.status === 'missing-secret';
const caseById = (id: string) => corpus.cases.find((item) => item.id === id)!;

function score(cases: { actual: Label[]; expected: Label[] }[], kind?: Label['referenceKind']) {
  const included = (label: Label) =>
    missing(label) && (kind === undefined || label.referenceKind === kind);
  let truePositives = 0;
  let falsePositives = 0;
  let falseNegatives = 0;
  for (const { actual, expected } of cases) {
    const unmatched = expected.filter(included);
    for (const finding of actual.filter(included)) {
      const index = unmatched.findIndex((label) => isDeepStrictEqual(label, finding));
      if (index < 0) {
        falsePositives++;
      } else {
        unmatched.splice(index, 1);
        truePositives++;
      }
    }
    falseNegatives += unmatched.length;
  }
  const predicted = truePositives + falsePositives;
  const labeled = truePositives + falseNegatives;
  return {
    truePositives,
    falsePositives,
    falseNegatives,
    precision: predicted ? truePositives / predicted : null,
    recall: labeled ? truePositives / labeled : null,
  };
}

describe('InfraSentry Helm Secret reference scope corpus v1', () => {
  it('pins the case inventory and permits only identity metadata on Secrets and ConfigMaps', () => {
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map((item) => item.id).sort()).toEqual([
      'clean-both-namespaces',
      'clean-multiple-pulls',
      'incomplete-inventory',
      'omitted-namespaces',
      'seeded-multiple-pulls',
      'seeded-one-secret-removed',
    ]);
    for (const { id, documents } of corpus.cases) {
      for (const doc of documents) {
        if (doc.kind !== 'Secret' && doc.kind !== 'ConfigMap') continue;
        expect(Object.keys(doc).sort(), id).toEqual(['apiVersion', 'kind', 'metadata']);
        expect(doc.apiVersion, id).toBe('v1');
        expect(Object.keys(doc.metadata).sort(), id).toEqual(
          doc.metadata.namespace === undefined ? ['name'] : ['name', 'namespace'],
        );
      }
    }
  });

  it('removes only the lilac Secret while retaining both decoys and all consumers', () => {
    const clean = caseById('clean-both-namespaces');
    const seeded = caseById('seeded-one-secret-removed');
    const removed = {
      apiVersion: 'v1',
      kind: 'Secret',
      metadata: { namespace: 'lilac', name: 'glow' },
    };
    expect(clean.documents).toContainEqual(removed);
    expect(seeded.namespaces).toEqual(clean.namespaces);
    expect(seeded.documents).toEqual(
      clean.documents.filter((doc) => !isDeepStrictEqual(doc, removed)),
    );
    expect(seeded.documents).toContainEqual({ ...removed, kind: 'ConfigMap' });
    expect(seeded.documents).toContainEqual({
      ...removed,
      metadata: { namespace: 'saffron', name: 'glow' },
    });
    const pods = seeded.documents.filter(
      (doc) => doc.kind === 'Pod' && doc.metadata.name === 'kite',
    );
    expect(pods.map((doc) => doc.metadata.namespace).sort()).toEqual(['lilac', 'saffron']);
  });

  it('keeps a resolved image pull alongside two distinct missing targets on one workload', () => {
    const seeded = caseById('seeded-multiple-pulls');
    const clean = caseById('clean-multiple-pulls');
    expect(clean.documents.filter((doc) => doc.kind !== 'Secret')).toEqual(
      seeded.documents.filter((doc) => doc.kind !== 'Secret'),
    );
    expect(seeded.documents).toContainEqual(
      expect.objectContaining({
        kind: 'Deployment',
        spec: {
          template: {
            spec: { imagePullSecrets: [{ name: 'dusk' }, { name: 'spool' }, { name: 'dawn' }] },
          },
        },
      }),
    );
    expect(
      seeded.labels
        .filter(missing)
        .map((label) => label.secretName)
        .sort(),
    ).toEqual(['dawn', 'dusk']);
  });

  it('distinguishes omitted namespaces from incomplete inventory for both consumers', () => {
    const omitted = caseById('omitted-namespaces');
    expect(
      omitted.documents
        .filter((doc) => doc.metadata.namespace === undefined)
        .map((doc) => doc.kind),
    ).toEqual(['Ingress', 'Pod', 'Secret']);
    expect(omitted.labels.map((label) => [label.namespace, label.status])).toEqual([
      ['default', 'resolved'],
      ['default', 'missing-secret'],
      [null, 'uncertain'],
      [null, 'uncertain'],
    ]);
    const incomplete = caseById('incomplete-inventory');
    expect(incomplete.namespaces).toContainEqual({ namespace: 'lilac', status: 'uncertain' });
    expect(incomplete.labels.map((label) => label.status)).toEqual([
      'unknown-external-dependency',
      'uncertain',
    ]);
  });

  it.each(corpus.cases)('matches all hand-written labels for $id', (item) => {
    expect(replay(item)).toEqual(item.labels);
    if (item.id.startsWith('clean-')) {
      expect(item.labels.filter((label) => label.status !== 'resolved')).toEqual([]);
    }
  });

  it('scores only confirmed missing references one to one within each case', () => {
    const cases = corpus.cases.map((item) => ({ actual: replay(item), expected: item.labels }));
    const result = {
      ingressTls: score(cases, 'ingress-tls'),
      imagePull: score(cases, 'image-pull'),
      total: score(cases),
    };
    console.info('Helm Secret reference scope corpus v1', result);
    const exact = { falsePositives: 0, falseNegatives: 0, precision: 1, recall: 1 };
    expect(result).toEqual({
      ingressTls: { ...exact, truePositives: 2 },
      imagePull: { ...exact, truePositives: 4 },
      total: { ...exact, truePositives: 6 },
    });
  });

  it.each([
    { namespace: 'saffron' },
    { referenceKind: 'image-pull' as const },
    { consumer: 'Ingress/finch' },
  ])('counts one wrong label as a miss and an extra (%o)', (change) => {
    const seeded = caseById('seeded-one-secret-removed');
    const wrong = seeded.labels.map((label) =>
      missing(label) && label.referenceKind === 'ingress-tls' ? { ...label, ...change } : label,
    );
    expect(score([{ actual: replay(seeded), expected: wrong }])).toEqual({
      truePositives: 2,
      falsePositives: 1,
      falseNegatives: 1,
      precision: 2 / 3,
      recall: 2 / 3,
    });
  });

  it('counts a duplicate pull finding only once toward recall', () => {
    const seeded = caseById('seeded-multiple-pulls');
    const actual = replay(seeded);
    const duplicate = actual.find(missing)!;
    expect(score([{ actual: [...actual, duplicate], expected: seeded.labels }])).toEqual({
      truePositives: 2,
      falsePositives: 1,
      falseNegatives: 0,
      precision: 2 / 3,
      recall: 1,
    });
  });
});
