import { z } from 'zod';
import {
  collectShipReadyEvidence,
  type ShipReadyHealthRequest,
} from './shipready-health-collection.js';

const environmentName = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/);
const environmentObservation = z.object({ environment: environmentName }).passthrough();

export type ShipReadyEnvironmentHealthRequest = ShipReadyHealthRequest & {
  environment: string;
};
export type ShipReadyEnvironmentHealthReader = (
  request: ShipReadyEnvironmentHealthRequest,
) => Promise<unknown>;

type Target = {
  environment: string;
  scope: Omit<ShipReadyHealthRequest, 'artifactDigest'>;
  expectedArtifactDigest: string;
  required: readonly string[];
  provenance: Parameters<typeof collectShipReadyEvidence>[0]['provenance'];
  releaseEvidence: Parameters<typeof collectShipReadyEvidence>[0]['releaseEvidence'];
};

export type ShipReadyEnvironmentHealthInput = {
  targets: readonly Target[];
  healthReaders: Readonly<Record<string, ShipReadyEnvironmentHealthReader>>;
  now: () => number;
  maxObservationAgeMs: number;
};

/**
 * Collects each environment independently. An observation must carry the same
 * environment and deployment identity requested from that environment's reader.
 */
export async function collectShipReadyEnvironmentHealth(input: ShipReadyEnvironmentHealthInput) {
  // Capture the complete deployment roster before invoking any caller supplied reader.
  // A reader may run synchronously until its first await and mutate caller-owned inputs.
  const targets = input.targets.map((target) => {
    const environment = environmentName.parse(target.environment);
    return {
      environment,
      scope: structuredClone(target.scope),
      expectedArtifactDigest: target.expectedArtifactDigest,
      required: [...target.required],
      provenance: target.provenance === null ? null : structuredClone(target.provenance),
      releaseEvidence: structuredClone(target.releaseEvidence),
      reader: input.healthReaders[environment],
    };
  });
  const names = targets.map(({ environment }) => environment);
  if (new Set(names).size !== names.length) throw new Error('duplicate environment');

  const collected = await Promise.all(
    targets.map(async (target) => {
      const assessment = await collectShipReadyEvidence({
        scope: target.scope,
        expectedArtifactDigest: target.expectedArtifactDigest,
        required: target.required.length === 0 ? ['empty-roster-sentinel'] : target.required,
        provenance: target.provenance,
        releaseEvidence: target.releaseEvidence,
        now: input.now,
        maxObservationAgeMs: input.maxObservationAgeMs,
        healthReader: async (request) => {
          if (!target.reader) throw new Error('health reader unavailable');
          const response = await target.reader({ environment: target.environment, ...request });
          const candidate = environmentObservation.parse(response);
          if (candidate.environment !== target.environment) return null;
          const { environment: _environment, ...observation } = candidate;
          return observation;
        },
      });
      const normalized =
        target.required.length === 0 ? { ...assessment, releaseEvidence: [] } : assessment;
      return {
        environment: target.environment,
        scope: target.scope,
        artifactDigest: target.expectedArtifactDigest,
        assessment: normalized,
      };
    }),
  );

  const environments = collected.sort((left, right) =>
    left.environment < right.environment ? -1 : left.environment > right.environment ? 1 : 0,
  );
  const missingEvidence = environments.flatMap(({ environment, assessment }) =>
    assessment.releaseEvidence
      .filter(({ status }) => status === 'missing')
      .map(({ name }) => ({ environment, name })),
  );
  const unknown = environments.flatMap(({ environment, assessment }) => [
    ...(assessment.provenance === 'unknown' ? [{ environment, area: 'provenance' as const }] : []),
    ...(assessment.health.status === 'unknown' ? [{ environment, area: 'health' as const }] : []),
    ...assessment.releaseEvidence
      .filter(({ status }) => status === 'unknown')
      .map(({ name }) => ({ environment, area: 'releaseEvidence' as const, name })),
  ]);

  return { environments, missingEvidence, unknown };
}
