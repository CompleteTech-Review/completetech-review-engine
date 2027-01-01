import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { inspectHelmServiceProtocolLinks } from '../src/helm-service-protocol-links.js';

type Label = {
  status: string;
  service: { name: string; namespace: string; port: number; portName?: string };
  serviceSource: { path: string; documentIndex: number };
  workload?: { kind: string; name: string; namespace: string };
  workloadSource?: { path: string; documentIndex: number };
  targetPort?: number;
  serviceProtocol: string;
  targetProtocol?: string;
  evidenceLevel: 'static_tool';
};

type CorpusCase = {
  id: string;
  score: boolean;
  input: Parameters<typeof inspectHelmServiceProtocolLinks>[0];
  labels: Label[];
};

const corpus = JSON.parse(
  readFileSync(
    new URL(
      '../../../fixtures/evaluation/service-protocol-matrix-corpus-v1/corpus.json',
      import.meta.url,
    ),
    'utf8',
  ),
) as { version: number; corpusId: string; cases: CorpusCase[] };

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    return `{${Object.entries(value)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

function score(actual: readonly Label[], expected: readonly Label[]) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const label of actual) {
    const index = remaining.findIndex((candidate) => canonical(candidate) === canonical(label));
    if (index >= 0) {
      remaining.splice(index, 1);
      truePositives++;
    }
  }
  const extras = actual.length - truePositives;
  const misses = remaining.length;
  return {
    truePositives,
    extras,
    misses,
    precision: actual.length ? truePositives / actual.length : null,
    recall: expected.length ? truePositives / expected.length : null,
  };
}

function replay(example: CorpusCase): Label[] {
  return inspectHelmServiceProtocolLinks(example.input).observations.map((item) => ({
    status: item.status,
    service: item.service,
    serviceSource: {
      path: item.source.path,
      documentIndex: item.source.resource.documentIndex,
    },
    ...(item.workload ? { workload: item.workload } : {}),
    ...(item.workloadSource
      ? {
          workloadSource: {
            path: item.workloadSource.path,
            documentIndex: item.workloadSource.resource.documentIndex,
          },
        }
      : {}),
    ...(item.targetPort === undefined ? {} : { targetPort: item.targetPort }),
    serviceProtocol: item.serviceProtocol,
    ...(item.targetProtocol === undefined ? {} : { targetProtocol: item.targetProtocol }),
    evidenceLevel: item.evidenceLevel,
  }));
}

describe('Helm Service protocol matrix evaluation corpus v1', () => {
  it('replays hand-labeled complete identities and reports unavailable cases separately', () => {
    expect(corpus.version).toBe(1);
    expect(corpus.corpusId).toBe('service-protocol-matrix-corpus-v1');
    expect(corpus.cases.map(({ id }) => id)).toEqual([
      'mixed-workload-port-matrix',
      'selector-has-no-workload',
      'incomplete-render-input',
    ]);

    let determinateActual: Label[] = [];
    let determinateExpected: Label[] = [];
    const unavailable: { id: string; labels: number }[] = [];
    for (const example of corpus.cases) {
      const actual = replay(example);
      expect(
        [...actual].sort((left, right) => canonical(left).localeCompare(canonical(right))),
        example.id,
      ).toEqual(
        [...example.labels].sort((left, right) => canonical(left).localeCompare(canonical(right))),
      );
      if (example.score) {
        determinateActual = [...determinateActual, ...actual];
        determinateExpected = [...determinateExpected, ...example.labels];
      } else {
        unavailable.push({ id: example.id, labels: actual.length });
      }
    }

    const metrics = score(determinateActual, determinateExpected);
    console.info('Service protocol matrix local scores', { ...metrics, unavailable });
    expect(metrics).toEqual({
      truePositives: 8,
      extras: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(unavailable).toEqual([
      { id: 'selector-has-no-workload', labels: 1 },
      { id: 'incomplete-render-input', labels: 1 },
    ]);
  });

  it('scores a corrupted label as one miss and one extra', () => {
    const example = corpus.cases.find(({ score: scorable }) => scorable);
    expect(example).toBeDefined();
    const expected = example!.labels;
    const actual = replay(example!);
    const corrupted = [
      ...actual.slice(1),
      { ...actual[0]!, workload: { kind: 'Deployment', name: 'invented', namespace: 'blue' } },
    ];

    expect(score(corrupted, expected)).toEqual({
      truePositives: 7,
      extras: 1,
      misses: 1,
      precision: 0.875,
      recall: 0.875,
    });
  });
});
