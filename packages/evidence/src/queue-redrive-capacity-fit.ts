type Rational = { n: bigint; d: bigint };
type QueueIdentity = { scope: string; name: string };
type Rate = { state: 'known'; numerator: number; denominator: number } | { state: 'missing' };

export interface QueueRedriveCapacityFitObservation {
  readonly code: 'fits' | 'projected-overflow' | 'already-full' | 'rate-missing';
  readonly sourceQueue: QueueIdentity;
  readonly destinationQueue: QueueIdentity;
  readonly backlogMessages: number;
  readonly replayRate?: string;
  readonly arrivalRate?: string;
  readonly serviceRate?: string;
  readonly replayDurationSeconds?: string;
  readonly projectedPeakMessages?: string;
  readonly capacityMessages: number;
  readonly assumptions: readonly string[];
  readonly evidenceLevel: 'model_inferred';
  readonly explanation: string;
}

type RecordValue = Record<string, unknown>;
const isRecord = (value: unknown): value is RecordValue =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

function fail(message: string): never {
  throw new Error(`Invalid queue redrive capacity fit input: ${message}`);
}
function exact(value: RecordValue, keys: readonly string[], label: string): void {
  if (Object.keys(value).length !== keys.length || keys.some((key) => !(key in value)))
    fail(`${label} contains missing or unexpected fields`);
}
function integer(value: unknown, label: string, minimum = 0): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < minimum)
    fail(`${label} must be a safe integer greater than or equal to ${minimum}`);
  return value;
}
function identity(value: unknown, label: string): QueueIdentity {
  if (!isRecord(value)) fail(`${label} must be an object`);
  exact(value, ['scope', 'name'], label);
  const scope = string(value.scope, `${label}.scope`);
  const name = string(value.name, `${label}.name`);
  return { scope, name };
}
function string(value: unknown, label: string): string {
  if (typeof value !== 'string' || !value.trim() || value.length > 512)
    fail(`${label} must be a non-empty string up to 512 characters`);
  return value.trim();
}
function parseRate(
  value: unknown,
  label: string,
  positive: boolean,
  tagged: false,
): Extract<Rate, { state: 'known' }>;
function parseRate(value: unknown, label: string, positive: boolean, tagged?: true): Rate;
function parseRate(value: unknown, label: string, positive: boolean, tagged = true): Rate {
  if (!isRecord(value)) fail(`${label} must be an object`);
  if (!tagged) {
    exact(value, ['numerator', 'denominator'], label);
    return {
      state: 'known',
      numerator: integer(value.numerator, `${label}.numerator`, positive ? 1 : 0),
      denominator: integer(value.denominator, `${label}.denominator`, 1),
    };
  }
  if (value.state === 'missing') {
    exact(value, ['state'], label);
    return { state: 'missing' };
  }
  exact(value, ['state', 'numerator', 'denominator'], label);
  if (value.state !== 'known') fail(`${label}.state must be known or missing`);
  const numerator = integer(value.numerator, `${label}.numerator`, positive ? 1 : 0);
  const denominator = integer(value.denominator, `${label}.denominator`, 1);
  return { state: 'known', numerator, denominator };
}
function gcd(a: bigint, b: bigint): bigint {
  while (b !== 0n) [a, b] = [b, a % b];
  return a;
}
function rational(n: bigint, d: bigint): Rational {
  if (d < 0n) return rational(-n, -d);
  const factor = gcd(n < 0n ? -n : n, d);
  return { n: n / factor, d: d / factor };
}
function add(a: Rational, b: Rational): Rational {
  return rational(a.n * b.d + b.n * a.d, a.d * b.d);
}
function subtract(a: Rational, b: Rational): Rational {
  return rational(a.n * b.d - b.n * a.d, a.d * b.d);
}
function multiply(a: Rational, b: Rational): Rational {
  return rational(a.n * b.n, a.d * b.d);
}
function compare(a: Rational, b: Rational): number {
  const delta = a.n * b.d - b.n * a.d;
  return delta < 0n ? -1 : delta > 0n ? 1 : 0;
}
function display(value: Rational): string {
  return value.d === 1n ? value.n.toString() : `${value.n}/${value.d}`;
}
function asRational(rate: Extract<Rate, { state: 'known' }>): Rational {
  return rational(BigInt(rate.numerator), BigInt(rate.denominator));
}

/** Projects a fixed caller-supplied dead-letter replay into a destination queue. */
export function reviewQueueRedriveCapacityFit(input: unknown): QueueRedriveCapacityFitObservation {
  if (!isRecord(input)) fail('input must be an object');
  exact(input, ['source', 'destination'], 'input');
  if (!isRecord(input.source) || !isRecord(input.destination))
    fail('source and destination are required');
  const source = input.source;
  const destination = input.destination;
  exact(source, ['queue', 'backlogMessages', 'replayRate'], 'source');
  exact(
    destination,
    ['queue', 'occupancyMessages', 'capacityMessages', 'arrivalRate', 'serviceRate'],
    'destination',
  );
  const sourceQueue = identity(source.queue, 'source.queue');
  const destinationQueue = identity(destination.queue, 'destination.queue');
  if (sourceQueue.scope !== destinationQueue.scope)
    fail('source and destination queue scopes do not match');
  const backlogMessages = integer(source.backlogMessages, 'source.backlogMessages');
  const replayRate = parseRate(source.replayRate, 'source.replayRate', true, false);
  const occupancy = integer(destination.occupancyMessages, 'destination.occupancyMessages');
  const capacity = integer(destination.capacityMessages, 'destination.capacityMessages');
  if (occupancy > capacity) fail('destination occupancy cannot exceed capacity');
  const arrivalRate = parseRate(destination.arrivalRate, 'destination.arrivalRate', false);
  const serviceRate = parseRate(destination.serviceRate, 'destination.serviceRate', false);
  const assumptions = [
    'All rates are caller-normalized messages per second and remain constant throughout replay.',
    'The full source backlog is replayed at the stated fixed rate; no broker behavior is observed.',
    'Destination occupancy changes linearly by replay plus arrivals minus service, with no batching or burst effects.',
  ];
  const common = {
    sourceQueue,
    destinationQueue,
    backlogMessages,
    replayRate: display(asRational(replayRate)),
    capacityMessages: capacity,
    assumptions,
    evidenceLevel: 'model_inferred' as const,
  };
  if (backlogMessages === 0) {
    const zeroReplay = {
      ...common,
      replayDurationSeconds: '0',
      projectedPeakMessages: display(rational(BigInt(occupancy), 1n)),
    };
    if (occupancy === capacity)
      return {
        ...zeroReplay,
        code: 'already-full',
        explanation: 'The destination starts at capacity; this is an existing full condition.',
      };
    return {
      ...zeroReplay,
      code: 'fits',
      explanation: 'The source backlog is empty, so replay adds no messages to the destination.',
    };
  }
  if (arrivalRate.state === 'missing' || serviceRate.state === 'missing')
    return {
      ...common,
      ...(arrivalRate.state === 'known' ? { arrivalRate: display(asRational(arrivalRate)) } : {}),
      ...(serviceRate.state === 'known' ? { serviceRate: display(asRational(serviceRate)) } : {}),
      code: 'rate-missing',
      explanation: 'Arrival and service rates are both required to project destination occupancy.',
    };
  const arrivals = asRational(arrivalRate);
  const service = asRational(serviceRate);
  const replay = asRational(replayRate);
  const duration = rational(BigInt(backlogMessages) * replay.d, replay.n);
  const end = add(
    rational(BigInt(occupancy), 1n),
    multiply(add(subtract(replay, service), arrivals), duration),
  );
  const peak =
    compare(end, rational(BigInt(occupancy), 1n)) > 0 ? end : rational(BigInt(occupancy), 1n);
  const projectedPeakMessages = display(peak);
  const resultBase = {
    ...common,
    arrivalRate: display(arrivals),
    serviceRate: display(service),
    replayDurationSeconds: display(duration),
    projectedPeakMessages,
  };
  if (occupancy === capacity)
    return {
      ...resultBase,
      code: 'already-full',
      explanation: 'The destination starts at capacity; this is an existing full condition.',
    };
  if (compare(peak, rational(BigInt(capacity), 1n)) > 0)
    return {
      ...resultBase,
      code: 'projected-overflow',
      explanation:
        'Under the stated constant-rate model, projected occupancy exceeds destination capacity during replay.',
    };
  return {
    ...resultBase,
    code: 'fits',
    explanation:
      'Under the stated constant-rate model, projected occupancy stays within destination capacity during replay.',
  };
}
