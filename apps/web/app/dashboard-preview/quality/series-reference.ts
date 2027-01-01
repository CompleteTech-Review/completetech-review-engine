// Shared fictional observations keep alert links bound to the same complete identity
// rendered by the per-agent series preview.
export type SeriesObservation = {
  readonly asOf: string;
  readonly agentId: string;
  readonly preset: string | null;
  readonly provider: string | null;
  readonly model: string | null;
  readonly modelRevision: string | null;
  readonly findings: number;
  readonly accepted: number;
  readonly rejected: number;
  readonly undetermined: number;
  readonly precision: number | null;
};

export const seriesObservations: readonly SeriesObservation[] = [
  {
    asOf: '2026-01-01T00:00:00Z',
    agentId: 'security',
    preset: 'default',
    provider: 'example-provider',
    model: 'example-model',
    modelRevision: 'v1',
    findings: 12,
    accepted: 8,
    rejected: 2,
    undetermined: 2,
    precision: 0.8,
  },
  {
    asOf: '2026-02-01T00:00:00Z',
    agentId: 'security',
    preset: 'default',
    provider: 'example-provider',
    model: 'example-model',
    modelRevision: 'v1',
    findings: 12,
    accepted: 5,
    rejected: 5,
    undetermined: 2,
    precision: 0.5,
  },
  {
    asOf: '2026-02-01T00:00:00Z',
    agentId: 'security',
    preset: 'default',
    provider: 'example-provider',
    model: 'example-model-plus',
    modelRevision: 'v1',
    findings: 10,
    accepted: 6,
    rejected: 2,
    undetermined: 2,
    precision: 0.75,
  },
  {
    asOf: '2026-01-01T00:00:00Z',
    agentId: 'quality',
    preset: 'thorough',
    provider: 'example-provider',
    model: 'example-model',
    modelRevision: 'v2',
    findings: 10,
    accepted: 9,
    rejected: 1,
    undetermined: 0,
    precision: 0.9,
  },
  {
    asOf: '2026-02-01T00:00:00Z',
    agentId: 'quality',
    preset: 'thorough',
    provider: 'example-provider',
    model: 'example-model',
    modelRevision: 'v2',
    findings: 10,
    accepted: 7,
    rejected: 3,
    undetermined: 0,
    precision: 0.7,
  },
];

type SeriesIdentity = Pick<
  SeriesObservation,
  'agentId' | 'preset' | 'provider' | 'model' | 'modelRevision' | 'asOf'
>;

export function hasCompleteSeriesIdentity(point: SeriesIdentity): boolean {
  return (
    point.preset !== null &&
    point.provider !== null &&
    point.model !== null &&
    point.modelRevision !== null
  );
}

export function seriesIdentityKey(point: SeriesIdentity): string {
  return JSON.stringify([
    point.agentId,
    point.preset,
    point.provider,
    point.model,
    point.modelRevision,
    point.asOf,
  ]);
}

export function agentObservationId(point: SeriesIdentity): string {
  return `agent-observation-${encodeURIComponent(seriesIdentityKey(point))}`;
}

export function uniqueSeriesObservation(
  observations: readonly SeriesObservation[],
  identity: SeriesIdentity,
): SeriesObservation | undefined {
  if (!hasCompleteSeriesIdentity(identity)) return undefined;
  const matches = observations.filter(
    (observation) => seriesIdentityKey(observation) === seriesIdentityKey(identity),
  );
  return matches.length === 1 ? matches[0] : undefined;
}

export function hasMatchingSeriesEvidence(
  left: SeriesObservation,
  right: SeriesObservation,
): boolean {
  return (
    left.findings === right.findings &&
    left.accepted === right.accepted &&
    left.rejected === right.rejected &&
    left.undetermined === right.undetermined &&
    left.precision === right.precision
  );
}

export function uniqueMatchingSeriesObservation(
  observations: readonly SeriesObservation[],
  candidate: SeriesObservation,
): SeriesObservation | undefined {
  const match = uniqueSeriesObservation(observations, candidate);
  if (!match || !hasMatchingSeriesEvidence(match, candidate)) return undefined;
  return match;
}
