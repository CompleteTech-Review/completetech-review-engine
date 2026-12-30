import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { collectShipReadyEnvironmentHealth } from '../src/shipready-environment-health.js';

type Corpus = {
  version: 1;
  id: string;
  provenance: string;
  now: number;
  maxObservationAgeMs: number;
  cases: Array<{
    id: string;
    revision: string;
    headSha: string;
    artifactDigest: string;
    environments: Array<{
      name: string;
      installationId: number;
      repositoryId: number;
      response: string;
      status: 'healthy' | 'unhealthy';
      observedAt: number;
      label: 'healthy' | 'unhealthy' | null;
      inventory: 'present' | 'missing' | 'unknown';
    }>;
  }>;
};

type Outcome = 'healthy' | 'unhealthy' | 'unknown';
type Score = {
  tp: number;
  fp: number;
  fn: number;
  precision: number | null;
  recall: number | null;
};

const corpusPath = resolve(
  import.meta.dirname,
  '../../../fixtures/evaluation/shipready-environment-binding-corpus-v1/corpus.json',
);
const corpus = JSON.parse(await readFile(corpusPath, 'utf8')) as Corpus;

function scoreUnhealthySignals(
  actual: Map<string, Outcome>,
  labels: Array<{ key: string; outcome: 'healthy' | 'unhealthy' }>,
): Score {
  const labelKeys = labels.map(({ key }) => key);
  if (new Set(labelKeys).size !== labelKeys.length) throw new Error('duplicate label identity');
  let tp = 0;
  let fp = 0;
  let fn = 0;
  for (const { key, outcome } of labels) {
    const observed = actual.get(key);
    if (observed === undefined) throw new Error(`missing actual outcome: ${key}`);
    const expectedPositive = outcome === 'unhealthy';
    const actualPositive = observed === 'unhealthy';
    if (expectedPositive && actualPositive) tp += 1;
    else if (!expectedPositive && actualPositive) fp += 1;
    else if (expectedPositive) fn += 1;
  }
  const precision = tp + fp === 0 ? null : tp / (tp + fp);
  const recall = tp + fn === 0 ? null : tp / (tp + fn);
  return { tp, fp, fn, precision, recall };
}

async function replay(reverseCompletion: boolean) {
  const allOutcomes = new Map<string, Outcome>();
  const allLabels: Array<{ key: string; outcome: 'healthy' | 'unhealthy' }> = [];
  const unscored: Array<{ key: string; reason: string }> = [];
  const failedReads: string[] = [];
  const completionOrders: string[][] = [];
  const aggregate = [];

  for (const replayCase of corpus.cases) {
    const targets = replayCase.environments.map((environment) => {
      const scope = {
        installationId: environment.installationId,
        repositoryId: environment.repositoryId,
        headSha: replayCase.headSha,
      };
      return {
        environment: environment.name,
        scope,
        expectedArtifactDigest: replayCase.artifactDigest,
        required: ['approval'],
        provenance: {
          ...scope,
          artifactDigest: replayCase.artifactDigest,
          verification: 'verified' as const,
        },
        releaseEvidence: {
          complete: environment.inventory !== 'unknown',
          items:
            environment.inventory === 'present'
              ? [{ ...scope, artifactDigest: replayCase.artifactDigest, name: 'approval' }]
              : [],
        },
      };
    });
    const completionOrder: string[] = [];
    const byName = new Map(replayCase.environments.map((entry) => [entry.name, entry]));
    const readers = Object.fromEntries(
      replayCase.environments.map((environment, index) => [
        environment.name,
        async () => {
          const delay = reverseCompletion ? index : replayCase.environments.length - index;
          await new Promise((resolveDelay) => setTimeout(resolveDelay, delay));
          completionOrder.push(environment.name);
          if (environment.response === 'failure') throw new Error('synthetic reader rejection');
          const responseEnvironment =
            environment.response === 'self' ? environment : byName.get(environment.response);
          if (!responseEnvironment) throw new Error('fixture references missing environment');
          const responseScope = {
            installationId: responseEnvironment.installationId,
            repositoryId: responseEnvironment.repositoryId,
            headSha: replayCase.headSha,
          };
          return {
            environment: responseEnvironment.name,
            ...responseScope,
            artifactDigest: replayCase.artifactDigest,
            status: environment.status,
            observedAt: environment.observedAt,
          };
        },
      ]),
    );

    const result = await collectShipReadyEnvironmentHealth({
      targets,
      healthReaders: readers,
      now: () => corpus.now,
      maxObservationAgeMs: corpus.maxObservationAgeMs,
    });
    completionOrders.push(completionOrder);
    aggregate.push({ replayCase, result });

    for (const entry of replayCase.environments) {
      const key = `${replayCase.id}/${entry.name}`;
      const outcome = result.environments.find(({ environment }) => environment === entry.name)
        ?.assessment.health.status as Outcome | undefined;
      expect(outcome).toBeDefined();
      allOutcomes.set(key, outcome!);
      if (entry.label === null) {
        unscored.push({
          key,
          reason: entry.response === 'failure' ? 'reader_failed' : 'unusable_observation',
        });
      } else {
        allLabels.push({ key, outcome: entry.label });
        expect(outcome).toBe(entry.label);
      }
      if (entry.response === 'failure') failedReads.push(key);
    }
  }

  return { aggregate, allOutcomes, allLabels, unscored, failedReads, completionOrders };
}

describe('ShipReady environment binding evaluation corpus', () => {
  it('replays fixed seeded, corrected, and independent clean revisions against local readers', async () => {
    expect(corpus.version).toBe(1);
    expect(corpus.provenance).toBe('independently-labeled-synthetic');
    expect(corpus.cases.map(({ id }) => id)).toEqual([
      'seeded-swapped-r17',
      'seeded-stale-r17',
      'seeded-reader-failed-r17',
      'corrected-r18',
      'independent-clean-r19',
    ]);
    for (const replayCase of corpus.cases) {
      expect(new Set(replayCase.environments.map(({ name }) => name))).toEqual(
        new Set(['staging', 'production']),
      );
      expect(
        new Set(
          replayCase.environments.map(
            ({ installationId, repositoryId }) => `${installationId}/${repositoryId}`,
          ),
        ).size,
      ).toBe(2);
    }

    const first = await replay(false);
    const reordered = await replay(true);
    expect(first.completionOrders[0]).not.toEqual(reordered.completionOrders[0]);
    expect([...reordered.allOutcomes]).toEqual([...first.allOutcomes]);
    expect(reordered.unscored).toEqual(first.unscored);
    expect(first.unscored).toEqual([
      { key: 'seeded-swapped-r17/production', reason: 'unusable_observation' },
      { key: 'seeded-stale-r17/production', reason: 'unusable_observation' },
      { key: 'seeded-reader-failed-r17/production', reason: 'reader_failed' },
    ]);
    expect(first.failedReads).toEqual(['seeded-reader-failed-r17/production']);

    const score = scoreUnhealthySignals(first.allOutcomes, first.allLabels);
    expect(score).toEqual({ tp: 1, fp: 0, fn: 0, precision: 1, recall: 1 });
    expect(first.allLabels).toHaveLength(7);
    expect(() =>
      scoreUnhealthySignals(first.allOutcomes, [first.allLabels[0]!, first.allLabels[0]!]),
    ).toThrow('duplicate label identity');

    const swapped = first.aggregate[0]!.result;
    expect(
      swapped.environments.map(({ environment, assessment }) => [
        environment,
        assessment.health.status,
      ]),
    ).toEqual([
      ['production', 'unknown'],
      ['staging', 'healthy'],
    ]);
    const stale = first.aggregate[1]!.result;
    expect(
      stale.environments.map(({ environment, assessment }) => [
        environment,
        assessment.health.status,
      ]),
    ).toEqual([
      ['production', 'unknown'],
      ['staging', 'healthy'],
    ]);
    expect(stale.missingEvidence).toEqual([]);
    expect(stale.unknown).toEqual([
      { environment: 'production', area: 'health' },
      { environment: 'production', area: 'releaseEvidence', name: 'approval' },
    ]);
    expect(swapped.missingEvidence).toEqual([{ environment: 'production', name: 'approval' }]);
    expect(swapped.unknown).toEqual([{ environment: 'production', area: 'health' }]);
    const corrected = first.aggregate[3]!.result;
    expect(corrected.missingEvidence).toEqual([{ environment: 'production', name: 'approval' }]);
    expect(corrected.unknown).toEqual([]);
    expect(first.aggregate[2]!.result.unknown).toEqual([
      { environment: 'production', area: 'health' },
    ]);
    expect(first.aggregate[4]!.result.unknown).toEqual([]);

    const perturbedLabels = first.allLabels.map((label) =>
      label.key === 'corrected-r18/production' ? { ...label, outcome: 'healthy' as const } : label,
    );
    const perturbedScore = scoreUnhealthySignals(first.allOutcomes, perturbedLabels);
    expect(perturbedScore).toEqual({ tp: 0, fp: 1, fn: 0, precision: 0, recall: null });
    expect(perturbedScore).not.toEqual(score);
  });

  it('rejects duplicate targets before starting any local reader', async () => {
    const replayCase = corpus.cases[0]!;
    const target = {
      environment: 'staging',
      scope: { installationId: 101, repositoryId: 201, headSha: replayCase.headSha },
      expectedArtifactDigest: replayCase.artifactDigest,
      required: ['approval'],
      provenance: {
        installationId: 101,
        repositoryId: 201,
        headSha: replayCase.headSha,
        artifactDigest: replayCase.artifactDigest,
        verification: 'verified' as const,
      },
      releaseEvidence: { complete: true, items: [] },
    };
    let calls = 0;
    await expect(
      collectShipReadyEnvironmentHealth({
        targets: [target, target],
        healthReaders: {
          staging: async () => {
            calls += 1;
            return {};
          },
        },
        now: () => corpus.now,
        maxObservationAgeMs: corpus.maxObservationAgeMs,
      }),
    ).rejects.toThrow('duplicate environment');
    expect(calls).toBe(0);
  });
});
