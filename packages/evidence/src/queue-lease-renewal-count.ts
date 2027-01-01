export interface QueueLeaseRenewalCountObservation {
  readonly code: 'within-lease-coverage' | 'configured-coverage-loss' | 'boundary-unresolved';
  readonly queue: { readonly scope: string; readonly name: string };
  readonly consumer: string;
  readonly revision: string;
  readonly file: string;
  readonly line?: number;
  readonly evidenceLevel: 'model_inferred';
  readonly initialVisibilityMilliseconds: string;
  readonly renewalIntervalMilliseconds: string;
  readonly replacementVisibilityMilliseconds: string;
  readonly maximumSuccessfulRenewals: string;
  readonly successfulRenewals: string;
  readonly workHorizonMilliseconds: string;
  readonly configuredCoverageMilliseconds?: string;
  readonly newlyLostCoverageMilliseconds?: string;
  readonly explanation: string;
}

type RecordValue = Record<string, unknown>;
const MAX_ENTRIES = 1_000;

function isRecord(value: unknown): value is RecordValue {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function fail(message: string): never {
  throw new Error(`Invalid queue lease renewal count input: ${message}`);
}

function exactKeys(value: RecordValue, keys: readonly string[], label: string): void {
  if (Object.keys(value).length !== keys.length || keys.some((key) => !(key in value))) {
    fail(`${label} contains missing or unexpected fields`);
  }
}

function parseString(value: unknown, label: string, maximum: number): string {
  if (typeof value !== 'string' || !value.trim() || value.length > maximum) {
    fail(`${label} must be a non-empty string up to ${maximum} characters`);
  }
  return value.trim();
}

function parseInteger(value: unknown, label: string, minimum = 0): bigint {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < minimum) {
    fail(`${label} must be a safe integer greater than or equal to ${minimum}`);
  }
  return BigInt(value);
}

function parseLocation(value: unknown, label: string): { file: string; line?: number } {
  if (!isRecord(value) || Object.keys(value).some((key) => key !== 'file' && key !== 'line')) {
    fail(`${label} must contain a file and optional line`);
  }
  if (!('file' in value)) fail(`${label}.file is required`);
  const file = parseString(value.file, `${label}.file`, 1_024);
  if (value.line === undefined) return { file };
  const line = parseInteger(value.line, `${label}.line`, 1);
  return { file, line: Number(line) };
}

/** Compare an explicit processing horizon with the lease coverage implied by a finite renewal schedule. */
export function reviewQueueLeaseRenewalCount(input: unknown): {
  readonly observations: readonly QueueLeaseRenewalCountObservation[];
} {
  if (!isRecord(input)) fail('input must be an object');
  exactKeys(input, ['queue', 'consumers'], 'input');
  if (!isRecord(input.queue)) fail('queue must be an object');
  exactKeys(input.queue, ['scope', 'name', 'revision', 'location'], 'queue');
  const queue = {
    scope: parseString(input.queue.scope, 'queue.scope', 512),
    name: parseString(input.queue.name, 'queue.name', 512),
  };
  const revision = parseString(input.queue.revision, 'queue.revision', 256);
  const queueLocation = parseLocation(input.queue.location, 'queue.location');
  if (!Array.isArray(input.consumers) || input.consumers.length > MAX_ENTRIES) {
    fail(`consumers must be an array with at most ${MAX_ENTRIES} entries`);
  }

  const seen = new Set<string>();
  const observations = input.consumers.map((entry, index): QueueLeaseRenewalCountObservation => {
    const label = `consumers[${index}]`;
    if (!isRecord(entry)) fail(`${label} must be an object`);
    exactKeys(
      entry,
      [
        'scope',
        'name',
        'revision',
        'location',
        'initialVisibilityMilliseconds',
        'renewalIntervalMilliseconds',
        'replacementVisibilityMilliseconds',
        'maximumSuccessfulRenewals',
        'workHorizonMilliseconds',
        'expirationBoundary',
      ],
      label,
    );
    const scope = parseString(entry.scope, `${label}.scope`, 512);
    if (scope !== queue.scope) fail(`${label} scope does not match queue scope`);
    const consumer = parseString(entry.name, `${label}.name`, 512);
    const consumerRevision = parseString(entry.revision, `${label}.revision`, 256);
    if (consumerRevision !== revision) fail(`${label} revision does not match queue revision`);
    const key = JSON.stringify([scope, consumer, consumerRevision]);
    if (seen.has(key)) fail('Duplicate consumer policy identity');
    seen.add(key);
    const location = parseLocation(entry.location, `${label}.location`);
    const initial = parseInteger(
      entry.initialVisibilityMilliseconds,
      `${label}.initialVisibilityMilliseconds`,
    );
    const interval = parseInteger(
      entry.renewalIntervalMilliseconds,
      `${label}.renewalIntervalMilliseconds`,
      1,
    );
    const replacement = parseInteger(
      entry.replacementVisibilityMilliseconds,
      `${label}.replacementVisibilityMilliseconds`,
    );
    const maximum = parseInteger(
      entry.maximumSuccessfulRenewals,
      `${label}.maximumSuccessfulRenewals`,
    );
    const horizon = parseInteger(entry.workHorizonMilliseconds, `${label}.workHorizonMilliseconds`);
    const boundary = entry.expirationBoundary;
    if (boundary !== 'covered' && boundary !== 'expired' && boundary !== 'unknown') {
      fail(`${label}.expirationBoundary must be covered, expired, or unknown`);
    }

    let renewalCount = 0n;
    let unresolved = false;
    if (maximum > 0n) {
      const firstTie = interval === initial;
      if (firstTie && boundary === 'unknown') unresolved = true;
      const firstAllowed = interval < initial || (firstTie && boundary === 'covered');
      if (firstAllowed) {
        const scheduleLimit = interval <= replacement ? maximum : 1n;
        if (maximum > 1n && interval === replacement && boundary === 'unknown') {
          unresolved = true;
        }
        const horizonTie = horizon % interval === 0n;
        if (horizonTie && boundary === 'unknown' && horizon / interval <= scheduleLimit) {
          unresolved = true;
        }
        let byHorizon = horizon / interval;
        if (horizonTie && boundary === 'expired') byHorizon -= 1n;
        if (byHorizon < 0n) byHorizon = 0n;
        renewalCount = minimum(scheduleLimit, byHorizon);
      }
    }
    const lastRenewalAt = renewalCount * interval;
    const renewedCoverage = renewalCount === 0n ? initial : lastRenewalAt + replacement;
    const coverage = renewedCoverage > initial ? renewedCoverage : initial;
    if (horizon === coverage && boundary === 'unknown') unresolved = true;

    const common = {
      queue,
      consumer,
      revision,
      file: location.file || queueLocation.file,
      ...(location.line === undefined ? {} : { line: location.line }),
      evidenceLevel: 'model_inferred' as const,
      initialVisibilityMilliseconds: initial.toString(),
      renewalIntervalMilliseconds: interval.toString(),
      replacementVisibilityMilliseconds: replacement.toString(),
      maximumSuccessfulRenewals: maximum.toString(),
      successfulRenewals: renewalCount.toString(),
      workHorizonMilliseconds: horizon.toString(),
    };
    if (unresolved) {
      return {
        ...common,
        code: 'boundary-unresolved',
        explanation:
          'The declared schedule reaches a simultaneous lease expiration boundary, but the caller did not specify whether that boundary is covered; configured coverage is inconclusive.',
      };
    }
    const lost = horizon > coverage ? horizon - coverage : 0n;
    const endsAtExpiredBoundary = horizon === coverage && boundary === 'expired';
    return {
      ...common,
      code:
        lost > 0n || endsAtExpiredBoundary ? 'configured-coverage-loss' : 'within-lease-coverage',
      configuredCoverageMilliseconds: coverage.toString(),
      newlyLostCoverageMilliseconds: lost.toString(),
      explanation:
        lost > 0n
          ? 'The declared processing horizon exceeds lease coverage under the supplied renewal schedule by this amount; this is configured coverage loss, not a prediction of redelivery.'
          : 'The declared processing horizon fits within lease coverage under the supplied renewal schedule.',
    };
  });
  return { observations };
}

function minimum(left: bigint, right: bigint): bigint {
  return left < right ? left : right;
}
