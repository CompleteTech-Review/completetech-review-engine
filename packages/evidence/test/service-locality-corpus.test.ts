import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { inspectHelmServiceTrafficLocality } from '../src/helm-service-traffic-locality.js';
import { projectHelmRenderInventory } from '../src/helm-render-inventory.js';

type SourceTuple = {
  service: [string, number];
  client: [string, number];
  workload: [string, number];
};
type CorpusCase = {
  id: string;
  effectiveNamespace: string;
  renderRevision: string;
  resources: {
    documentIndex: number;
    apiVersion: string;
    kind: string;
    name: string;
    namespace?: string;
  }[];
  services: {
    documentIndex: number;
    selector: Record<string, string>;
    internalTrafficPolicy: 'Local' | 'Cluster';
  }[];
  workloads: {
    documentIndex: number;
    labels: Record<string, string>;
    allowedNodes?: string[];
  }[];
  clients: { documentIndex: number; allowedNodes?: string[] }[];
  labels: SourceTuple[];
};
type Corpus = {
  version: number;
  cases: CorpusCase[];
  unavailableCases: { id: string; reason: string }[];
};

const corpusPath = new URL(
  '../../../fixtures/evaluation/service-locality-corpus-v1/corpus.json',
  import.meta.url,
);
const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
const requiredCases = [
  'local-disjoint-and-overlap',
  'cluster-policy-clean',
  'selector-mismatch-clean',
  'namespace-isolation-clean',
  'effective-namespace-fallback-conflict',
];

function evaluate(entries: CorpusCase[]) {
  if (entries.length === 0) throw new Error('Empty corpus');
  const ids = entries.map(({ id }) => id);
  if (new Set(ids).size !== ids.length || requiredCases.some((id) => !ids.includes(id))) {
    throw new Error('Missing or duplicate corpus case');
  }

  const expected = entries.flatMap(({ id, labels }) =>
    labels.map((label) => ({ caseId: id, ...label })),
  );
  const actual = entries.flatMap((entry) => {
    const templatePath = 'templates/catalog.yaml';
    const chart = { name: 'traffic-locality', version: '1.0.0' };
    const inventory = projectHelmRenderInventory({
      chart,
      renderRevision: entry.renderRevision,
      completeness: 'complete',
      templates: [{ path: templatePath, documents: entry.resources }],
      validation: { chart, renderRevision: entry.renderRevision, report: [] },
    });
    const result = inspectHelmServiceTrafficLocality({
      inventory,
      effectiveNamespace: entry.effectiveNamespace,
      services: entry.services.map((service) => ({ ...service, templatePath })),
      workloads: entry.workloads.map((workload) => ({ ...workload, templatePath })),
      clients: entry.clients.map((client) => ({ ...client, templatePath })),
    });
    expect(result.renderRevision).toBe(entry.renderRevision);
    return result.findings.map((finding) => ({
      caseId: entry.id,
      service: [finding.serviceSource.templatePath, finding.serviceSource.documentIndex] as [
        string,
        number,
      ],
      client: [finding.clientSource.templatePath, finding.clientSource.documentIndex] as [
        string,
        number,
      ],
      workload: [finding.workloadSource.templatePath, finding.workloadSource.documentIndex] as [
        string,
        number,
      ],
    }));
  });

  const remaining = [...expected];
  let truePositives = 0;
  let falsePositives = 0;
  for (const observation of actual) {
    const index = remaining.findIndex(
      (label) => JSON.stringify(label) === JSON.stringify(observation),
    );
    if (index < 0) falsePositives += 1;
    else {
      truePositives += 1;
      remaining.splice(index, 1);
    }
  }
  const misses = remaining.length;
  return {
    score: {
      truePositives,
      falsePositives,
      misses,
      precision:
        truePositives + falsePositives ? truePositives / (truePositives + falsePositives) : 1,
      recall: truePositives + misses ? truePositives / (truePositives + misses) : 1,
    },
    actual,
  };
}

describe('Helm Service locality synthetic corpus v1', () => {
  it('matches independently authored conflict tuples and reports source paths and indexes', () => {
    const result = evaluate(corpus.cases);
    expect(corpus.version).toBe(1);
    expect(result.score).toEqual({
      truePositives: 2,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(result.actual).toEqual([
      {
        caseId: 'local-disjoint-and-overlap',
        service: ['templates/catalog.yaml', 0],
        client: ['templates/catalog.yaml', 3],
        workload: ['templates/catalog.yaml', 2],
      },
      {
        caseId: 'effective-namespace-fallback-conflict',
        service: ['templates/catalog.yaml', 0],
        client: ['templates/catalog.yaml', 2],
        workload: ['templates/catalog.yaml', 1],
      },
    ]);
    expect(corpus.unavailableCases).toEqual([
      { id: 'client-placement-unknown', reason: 'client allowed-node set not supplied' },
      {
        id: 'selected-workload-placement-unknown',
        reason: 'selected workload allowed-node set not supplied',
      },
    ]);
    console.info(
      'Service locality corpus local scores:',
      JSON.stringify({ ...result.score, unavailable: corpus.unavailableCases }),
    );
  });

  it('rejects a deliberately wrong label through one-to-one matching', () => {
    const changed = structuredClone(corpus.cases);
    changed[0]!.labels[0]!.workload[1] = 1;
    expect(evaluate(changed).score).toEqual({
      truePositives: 1,
      falsePositives: 1,
      misses: 1,
      precision: 0.5,
      recall: 0.5,
    });
    expect(() => evaluate([])).toThrow('Empty corpus');
    expect(() => evaluate(corpus.cases.filter(({ id }) => id !== 'cluster-policy-clean'))).toThrow(
      'Missing or duplicate corpus case',
    );
  });
});
