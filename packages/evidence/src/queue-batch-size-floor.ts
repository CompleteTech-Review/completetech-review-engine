type Source = {
  readonly revision: string;
  readonly file: string;
  readonly line?: number;
};

type Unsupported =
  'timer-flush' | 'shared-capacity' | 'other-acknowledgement' | 'incomplete-settings';

type Assessment = Source &
  (
    | { readonly status: Unsupported }
    | {
        readonly status: 'fits' | 'impossible';
        readonly perConsumerPrefetch: number;
        readonly availableInFlightSlots: number;
        readonly minimumBatchSize: number;
        readonly cap: number;
        readonly limitingBound: 'prefetch' | 'in-flight-slots' | 'both';
      }
  );

type Consumer = {
  readonly queue: { readonly scope: string; readonly name: string };
  readonly consumer: string;
};

const explanations = {
  'newly-impossible':
    'The minimum batch fit the previous cap and now exceeds the simultaneous delivery cap.',
  'already-impossible':
    'The minimum batch exceeds the simultaneous delivery cap in both revisions.',
  repaired: 'The minimum batch now fits within the simultaneous delivery cap.',
  fits: 'The minimum batch fits within the simultaneous delivery cap in both revisions.',
  'baseline-unverified': 'The previous policy cannot establish whether batch feasibility changed.',
  'timer-flush': 'A timer may dispatch a partial batch before the minimum is reached.',
  'shared-capacity':
    'Shared capacity does not establish a dedicated in-flight slot count for this consumer.',
  'other-acknowledgement': 'Deliveries may be acknowledged before a full batch forms.',
  'incomplete-settings':
    'The supplied settings do not establish all required bounds and batch semantics.',
};

export interface QueueBatchSizeFloorObservation extends Consumer {
  readonly code: keyof typeof explanations;
  readonly evidenceLevel: 'model_inferred';
  readonly before: Assessment;
  readonly after: Assessment;
  readonly explanation: string;
}

const MAX_ENTRIES = 1_000;
const POLICY_KEYS = [
  'queue',
  'consumer',
  'revision',
  'location',
  'perConsumerPrefetch',
  'availableInFlightSlots',
  'minimumBatchSize',
  'partialFlush',
  'acknowledgement',
];

function fail(message: string): never {
  throw new Error(`Invalid queue batch size floor input: ${message}`);
}

function record(value: unknown, keys: readonly string[], label: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    fail(`${label} must be an object`);
  if (Object.keys(value).some((key) => !keys.includes(key)))
    fail(`${label} contains unexpected fields`);
  // Only use caller-supplied own fields, including for the policy switches.
  return { ...value };
}

function parseString(value: unknown, maximum: number, label: string): string {
  if (typeof value !== 'string' || !value.trim() || value.length > maximum) {
    fail(`${label} must be a non-empty string up to ${maximum} characters`);
  }
  return value.trim();
}

function count(value: unknown, minimum: number, label: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < minimum) {
    fail(`${label} must be a safe integer of at least ${minimum}`);
  }
  return value;
}

function assess(policy: Record<string, unknown>, source: Source, label: string): Assessment {
  const {
    perConsumerPrefetch,
    availableInFlightSlots,
    minimumBatchSize,
    partialFlush,
    acknowledgement,
  } = policy;
  if (perConsumerPrefetch !== undefined)
    count(perConsumerPrefetch, 0, `${label}.perConsumerPrefetch`);
  if (
    availableInFlightSlots !== undefined &&
    availableInFlightSlots !== 'shared' &&
    availableInFlightSlots !== 'unknown'
  ) {
    count(availableInFlightSlots, 0, `${label}.availableInFlightSlots`);
  }
  if (minimumBatchSize !== undefined) count(minimumBatchSize, 1, `${label}.minimumBatchSize`);
  if (
    partialFlush !== undefined &&
    partialFlush !== 'disabled' &&
    partialFlush !== 'timer' &&
    partialFlush !== 'unknown'
  ) {
    fail(`${label}.partialFlush is unsupported`);
  }
  if (
    acknowledgement !== undefined &&
    acknowledgement !== 'after-batch' &&
    acknowledgement !== 'before-batch' &&
    acknowledgement !== 'other' &&
    acknowledgement !== 'unknown'
  ) {
    fail(`${label}.acknowledgement is unsupported`);
  }

  if (partialFlush === 'timer') return { ...source, status: 'timer-flush' };
  if (availableInFlightSlots === 'shared') return { ...source, status: 'shared-capacity' };
  if (acknowledgement === 'before-batch' || acknowledgement === 'other') {
    return { ...source, status: 'other-acknowledgement' };
  }
  if (
    partialFlush !== 'disabled' ||
    acknowledgement !== 'after-batch' ||
    typeof perConsumerPrefetch !== 'number' ||
    typeof availableInFlightSlots !== 'number' ||
    typeof minimumBatchSize !== 'number'
  ) {
    return { ...source, status: 'incomplete-settings' };
  }

  const cap = Math.min(perConsumerPrefetch, availableInFlightSlots);
  return {
    ...source,
    status: minimumBatchSize > cap ? 'impossible' : 'fits',
    perConsumerPrefetch,
    availableInFlightSlots,
    minimumBatchSize,
    cap,
    limitingBound:
      perConsumerPrefetch === availableInFlightSlots
        ? 'both'
        : cap === perConsumerPrefetch
          ? 'prefetch'
          : 'in-flight-slots',
  };
}

function parseSnapshot(value: unknown, side: string) {
  if (!Array.isArray(value) || value.length > MAX_ENTRIES) {
    fail(`${side} must be an array with at most ${MAX_ENTRIES} entries`);
  }
  const policies = new Map<string, Consumer & { assessment: Assessment }>();
  let revision: string | undefined;
  for (const [index, entry] of value.entries()) {
    const label = `${side}[${index}]`;
    const policy = record(entry, POLICY_KEYS, label);
    const identity = record(policy.queue, ['scope', 'name'], `${label}.queue`);
    const queue = {
      scope: parseString(identity.scope, 512, `${label}.queue.scope`),
      name: parseString(identity.name, 512, `${label}.queue.name`),
    };
    const consumer = parseString(policy.consumer, 512, `${label}.consumer`);
    const key = JSON.stringify([queue.scope, queue.name, consumer]);
    if (policies.has(key)) fail(`Duplicate consumer policy identity in ${side}`);
    const current = parseString(policy.revision, 256, `${label}.revision`);
    if (revision !== undefined && revision !== current) fail(`${side} contains mixed revisions`);
    revision = current;
    const location = record(policy.location, ['file', 'line'], `${label}.location`);
    const source = {
      revision,
      file: parseString(location.file, 1_024, `${label}.location.file`),
      ...(location.line === undefined
        ? {}
        : { line: count(location.line, 1, `${label}.location.line`) }),
    };
    policies.set(key, { queue, consumer, assessment: assess(policy, source, label) });
  }
  return policies;
}

function compare(
  before: Assessment['status'],
  after: Assessment['status'],
): QueueBatchSizeFloorObservation['code'] {
  if (after !== 'fits' && after !== 'impossible') return after;
  if (before !== 'fits' && before !== 'impossible') return 'baseline-unverified';
  if (after === 'fits') return before === 'fits' ? 'fits' : 'repaired';
  return before === 'fits' ? 'newly-impossible' : 'already-impossible';
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Compare explicit simultaneous delivery bounds for consumers retained across revisions. */
export function reviewQueueBatchSizeFloor(input: unknown): {
  readonly observations: readonly QueueBatchSizeFloorObservation[];
} {
  const snapshots = record(input, ['before', 'after'], 'input');
  const baseline = parseSnapshot(snapshots.before, 'before');
  const current = parseSnapshot(snapshots.after, 'after');
  const observations: QueueBatchSizeFloorObservation[] = [];
  for (const [key, { queue, consumer, assessment: after }] of current) {
    const before = baseline.get(key)?.assessment;
    if (!before) continue;
    const code = compare(before.status, after.status);
    observations.push({
      queue,
      consumer,
      before,
      after,
      code,
      evidenceLevel: 'model_inferred',
      explanation: explanations[code],
    });
  }
  observations.sort(
    (a, b) =>
      compareStrings(a.queue.scope, b.queue.scope) ||
      compareStrings(a.queue.name, b.queue.name) ||
      compareStrings(a.consumer, b.consumer),
  );
  return { observations };
}
