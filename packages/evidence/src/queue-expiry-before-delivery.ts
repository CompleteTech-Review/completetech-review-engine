export type TimeUnit = 'ns' | 'us' | 'ms' | 's' | 'm' | 'h' | 'd';

export type RetentionStart = 'enqueue' | 'first-delivery' | 'unknown';

export type ExpiryAction = 'prevents-delivery' | 'dead-letter' | 'log-only' | 'unknown';

export interface QueueIdentity {
  readonly scope: string;
  readonly name: string;
}

export interface SourceLocation {
  readonly file: string;
  readonly line?: number;
}

export interface QueueExpirySemantics {
  readonly retentionStartsAt: RetentionStart;
  readonly onExpiry: ExpiryAction;
}

export interface DurationValue {
  readonly value: number;
  readonly unit: TimeUnit;
}

export type RetentionSetting =
  | {
      readonly kind: 'finite';
      readonly duration: DurationValue;
      readonly location: SourceLocation;
    }
  | {
      readonly kind: 'unbounded';
      readonly location: SourceLocation;
    }
  | {
      readonly kind: 'unknown';
      readonly location?: SourceLocation;
    };

export type DeliveryDelaySetting =
  | {
      readonly kind: 'finite';
      readonly duration: DurationValue;
      readonly location: SourceLocation;
    }
  | {
      readonly kind: 'unknown';
      readonly location?: SourceLocation;
    };

export interface QueueExpiryBeforeDeliveryEntry {
  readonly queue: QueueIdentity;
  readonly revision: string;
  readonly semantics?: QueueExpirySemantics;
  readonly retention?: RetentionSetting;
  readonly deliveryDelay?: DeliveryDelaySetting;
}

export interface QueueExpiryBeforeDeliveryInput {
  readonly headSha: string;
  readonly queues: readonly QueueExpiryBeforeDeliveryEntry[];
}

export type NormalizedDuration =
  | { readonly kind: 'finite'; readonly nanoseconds: number; readonly exactNanoseconds: string }
  | { readonly kind: 'overflow'; readonly exactNanoseconds: string };

export type RemainingWindow =
  | { readonly kind: 'positive'; readonly nanoseconds: number; readonly exactNanoseconds: string }
  | { readonly kind: 'positive-overflow'; readonly exactNanoseconds: string }
  | {
      readonly kind: 'exhausted';
      readonly excessNanoseconds: number;
      readonly exactExcessNanoseconds: string;
    }
  | { readonly kind: 'exhausted-overflow'; readonly exactExcessNanoseconds: string }
  | { readonly kind: 'unbounded' }
  | { readonly kind: 'unknown' };

export type QueueExpiryBeforeDeliveryCode =
  | 'window-exhausted'
  | 'window-positive'
  | 'unsupported-expiry-semantics'
  | 'unbounded-retention'
  | 'unknown-duration'
  | 'incomplete-settings';

export interface QueueExpiryBeforeDeliveryObservation {
  readonly code: QueueExpiryBeforeDeliveryCode;
  readonly queue: QueueIdentity;
  readonly revision: string;
  readonly headSha: string;
  readonly evidenceLevel: 'model_inferred';
  readonly locations: {
    readonly retention?: SourceLocation;
    readonly deliveryDelay?: SourceLocation;
  };
  readonly semantics?: QueueExpirySemantics;
  readonly normalizedRetention?: NormalizedDuration;
  readonly normalizedDeliveryDelay?: NormalizedDuration;
  readonly remainingWindow: RemainingWindow;
  readonly inputs: {
    readonly retention?: RetentionSetting;
    readonly deliveryDelay?: DeliveryDelaySetting;
  };
  readonly explanation: string;
  readonly recommendation: string;
}

const MAX_ENTRIES = 1000;
const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER);

const UNIT_TO_NANOSECONDS: Record<TimeUnit, bigint> = {
  ns: 1n,
  us: 1_000n,
  ms: 1_000_000n,
  s: 1_000_000_000n,
  m: 60_000_000_000n,
  h: 3_600_000_000_000n,
  d: 86_400_000_000_000n,
};

const TIME_UNITS = new Set<TimeUnit>(Object.keys(UNIT_TO_NANOSECONDS) as TimeUnit[]);
const RETENTION_STARTS = new Set<RetentionStart>(['enqueue', 'first-delivery', 'unknown']);
const EXPIRY_ACTIONS = new Set<ExpiryAction>([
  'prevents-delivery',
  'dead-letter',
  'log-only',
  'unknown',
]);

const advice: Record<
  QueueExpiryBeforeDeliveryCode,
  { readonly explanation: string; readonly recommendation: string }
> = {
  'window-exhausted': {
    explanation:
      'Under the supplied enqueue-start and expiry-prevents-delivery semantics, the configured initial delivery delay consumes the entire configured retention period.',
    recommendation:
      'Shorten the initial delivery delay or lengthen the queue retention period so a positive delivery window remains.',
  },
  'window-positive': {
    explanation:
      'Under the supplied enqueue-start and expiry-prevents-delivery semantics, the configured retention period exceeds the configured initial delivery delay.',
    recommendation:
      'Confirm that the remaining configured window leaves enough time for scheduling, polling, and retries.',
  },
  'unsupported-expiry-semantics': {
    explanation:
      'The supplied semantics do not explicitly state both that retention starts on enqueue and that expiry prevents delivery, so the window is not evaluated.',
    recommendation:
      'Supply explicit enqueue-start and prevents-delivery semantics if this queue should be evaluated for expiry before initial delivery.',
  },
  'unbounded-retention': {
    explanation:
      'The queue declares unbounded retention, so a finite initial delivery delay cannot consume the retention period.',
    recommendation:
      'Confirm that unbounded retention is intentional for this queue scope and revision.',
  },
  'unknown-duration': {
    explanation:
      'The configured retention period or initial delivery delay is explicitly unknown, so the remaining delivery window cannot be computed.',
    recommendation:
      'Supply explicit finite durations (or unbounded retention) for this queue scope and revision.',
  },
  'incomplete-settings': {
    explanation:
      'One or more required queue settings (semantics, retention, or deliveryDelay) are missing, so the remaining delivery window cannot be evaluated.',
    recommendation:
      'Supply normalized semantics, retention, and deliveryDelay settings for this queue scope and revision.',
  },
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function fail(message: string): never {
  throw new Error(`Invalid queue expiry-before-delivery input: ${message}`);
}

function hasOnlyKeys(record: Record<string, unknown>, allowed: readonly string[]): boolean {
  const allowedSet = new Set(allowed);
  return Object.keys(record).every((key) => allowedSet.has(key));
}

function parseTrimmedString(value: unknown, maxLength: number, label: string): string {
  if (typeof value !== 'string') fail(`${label} must be a string`);
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > maxLength) {
    fail(`${label} must be a non-empty string up to ${maxLength} characters`);
  }
  return trimmed;
}

function parseNonNegativeSafeInt(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    fail(`${label} must be a non-negative safe integer`);
  }
  return value;
}

function parseQueueIdentity(value: unknown): QueueIdentity {
  if (!isRecord(value) || !hasOnlyKeys(value, ['scope', 'name'])) {
    fail('queue identity must contain only scope and name');
  }
  return {
    scope: parseTrimmedString(value.scope, 512, 'queue.scope'),
    name: parseTrimmedString(value.name, 512, 'queue.name'),
  };
}

function parseLocation(value: unknown): SourceLocation {
  if (!isRecord(value) || !hasOnlyKeys(value, ['file', 'line'])) {
    fail('location must contain only file and optional line');
  }
  const file = parseTrimmedString(value.file, 1024, 'location.file');
  if (value.line === undefined) return { file };
  if (typeof value.line !== 'number' || !Number.isSafeInteger(value.line) || value.line < 1) {
    fail('location.line must be a positive safe integer');
  }
  return { file, line: value.line };
}

function parseTimeUnit(value: unknown, label: string): TimeUnit {
  if (typeof value !== 'string' || !TIME_UNITS.has(value as TimeUnit)) {
    fail(`${label} must be one of ns, us, ms, s, m, h, d`);
  }
  return value as TimeUnit;
}

function parseDuration(value: unknown, label: string): DurationValue {
  if (!isRecord(value) || !hasOnlyKeys(value, ['value', 'unit'])) {
    fail(`${label} must contain only value and unit`);
  }
  return {
    value: parseNonNegativeSafeInt(value.value, `${label}.value`),
    unit: parseTimeUnit(value.unit, `${label}.unit`),
  };
}

function parseSemantics(value: unknown): QueueExpirySemantics {
  if (!isRecord(value) || !hasOnlyKeys(value, ['retentionStartsAt', 'onExpiry'])) {
    fail('semantics must contain only retentionStartsAt and onExpiry');
  }
  if (
    typeof value.retentionStartsAt !== 'string' ||
    !RETENTION_STARTS.has(value.retentionStartsAt as RetentionStart)
  ) {
    fail('semantics.retentionStartsAt must be an explicit supported value');
  }
  if (typeof value.onExpiry !== 'string' || !EXPIRY_ACTIONS.has(value.onExpiry as ExpiryAction)) {
    fail('semantics.onExpiry must be an explicit supported value');
  }
  return {
    retentionStartsAt: value.retentionStartsAt as RetentionStart,
    onExpiry: value.onExpiry as ExpiryAction,
  };
}

function parseRetention(value: unknown): RetentionSetting {
  if (!isRecord(value)) fail('retention must be an object');
  if (value.kind === 'finite') {
    if (!hasOnlyKeys(value, ['kind', 'duration', 'location'])) {
      fail('finite retention contains unexpected fields');
    }
    return {
      kind: 'finite',
      duration: parseDuration(value.duration, 'retention.duration'),
      location: parseLocation(value.location),
    };
  }
  if (value.kind === 'unbounded') {
    if (!hasOnlyKeys(value, ['kind', 'location'])) {
      fail('unbounded retention contains unexpected fields');
    }
    return {
      kind: 'unbounded',
      location: parseLocation(value.location),
    };
  }
  if (value.kind === 'unknown') {
    if (!hasOnlyKeys(value, ['kind', 'location'])) {
      fail('unknown retention contains unexpected fields');
    }
    return value.location === undefined
      ? { kind: 'unknown' }
      : { kind: 'unknown', location: parseLocation(value.location) };
  }
  return fail('retention.kind must be finite, unbounded, or unknown');
}

function parseDeliveryDelay(value: unknown): DeliveryDelaySetting {
  if (!isRecord(value)) fail('deliveryDelay must be an object');
  if (value.kind === 'finite') {
    if (!hasOnlyKeys(value, ['kind', 'duration', 'location'])) {
      fail('finite deliveryDelay contains unexpected fields');
    }
    return {
      kind: 'finite',
      duration: parseDuration(value.duration, 'deliveryDelay.duration'),
      location: parseLocation(value.location),
    };
  }
  if (value.kind === 'unknown') {
    if (!hasOnlyKeys(value, ['kind', 'location'])) {
      fail('unknown deliveryDelay contains unexpected fields');
    }
    return value.location === undefined
      ? { kind: 'unknown' }
      : { kind: 'unknown', location: parseLocation(value.location) };
  }
  return fail('deliveryDelay.kind must be finite or unknown');
}

function parseEntries(value: unknown): QueueExpiryBeforeDeliveryEntry[] {
  if (!Array.isArray(value) || value.length > MAX_ENTRIES) {
    fail(`queues must be an array with at most ${MAX_ENTRIES} entries`);
  }
  return value.map((item) => {
    if (
      !isRecord(item) ||
      !hasOnlyKeys(item, ['queue', 'revision', 'semantics', 'retention', 'deliveryDelay'])
    ) {
      fail('queues entry contains unexpected fields');
    }
    return {
      queue: parseQueueIdentity(item.queue),
      revision: parseTrimmedString(item.revision, 256, 'revision'),
      ...(item.semantics === undefined ? {} : { semantics: parseSemantics(item.semantics) }),
      ...(item.retention === undefined ? {} : { retention: parseRetention(item.retention) }),
      ...(item.deliveryDelay === undefined
        ? {}
        : { deliveryDelay: parseDeliveryDelay(item.deliveryDelay) }),
    };
  });
}

function identityKey(queue: QueueIdentity): string {
  return JSON.stringify([queue.scope, queue.name]);
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function toNanoseconds(duration: DurationValue): {
  readonly exact: bigint;
  readonly normalized: NormalizedDuration;
} {
  const exact = BigInt(duration.value) * UNIT_TO_NANOSECONDS[duration.unit];
  if (exact > MAX_SAFE) {
    return {
      exact,
      normalized: { kind: 'overflow', exactNanoseconds: exact.toString() },
    };
  }
  return {
    exact,
    normalized: {
      kind: 'finite',
      nanoseconds: Number(exact),
      exactNanoseconds: exact.toString(),
    },
  };
}

function pickLocations(entry: QueueExpiryBeforeDeliveryEntry): {
  readonly retention?: SourceLocation;
  readonly deliveryDelay?: SourceLocation;
} {
  return {
    ...(entry.retention?.location === undefined ? {} : { retention: entry.retention.location }),
    ...(entry.deliveryDelay?.location === undefined
      ? {}
      : { deliveryDelay: entry.deliveryDelay.location }),
  };
}

function pickInputs(entry: QueueExpiryBeforeDeliveryEntry): {
  readonly retention?: RetentionSetting;
  readonly deliveryDelay?: DeliveryDelaySetting;
} {
  return {
    ...(entry.retention === undefined ? {} : { retention: entry.retention }),
    ...(entry.deliveryDelay === undefined ? {} : { deliveryDelay: entry.deliveryDelay }),
  };
}

/**
 * Evaluate caller-normalized queue retention and initial delivery delay settings
 * offline for one reviewed head without calling any broker or inferring defaults.
 */
export function reviewQueueExpiryBeforeDelivery(input: unknown): {
  readonly observations: readonly QueueExpiryBeforeDeliveryObservation[];
} {
  if (!isRecord(input) || !hasOnlyKeys(input, ['headSha', 'queues'])) {
    fail('input must contain only headSha and queues');
  }
  if (typeof input.headSha !== 'string' || !/^[a-f0-9]{40}$/.test(input.headSha)) {
    fail('headSha must be a 40-character lowercase hexadecimal SHA');
  }
  const headSha = input.headSha;
  const queues = parseEntries(input.queues);

  const revisions = new Set(queues.map((item) => item.revision));
  if (revisions.size > 1) {
    throw new Error('Queue expiry-before-delivery review contains mixed revisions');
  }

  const seen = new Set<string>();
  for (const item of queues) {
    const key = identityKey(item.queue);
    if (seen.has(key)) {
      throw new Error('Duplicate queue expiry-before-delivery queue identity');
    }
    seen.add(key);
  }

  const observations: QueueExpiryBeforeDeliveryObservation[] = [];

  for (const entry of queues) {
    const base = {
      queue: entry.queue,
      revision: entry.revision,
      headSha,
      evidenceLevel: 'model_inferred' as const,
      locations: pickLocations(entry),
      ...(entry.semantics === undefined ? {} : { semantics: entry.semantics }),
      inputs: pickInputs(entry),
    };

    if (
      entry.semantics === undefined ||
      entry.retention === undefined ||
      entry.deliveryDelay === undefined
    ) {
      observations.push({
        code: 'incomplete-settings',
        ...base,
        remainingWindow: { kind: 'unknown' },
        ...advice['incomplete-settings'],
      });
      continue;
    }

    if (
      entry.semantics.retentionStartsAt !== 'enqueue' ||
      entry.semantics.onExpiry !== 'prevents-delivery'
    ) {
      observations.push({
        code: 'unsupported-expiry-semantics',
        ...base,
        remainingWindow: { kind: 'unknown' },
        ...advice['unsupported-expiry-semantics'],
      });
      continue;
    }

    if (entry.retention.kind === 'unbounded') {
      const normalizedDeliveryDelay =
        entry.deliveryDelay.kind === 'finite'
          ? toNanoseconds(entry.deliveryDelay.duration).normalized
          : undefined;
      observations.push({
        code: 'unbounded-retention',
        ...base,
        ...(normalizedDeliveryDelay === undefined ? {} : { normalizedDeliveryDelay }),
        remainingWindow: { kind: 'unbounded' },
        ...advice['unbounded-retention'],
      });
      continue;
    }

    if (entry.retention.kind === 'unknown' || entry.deliveryDelay.kind === 'unknown') {
      const normalizedRetention =
        entry.retention.kind === 'finite'
          ? toNanoseconds(entry.retention.duration).normalized
          : undefined;
      const normalizedDeliveryDelay =
        entry.deliveryDelay.kind === 'finite'
          ? toNanoseconds(entry.deliveryDelay.duration).normalized
          : undefined;
      observations.push({
        code: 'unknown-duration',
        ...base,
        ...(normalizedRetention === undefined ? {} : { normalizedRetention }),
        ...(normalizedDeliveryDelay === undefined ? {} : { normalizedDeliveryDelay }),
        remainingWindow: { kind: 'unknown' },
        ...advice['unknown-duration'],
      });
      continue;
    }

    const retention = toNanoseconds(entry.retention.duration);
    const delay = toNanoseconds(entry.deliveryDelay.duration);
    const remaining = retention.exact - delay.exact;

    if (remaining > 0n) {
      observations.push({
        code: 'window-positive',
        ...base,
        normalizedRetention: retention.normalized,
        normalizedDeliveryDelay: delay.normalized,
        remainingWindow:
          remaining > MAX_SAFE
            ? { kind: 'positive-overflow', exactNanoseconds: remaining.toString() }
            : {
                kind: 'positive',
                nanoseconds: Number(remaining),
                exactNanoseconds: remaining.toString(),
              },
        ...advice['window-positive'],
      });
      continue;
    }

    const excess = -remaining;
    observations.push({
      code: 'window-exhausted',
      ...base,
      normalizedRetention: retention.normalized,
      normalizedDeliveryDelay: delay.normalized,
      remainingWindow:
        excess > MAX_SAFE
          ? { kind: 'exhausted-overflow', exactExcessNanoseconds: excess.toString() }
          : {
              kind: 'exhausted',
              excessNanoseconds: Number(excess),
              exactExcessNanoseconds: excess.toString(),
            },
      ...advice['window-exhausted'],
    });
  }

  observations.sort(
    (a, b) =>
      compareStrings(a.queue.scope, b.queue.scope) ||
      compareStrings(a.queue.name, b.queue.name) ||
      compareStrings(a.code, b.code),
  );

  return { observations };
}
