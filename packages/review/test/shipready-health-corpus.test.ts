import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { collectShipReadyEnvironmentHealth } from '../src/shipready-environment-health.js';

type Health = 'healthy' | 'unhealthy' | 'unknown';
type Evidence = 'present' | 'missing' | 'unknown';
type Corpus = {
  version: number;
  clock: number;
  maxObservationAgeMs: number;
  artifactDigest: string;
  cases: Array<{
    id: string;
    environments: Array<{
      name: string;
      installationId: number;
      repositoryId: number;
      headSha: string;
      required: string[];
      presentEvidence: string[];
      evidenceComplete?: boolean;
      health?: 'healthy' | 'unhealthy';
      observedAt?: number;
      readerRejects?: boolean;
    }>;
    expected: Array<{
      environment: string;
      health: Health;
      evidence: Array<{ name: string; status: Evidence }>;
    }>;
    expectedSummary: {
      missingEvidence: Array<{ environment: string; name: string }>;
      unknown: Array<Record<string, string>>;
    };
  }>;
};

type Label = {
  caseId: string;
  environment: string;
  area: 'health' | 'releaseEvidence';
  name: string | null;
  status: string;
};

const corpus = JSON.parse(
  await readFile(
    fileURLToPath(
      new URL(
        '../../../fixtures/evaluation/shipready-health-corpus-v1/corpus.json',
        import.meta.url,
      ),
    ),
    'utf8',
  ),
) as Corpus;

function labels(
  caseId: string,
  environments: Array<{
    environment: string;
    health: string;
    evidence: Array<{ name: string; status: string }>;
  }>,
): Label[] {
  return environments.flatMap(({ environment, health, evidence }) => [
    { caseId, environment, area: 'health', name: null, status: health },
    ...evidence.map(({ name, status }) => ({
      caseId,
      environment,
      area: 'releaseEvidence' as const,
      name,
      status,
    })),
  ]);
}

function identity(label: Label): string {
  return JSON.stringify([label.caseId, label.environment, label.area, label.name]);
}

function score(expected: Label[], actual: Label[]) {
  const remaining = new Map<string, number>();
  for (const label of actual) {
    const key = JSON.stringify([identity(label), label.status]);
    remaining.set(key, (remaining.get(key) ?? 0) + 1);
  }
  let truePositives = 0;
  for (const label of expected) {
    const key = JSON.stringify([identity(label), label.status]);
    const count = remaining.get(key) ?? 0;
    if (count > 0) {
      truePositives += 1;
      remaining.set(key, count - 1);
    }
  }
  const falsePositives = actual.length - truePositives;
  const misses = expected.length - truePositives;
  return {
    truePositives,
    falsePositives,
    misses,
    precision: truePositives / (truePositives + falsePositives),
    recall: truePositives / (truePositives + misses),
  };
}

async function replay(testCase: Corpus['cases'][number]) {
  const targets = testCase.environments.map((environment) => {
    const scope = {
      installationId: environment.installationId,
      repositoryId: environment.repositoryId,
      headSha: environment.headSha,
    };
    return {
      environment: environment.name,
      scope,
      expectedArtifactDigest: corpus.artifactDigest,
      required: environment.required,
      provenance: {
        ...scope,
        artifactDigest: corpus.artifactDigest,
        verification: 'verified' as const,
      },
      releaseEvidence: {
        complete: environment.evidenceComplete ?? true,
        items: environment.presentEvidence.map((name) => ({
          ...scope,
          artifactDigest: corpus.artifactDigest,
          name,
        })),
      },
    };
  });
  const healthReaders = Object.fromEntries(
    testCase.environments.map((environment) => [
      environment.name,
      async () => {
        if (environment.readerRejects) throw new Error('synthetic reader timeout');
        return {
          environment: environment.name,
          installationId: environment.installationId,
          repositoryId: environment.repositoryId,
          headSha: environment.headSha,
          artifactDigest: corpus.artifactDigest,
          status: environment.health,
          observedAt: environment.observedAt,
        };
      },
    ]),
  );
  return collectShipReadyEnvironmentHealth({
    targets,
    healthReaders,
    now: () => corpus.clock,
    maxObservationAgeMs: corpus.maxObservationAgeMs,
  });
}

describe('ShipReady environment health evaluation corpus v1', () => {
  it('replays independently authored environment labels and combined summaries', async () => {
    expect(new Set(corpus.cases.map(({ id }) => id)).size).toBe(corpus.cases.length);
    expect(corpus.cases.map(({ id }) => id)).toEqual([
      'same-artifact-healthy-and-unhealthy-siblings',
      'later-healthy-recovery-in-both-environments',
      'stale-health-is-unknown-and-incomplete-evidence-is-unknown',
      'missing-required-evidence-is-distinct-from-unknown',
      'reader-timeout-rejection-is-unknown',
    ]);

    const expectedLabels: Label[] = [];
    const actualLabels: Label[] = [];
    for (const testCase of corpus.cases) {
      const result = await replay(testCase);
      const expectedByEnvironment = new Map(
        testCase.expected.map((entry) => [entry.environment, entry]),
      );
      expect(result.environments.map(({ environment }) => environment)).toEqual(
        testCase.expected.map(({ environment }) => environment).sort(),
      );
      for (const { environment, assessment } of result.environments) {
        const expected = expectedByEnvironment.get(environment);
        expect(expected).toBeDefined();
        expect(assessment.health.status).toBe(expected?.health);
        expect(assessment.releaseEvidence).toEqual(expected?.evidence);
      }
      expect(result.missingEvidence).toEqual(testCase.expectedSummary.missingEvidence);
      expect(result.unknown).toEqual(testCase.expectedSummary.unknown);
      expectedLabels.push(...labels(testCase.id, testCase.expected));
      actualLabels.push(
        ...labels(
          testCase.id,
          result.environments.map(({ environment, assessment }) => ({
            environment,
            health: assessment.health.status,
            evidence: assessment.releaseEvidence,
          })),
        ),
      );
    }

    expect(score(expectedLabels, actualLabels)).toEqual({
      truePositives: 30,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });

    const changed = expectedLabels.map((label, index) =>
      index === 1 ? { ...label, status: 'healthy' } : label,
    );
    expect(score(expectedLabels, changed)).toEqual({
      truePositives: 29,
      falsePositives: 1,
      misses: 1,
      precision: 29 / 30,
      recall: 29 / 30,
    });
  });
});
