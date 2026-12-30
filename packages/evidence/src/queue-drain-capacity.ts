export interface QueueDrainIdentity {
  readonly scope: string;
  readonly name: string;
}

export interface QueueDrainLocation {
  readonly file: string;
  readonly line?: number;
}

export interface QueueDrainObjective {
  readonly queue: QueueDrainIdentity;
  readonly environment: string;
  readonly window: string;
  readonly location: QueueDrainLocation;
  readonly maxDrain: { readonly value: number; readonly unit: string };
}

export type QueueDrainRate =
  | { readonly kind: 'known'; readonly value: number; readonly unit: string }
  | { readonly kind: 'unknown' };

export interface QueueDrainObservation {
  readonly queue: QueueDrainIdentity;
  readonly environment: string;
  readonly window: string;
  readonly location: QueueDrainLocation;
  readonly backlog: { readonly value: number; readonly unit: string };
  readonly arrivals: QueueDrainRate;
  readonly completions: QueueDrainRate;
}

export type QueueDrainFindingCode =
  'observation-missing' | 'unknown-rate' | 'nonpositive-throughput' | 'projected-miss';

export interface QueueDrainFinding {
  readonly code: QueueDrainFindingCode;
  readonly queue: QueueDrainIdentity;
  readonly environment: string;
  readonly window: string;
  readonly objectiveLocation: QueueDrainLocation;
  readonly observationLocation?: QueueDrainLocation;
  readonly requiredTime?: { readonly value: number; readonly unit: string };
  readonly inputs: {
    readonly maxDrain: QueueDrainObjective['maxDrain'];
    readonly backlog?: QueueDrainObservation['backlog'];
    readonly arrivals?: QueueDrainRate;
    readonly completions?: QueueDrainRate;
  };
  readonly evidenceLevel: 'model_inferred';
}

export interface QueueDrainAssessment {
  readonly findings: readonly QueueDrainFinding[];
}

const MAX_ENTRIES = 1000;
const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER);

function invalid(message: string): never {
  throw new Error(`Invalid queue drain capacity input: ${message}`);
}

function record(value: unknown, label: string): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value))
    invalid(`${label} must be an object`);
  return value as Record<string, unknown>;
}

function string(value: unknown, label: string): string {
  if (typeof value !== 'string' || value.trim() === '' || value.trim().length > 512)
    invalid(`${label} must be a non-empty string up to 512 characters`);
  return value.trim();
}

function safeNonnegative(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0)
    invalid(`${label} must be a non-negative safe integer`);
  return value;
}

function parseLocation(value: unknown): QueueDrainLocation {
  const loc = record(value, 'location');
  const file = string(loc.file, 'location.file');
  if (loc.line === undefined) return { file };
  const line = safeNonnegative(loc.line, 'location.line');
  if (line === 0) invalid('location.line must be positive');
  return { file, line };
}

function parseQueue(value: unknown): QueueDrainIdentity {
  const queue = record(value, 'queue');
  return { scope: string(queue.scope, 'queue.scope'), name: string(queue.name, 'queue.name') };
}

function parseQuantity(value: unknown, label: string): { value: number; unit: string } {
  const quantity = record(value, label);
  return {
    value: safeNonnegative(quantity.value, `${label}.value`),
    unit: string(quantity.unit, `${label}.unit`),
  };
}

function parseRate(value: unknown, label: string): QueueDrainRate {
  const rate = record(value, label);
  if (rate.kind === 'unknown') return { kind: 'unknown' };
  if (rate.kind !== 'known') invalid(`${label}.kind must be known or unknown`);
  return {
    kind: 'known',
    value: safeNonnegative(rate.value, `${label}.value`),
    unit: string(rate.unit, `${label}.unit`),
  };
}

function parseObjective(value: unknown): QueueDrainObjective {
  const objective = record(value, 'objective');
  return {
    queue: parseQueue(objective.queue),
    environment: string(objective.environment, 'objective.environment'),
    window: string(objective.window, 'objective.window'),
    location: parseLocation(objective.location),
    maxDrain: parseQuantity(objective.maxDrain, 'objective.maxDrain'),
  };
}

function parseObservation(value: unknown): QueueDrainObservation {
  const observation = record(value, 'observation');
  return {
    queue: parseQueue(observation.queue),
    environment: string(observation.environment, 'observation.environment'),
    window: string(observation.window, 'observation.window'),
    location: parseLocation(observation.location),
    backlog: parseQuantity(observation.backlog, 'observation.backlog'),
    arrivals: parseRate(observation.arrivals, 'observation.arrivals'),
    completions: parseRate(observation.completions, 'observation.completions'),
  };
}

function identity(queue: QueueDrainIdentity): string {
  return `${queue.scope}\u0000${queue.name}`;
}

export function assessQueueDrainCapacity(input: {
  readonly objectives: readonly unknown[];
  readonly observations: readonly unknown[];
}): QueueDrainAssessment {
  if (!Array.isArray(input.objectives) || !Array.isArray(input.observations))
    invalid('objectives and observations must be arrays');
  if (input.objectives.length > MAX_ENTRIES || input.observations.length > MAX_ENTRIES)
    invalid(`arrays must contain at most ${MAX_ENTRIES} entries`);

  const objectives = input.objectives.map(parseObjective);
  const observations = input.observations.map(parseObservation);
  const objectiveKeys = new Set<string>();
  const observationKeys = new Set<string>();
  for (const objective of objectives) {
    const key = identity(objective.queue);
    if (objectiveKeys.has(key)) invalid('duplicate objective queue identity');
    objectiveKeys.add(key);
  }
  for (const observation of observations) {
    const key = identity(observation.queue);
    if (observationKeys.has(key)) invalid('duplicate observation queue identity');
    observationKeys.add(key);
  }

  const byQueue = new Map(
    observations.map((observation) => [identity(observation.queue), observation]),
  );
  const findings: QueueDrainFinding[] = [];
  for (const objective of objectives) {
    const observation = byQueue.get(identity(objective.queue));
    const base = {
      queue: objective.queue,
      environment: objective.environment,
      window: objective.window,
      objectiveLocation: objective.location,
      inputs: {
        maxDrain: objective.maxDrain,
        ...(observation
          ? {
              backlog: observation.backlog,
              arrivals: observation.arrivals,
              completions: observation.completions,
            }
          : {}),
      },
      evidenceLevel: 'model_inferred' as const,
    };
    if (
      !observation ||
      observation.environment !== objective.environment ||
      observation.window !== objective.window
    ) {
      findings.push({ code: 'observation-missing', ...base });
      continue;
    }
    const shared = { ...base, observationLocation: observation.location };
    if (observation.backlog.value === 0) continue;
    if (observation.arrivals.kind === 'unknown' || observation.completions.kind === 'unknown') {
      findings.push({ code: 'unknown-rate', ...shared });
      continue;
    }
    const expectedRateUnit = `${observation.backlog.unit}/${objective.maxDrain.unit}`;
    if (
      observation.arrivals.unit !== expectedRateUnit ||
      observation.completions.unit !== expectedRateUnit
    ) {
      findings.push({ code: 'observation-missing', ...shared });
      continue;
    }
    if (observation.completions.value <= observation.arrivals.value) {
      findings.push({ code: 'nonpositive-throughput', ...shared });
      continue;
    }
    const numerator = BigInt(observation.backlog.value);
    const net = BigInt(observation.completions.value) - BigInt(observation.arrivals.value);
    const required = (numerator + net - 1n) / net;
    if (required > MAX_SAFE) invalid('required drain time exceeds safe integer arithmetic');
    const requiredTime = { value: Number(required), unit: objective.maxDrain.unit };
    if (required > BigInt(objective.maxDrain.value))
      findings.push({ code: 'projected-miss', ...shared, requiredTime });
  }
  return { findings };
}
