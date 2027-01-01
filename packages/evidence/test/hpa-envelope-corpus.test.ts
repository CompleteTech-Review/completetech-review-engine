import { describe, expect, it } from 'vitest';
import {
  compareHpaReplicaEnvelope,
  type HpaManifestChange,
  type HpaReplicaEnvelopeObservation,
} from '../src/hpa-replica-envelope.js';

const BASE_SHA = '1111111111111111111111111111111111111111';
const HEAD_SHA = '2222222222222222222222222222222222222222';
const EVIDENCE_LEVEL = 'model_inferred' as const;

interface HpaFixture {
  readonly namespace: string;
  readonly name: string;
  readonly minReplicas: number;
  readonly maxReplicas: number;
  readonly targetName?: string;
  readonly targetKind?: string;
  readonly file?: string;
}

interface CorpusCase {
  readonly id: string;
  readonly base: readonly HpaFixture[];
  readonly head: readonly HpaFixture[];
  readonly expected: readonly string[];
}

interface Score {
  readonly truePositives: number;
  readonly falsePositives: number;
  readonly misses: number;
  readonly precision: number | null;
  readonly recall: number | null;
}

const hpa = (fixture: HpaFixture) => ({
  apiVersion: 'autoscaling/v2',
  kind: 'HorizontalPodAutoscaler',
  metadata: { namespace: fixture.namespace, name: fixture.name },
  spec: {
    scaleTargetRef: {
      apiVersion: 'apps/v1',
      kind: fixture.targetKind ?? 'Deployment',
      name: fixture.targetName ?? fixture.name,
    },
    minReplicas: fixture.minReplicas,
    maxReplicas: fixture.maxReplicas,
  },
});

const change = (fixture: HpaFixture, index: number): HpaManifestChange => ({
  file: fixture.file ?? `manifests/${fixture.namespace}-${fixture.name}-${index}.yaml`,
  line: index + 1,
  manifest: hpa(fixture),
});

const corpora: readonly CorpusCase[] = [
  {
    id: 'retained-object-lower-maximum-and-raise-minimum',
    base: [{ namespace: 'prod', name: 'api', minReplicas: 2, maxReplicas: 10 }],
    head: [{ namespace: 'prod', name: 'api', minReplicas: 4, maxReplicas: 6 }],
    expected: ['prod/api|maxReplicas|max-lowered', 'prod/api|minReplicas|min-raised'],
  },
  {
    id: 'moved-manifest-unchanged-bounds',
    base: [
      { namespace: 'prod', name: 'api', minReplicas: 2, maxReplicas: 10, file: 'old/api.yaml' },
    ],
    head: [
      { namespace: 'prod', name: 'api', minReplicas: 2, maxReplicas: 10, file: 'new/api.yaml' },
    ],
    expected: [],
  },
  {
    id: 'changed-target-suppresses-replica-regressions',
    base: [
      {
        namespace: 'prod',
        name: 'api',
        minReplicas: 2,
        maxReplicas: 10,
        targetName: 'api-v1',
      },
    ],
    head: [
      {
        namespace: 'prod',
        name: 'api',
        minReplicas: 5,
        maxReplicas: 6,
        targetName: 'api-v2',
      },
    ],
    expected: ['prod/api|target-changed'],
  },
  {
    id: 'corrected-head-restores-wider-bounds',
    base: [{ namespace: 'prod', name: 'api', minReplicas: 2, maxReplicas: 10 }],
    head: [{ namespace: 'prod', name: 'api', minReplicas: 1, maxReplicas: 12 }],
    expected: [],
  },
  {
    id: 'same-name-in-distinct-namespaces',
    base: [
      { namespace: 'team-a', name: 'worker', minReplicas: 1, maxReplicas: 20 },
      { namespace: 'team-b', name: 'worker', minReplicas: 2, maxReplicas: 18 },
    ],
    head: [
      { namespace: 'team-a', name: 'worker', minReplicas: 3, maxReplicas: 20 },
      { namespace: 'team-b', name: 'worker', minReplicas: 2, maxReplicas: 18 },
    ],
    expected: ['team-a/worker|minReplicas|min-raised'],
  },
  {
    id: 'duplicate-head-identity-is-inconclusive',
    base: [{ namespace: 'prod', name: 'api', minReplicas: 1, maxReplicas: 10 }],
    head: [
      { namespace: 'prod', name: 'api', minReplicas: 3, maxReplicas: 8 },
      { namespace: 'prod', name: 'api', minReplicas: 4, maxReplicas: 7 },
    ],
    expected: ['prod/api|inconclusive:duplicate-object'],
  },
];

function observationKey(observation: HpaReplicaEnvelopeObservation): string {
  const identity = `${observation.namespace ?? '?'}/${observation.name ?? '?'}`;
  if (observation.code === 'inconclusive') {
    return `${identity}|inconclusive:${observation.reason ?? 'unknown'}`;
  }
  if (observation.code === 'target-changed') return `${identity}|target-changed`;
  return `${identity}|${observation.field ?? '?'}|${observation.code}`;
}

function scoreOneToOne(expected: readonly string[], actual: readonly string[]): Score {
  const remaining = [...expected];
  let truePositives = 0;
  for (const label of actual) {
    const index = remaining.indexOf(label);
    if (index < 0) continue;
    remaining.splice(index, 1);
    truePositives++;
  }
  const falsePositives = actual.length - truePositives;
  const misses = remaining.length;
  const precisionDenominator = truePositives + falsePositives;
  const recallDenominator = truePositives + misses;
  return {
    truePositives,
    falsePositives,
    misses,
    precision: precisionDenominator ? truePositives / precisionDenominator : null,
    recall: recallDenominator ? truePositives / recallDenominator : null,
  };
}

function run(item: CorpusCase, head = item.head) {
  return compareHpaReplicaEnvelope({
    base: { sha: BASE_SHA, changes: item.base.map(change) },
    head: { sha: HEAD_SHA, changes: head.map(change) },
  });
}

describe('ScaleArchitect HPA envelope evaluation corpus', () => {
  it('replays inline cases with exact field, object and direction labels', () => {
    for (const item of corpora) {
      const result = run(item);
      expect(result.evidenceLevel, item.id).toBe(EVIDENCE_LEVEL);
      for (const observation of result.observations) {
        expect(observation.evidenceLevel, item.id).toBe(EVIDENCE_LEVEL);
      }
      const actual = result.observations.map(observationKey);
      expect(scoreOneToOne(item.expected, actual), item.id).toEqual({
        truePositives: item.expected.length,
        falsePositives: 0,
        misses: 0,
        precision: item.expected.length ? 1 : null,
        recall: item.expected.length ? 1 : null,
      });
    }
  });

  it('measures duplicate and swapped namespace predictions as distinct errors', () => {
    const pair = corpora.find((item) => item.id === 'same-name-in-distinct-namespaces');
    expect(pair).toBeDefined();
    const actual = run(pair!).observations.map(observationKey);
    const swapped = actual.map((label) => label.replace('team-a/worker', 'team-b/worker'));
    expect(scoreOneToOne(pair!.expected, swapped)).toEqual({
      truePositives: 0,
      falsePositives: 1,
      misses: 1,
      precision: 0,
      recall: 0,
    });
    expect(scoreOneToOne(pair!.expected, [...actual, ...actual])).toEqual({
      truePositives: 1,
      falsePositives: 1,
      misses: 0,
      precision: 0.5,
      recall: 1,
    });

    const duplicate = corpora.find((item) => item.id === 'duplicate-head-identity-is-inconclusive');
    expect(duplicate).toBeDefined();
    const nonDuplicatePrediction = run(duplicate!, duplicate!.head.slice(0, 1)).observations;
    expect(scoreOneToOne(duplicate!.expected, nonDuplicatePrediction.map(observationKey))).toEqual({
      truePositives: 0,
      falsePositives: 2,
      misses: 1,
      precision: 0,
      recall: 0,
    });
  });
});
