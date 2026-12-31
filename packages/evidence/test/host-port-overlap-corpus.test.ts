import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { describe, expect, it } from 'vitest';
import {
  findHelmPodPortHostCollisions,
  type HelmPodHostPortProtocol,
  type HelmPodPortHostCollision as Collision,
  type HelmPodPortHostReference,
} from '../src/helm-pod-port-host-collisions.js';

interface Port {
  containerPort?: number;
  hostPort?: number;
  protocol?: HelmPodHostPortProtocol;
  hostIP?: string;
}

interface Pod {
  documentIndex: number;
  name: string;
  namespace: string;
  containers: { name: string; ports: Port[] }[];
}

interface CorpusCase {
  id: string;
  templatePath: string;
  pods: Pod[];
  expected: Collision[];
}

const corpus = JSON.parse(
  readFileSync(
    new URL(
      '../../../fixtures/evaluation/host-port-overlap-corpus-v1/corpus.json',
      import.meta.url,
    ),
    'utf8',
  ),
) as { version: number; cases: CorpusCase[] };

function replay({ id, templatePath, pods, expected }: CorpusCase) {
  const chart = { name: 'host-port-overlap', version: '1.0.0' };
  const resources = pods.map(({ documentIndex, name, namespace }) => ({
    documentIndex,
    apiVersion: 'v1',
    kind: 'Pod',
    name,
    namespace,
  }));
  const result = findHelmPodPortHostCollisions({
    inventory: {
      chart,
      renderRevision: id,
      completeness: 'complete',
      templates: [{ path: templatePath, documents: resources }],
      validation: {
        chart,
        renderRevision: id,
        report: resources.map((resource) => ({ ...resource, path: templatePath, status: 'valid' })),
      },
    },
    documents: pods.map(({ documentIndex, containers }) => ({
      templatePath,
      documentIndex,
      containers,
    })),
  });
  expect(result.status, id).toBe('complete');
  expect(result.diagnostics, id).toEqual([]);
  expect(result.evidenceLevel, id).toBe('static_tool');
  return { id, expected, actual: result.collisions };
}

function score(runs: ReturnType<typeof replay>[]) {
  let truePositives = 0;
  const extras: { id: string; pair: Collision }[] = [];
  const misses: { id: string; pair: Collision }[] = [];
  for (const { id, expected, actual } of runs) {
    const remaining = [...expected];
    for (const observation of actual) {
      const reversed = { ...observation, first: observation.second, second: observation.first };
      const index = remaining.findIndex(
        (label) => isDeepStrictEqual(label, observation) || isDeepStrictEqual(label, reversed),
      );
      if (index === -1) {
        extras.push({ id, pair: observation });
      } else {
        remaining.splice(index, 1);
        truePositives++;
      }
    }
    for (const pair of remaining) misses.push({ id, pair });
  }
  return {
    truePositives,
    extras,
    misses,
    precision: truePositives / (truePositives + extras.length),
    recall: truePositives / (truePositives + misses.length),
  };
}

// In this finite domain a wildcard binds both specific addresses.
const addresses = ['192.0.2.1', '192.0.2.2'];
const wildcard = '0.0.0.0';
function enumeratePairs(templatePath: string, pod: Pod): Collision[] {
  const pairs: Collision[] = [];
  const previous: HelmPodPortHostReference[] = [];
  for (const container of pod.containers) {
    for (const [portIndex, port] of container.ports.entries()) {
      if (!port.hostPort) continue;
      const second: HelmPodPortHostReference = {
        container: container.name,
        portIndex,
        hostPort: port.hostPort,
        protocol: port.protocol ?? 'TCP',
        hostIP: port.hostIP ?? wildcard,
        hostIPSource: port.hostIP === undefined ? 'omitted-wildcard' : 'explicit',
      };
      for (const first of previous) {
        if (first.protocol !== second.protocol || first.hostPort !== second.hostPort) continue;
        const sharedAddress = addresses.some(
          (ip) => [ip, wildcard].includes(first.hostIP) && [ip, wildcard].includes(second.hostIP),
        );
        if (!sharedAddress) continue;
        pairs.push({
          templatePath,
          documentIndex: pod.documentIndex,
          workload: { apiVersion: 'v1', kind: 'Pod', name: pod.name, namespace: pod.namespace },
          hostPort: second.hostPort,
          protocol: second.protocol,
          overlapKind: first.hostIP === second.hostIP ? 'exact-address' : 'wildcard-overlap',
          first,
          second,
          evidenceLevel: 'static_tool',
        });
      }
      previous.push(second);
    }
  }
  return pairs;
}

function generatedCases(): CorpusCase[] {
  const variants: Port[] = [{ containerPort: 8080 }, { hostPort: 0 }];
  for (const hostPort of [8080, 8081]) {
    for (const protocol of [undefined, 'TCP', 'UDP', 'SCTP'] as const) {
      for (const hostIP of [undefined, wildcard, ...addresses]) {
        variants.push({
          hostPort,
          ...(protocol === undefined ? {} : { protocol }),
          ...(hostIP === undefined ? {} : { hostIP }),
        });
      }
    }
  }

  const templatePath = 'templates/matrix.yaml';
  return variants.map((left, row) => {
    const pods = variants.map((right, documentIndex) => ({
      documentIndex,
      name: `pod-${documentIndex}`,
      namespace: 'matrix',
      containers: [
        { name: 'left', ports: [left] },
        { name: 'right', ports: [right] },
        { name: 'fixed', ports: [{ hostPort: 8080, hostIP: '192.0.2.1' }] },
      ],
    }));
    return {
      id: `row-${row}`,
      templatePath,
      pods,
      expected: pods.flatMap((pod) => enumeratePairs(templatePath, pod)),
    };
  });
}

describe('InfraSentry Pod host port overlap corpus v1', () => {
  it('matches the hand-labeled pairs once each, including every three-container pairing', () => {
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map(({ id, expected }) => [id, expected.length])).toEqual([
      ['seeded-three-containers', 3],
      ['seeded-identical-pods', 2],
      ['clean-separate-pods', 0],
      ['clean-disjoint-bindings', 0],
    ]);
    const runs = corpus.cases.map(replay);
    expect(score(runs)).toEqual({
      truePositives: 5,
      extras: [],
      misses: [],
      precision: 1,
      recall: 1,
    });
  });

  it('matches independently enumerated pairs across the generated port matrix', () => {
    const cases = generatedCases();
    expect(cases.flatMap(({ pods }) => pods)).toHaveLength(1156);
    expect(score(cases.map(replay))).toEqual({
      truePositives: 576,
      extras: [],
      misses: [],
      precision: 1,
      recall: 1,
    });
  });

  it('loses precision and recall when only the Pod document attribution is swapped', () => {
    const runs = corpus.cases.map(replay);
    const scrambled = runs.map((run) =>
      run.id === 'seeded-identical-pods'
        ? {
            ...run,
            actual: run.actual.map((pair) => ({ ...pair, documentIndex: 1 - pair.documentIndex })),
          }
        : run,
    );
    const result = score(scrambled);
    expect(result.extras).toHaveLength(2);
    expect(result.misses).toHaveLength(2);
    expect(result).toMatchObject({ truePositives: 3, precision: 3 / 5, recall: 3 / 5 });
  });

  it('rejects a pair attributed to the wrong port index in the same container', () => {
    const run = replay(corpus.cases.find(({ id }) => id === 'seeded-identical-pods')!);
    const pair = run.actual[0]!;
    const misplaced = { ...pair, second: { ...pair.second, portIndex: 1 } };
    const result = score([{ ...run, actual: [misplaced, ...run.actual.slice(1)] }]);
    expect(result.extras).toEqual([{ id: run.id, pair: misplaced }]);
    expect(result.misses).toEqual([{ id: run.id, pair }]);
    expect(result).toMatchObject({ truePositives: 1, precision: 0.5, recall: 0.5 });
  });

  it('counts a reversed duplicate as an extra even if another pair is missing', () => {
    const run = replay(corpus.cases.find(({ id }) => id === 'seeded-three-containers')!);
    const pair = run.actual[0]!;
    const reversed = { ...pair, first: pair.second, second: pair.first };
    const result = score([{ ...run, actual: [pair, reversed, run.actual[1]!] }]);
    expect(result.extras).toEqual([{ id: run.id, pair: reversed }]);
    expect(result.misses).toHaveLength(1);
    expect(result).toMatchObject({ truePositives: 2, precision: 2 / 3, recall: 2 / 3 });
  });
});
