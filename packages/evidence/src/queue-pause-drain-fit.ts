import { reviewQueueRetentionDrainFit } from './queue-retention-drain-fit.js';

export interface QueuePauseDrainFitObservation {
  readonly code:
    | 'empty-queue'
    | 'age-unknown'
    | 'capacity-missing'
    | 'already-expired'
    | 'within-retention'
    | 'projected-shortfall';
  readonly baselineCode: string;
  readonly queue: { readonly scope: string; readonly name: string };
  readonly revision: string;
  readonly evidenceLevel: 'model_inferred';
  readonly pauseMilliseconds: number;
  readonly arrivalRateMessagesPerSecond: number;
  readonly postResumeServiceRateMessagesPerSecond: number;
  readonly arrivalsDuringPauseMessages?: string;
  readonly backlogAfterPauseMessages?: string;
  readonly projectedDrainMilliseconds?: string;
  readonly remainingLifetimeMilliseconds?: string;
  readonly shortfallMilliseconds?: string;
  readonly pauseIntroducedShortfallMilliseconds?: string;
  readonly explanation: string;
}

type RecordValue = Record<string, unknown>;

function isRecord(value: unknown): value is RecordValue {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function fail(message: string): never {
  throw new Error(`Invalid queue pause drain fit input: ${message}`);
}

function exactKeys(value: RecordValue, keys: readonly string[], label: string): void {
  if (Object.keys(value).length !== keys.length || keys.some((key) => !(key in value))) {
    fail(`${label} contains missing or unexpected fields`);
  }
}

function parseRate(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    fail(`${label} must be a safe nonnegative integer`);
  }
  return value;
}

/** Compare the immediate drain baseline with caller-declared pause and resumed rates. */
export function reviewQueuePauseDrainFit(input: unknown): QueuePauseDrainFitObservation {
  if (!isRecord(input)) fail('input must be an object');
  exactKeys(input, ['snapshot', 'capacity', 'pause'], 'input');
  if (!isRecord(input.snapshot) || !isRecord(input.capacity) || !isRecord(input.pause)) {
    fail('snapshot, capacity and pause must be objects');
  }
  const pause = input.pause;
  exactKeys(
    pause,
    [
      'queue',
      'revision',
      'durationMilliseconds',
      'arrivalRateMessagesPerSecond',
      'postResumeServiceRateMessagesPerSecond',
    ],
    'pause',
  );
  if (!isRecord(pause.queue) || !isRecord(input.snapshot.queue)) fail('queue must be an object');
  const queue = pause.queue;
  if (
    queue.scope !== input.snapshot.queue.scope ||
    queue.name !== input.snapshot.queue.name ||
    queue.scope !== (input.capacity.queue as RecordValue | undefined)?.scope ||
    queue.name !== (input.capacity.queue as RecordValue | undefined)?.name
  ) {
    fail('pause queue identity does not match snapshot and capacity queue identity');
  }
  if (pause.revision !== input.snapshot.revision || pause.revision !== input.capacity.revision) {
    fail('pause revision does not match snapshot and capacity revision');
  }
  const duration = parseRate(pause.durationMilliseconds, 'pause.durationMilliseconds');
  const arrivalRate = parseRate(
    pause.arrivalRateMessagesPerSecond,
    'pause.arrivalRateMessagesPerSecond',
  );
  const serviceRate = parseRate(
    pause.postResumeServiceRateMessagesPerSecond,
    'pause.postResumeServiceRateMessagesPerSecond',
  );
  const baseline = reviewQueueRetentionDrainFit({
    snapshot: input.snapshot,
    capacity: input.capacity,
  });
  const common = {
    queue: baseline.queue,
    revision: baseline.revision,
    evidenceLevel: 'model_inferred' as const,
    baselineCode: baseline.code,
    pauseMilliseconds: duration,
    arrivalRateMessagesPerSecond: arrivalRate,
    postResumeServiceRateMessagesPerSecond: serviceRate,
  };
  if (baseline.code === 'empty-queue') {
    return { ...common, code: 'empty-queue', explanation: 'The supplied queue backlog is empty.' };
  }
  if (baseline.code === 'age-unknown') {
    return { ...common, code: 'age-unknown', explanation: 'The oldest message age is unknown.' };
  }
  if (baseline.code === 'already-expired') {
    return {
      ...common,
      code: 'already-expired',
      remainingLifetimeMilliseconds: '0',
      explanation: 'The supplied oldest message age is already beyond retention.',
    };
  }
  if (baseline.code === 'capacity-missing') {
    return {
      ...common,
      code: 'capacity-missing',
      explanation: 'The immediate baseline has no drain bound.',
    };
  }

  const snapshot = input.snapshot;
  const backlog = BigInt(snapshot.backlogMessages as number);
  const arrivals = (BigInt(arrivalRate) * BigInt(duration) + 999n) / 1000n;
  const afterPause = backlog + arrivals;
  const remaining = BigInt(baseline.remainingLifetimeMilliseconds ?? '0');
  const agedRemaining = remaining > BigInt(duration) ? remaining - BigInt(duration) : 0n;
  const netService =
    duration === 0
      ? ((input.capacity.netDrainThroughput as RecordValue).messagesPerSecond as number)
      : serviceRate - arrivalRate;
  const baselineShortfall = BigInt(baseline.shortfallMilliseconds ?? '0');
  if (netService <= 0 && afterPause > 0n) {
    return {
      ...common,
      code: 'projected-shortfall',
      arrivalsDuringPauseMessages: arrivals.toString(),
      backlogAfterPauseMessages: afterPause.toString(),
      remainingLifetimeMilliseconds: agedRemaining.toString(),
      shortfallMilliseconds: 'unbounded',
      pauseIntroducedShortfallMilliseconds: 'unbounded',
      explanation:
        'Post-resume service does not exceed arrivals, so the supplied model has no positive net drain; the pause projection is a shortfall, not observed loss.',
    };
  }
  const projected = (afterPause * 1000n + BigInt(netService) - 1n) / BigInt(netService);
  const shortfall = projected > agedRemaining ? projected - agedRemaining : 0n;
  const introduced = shortfall > baselineShortfall ? shortfall - baselineShortfall : 0n;
  const code = shortfall > 0n ? 'projected-shortfall' : 'within-retention';
  return {
    ...common,
    code,
    arrivalsDuringPauseMessages: arrivals.toString(),
    backlogAfterPauseMessages: afterPause.toString(),
    projectedDrainMilliseconds: projected.toString(),
    remainingLifetimeMilliseconds: agedRemaining.toString(),
    shortfallMilliseconds: shortfall.toString(),
    pauseIntroducedShortfallMilliseconds: introduced.toString(),
    explanation:
      shortfall > 0n
        ? 'Under the supplied rates, the pause projection exceeds the aged retention budget; this is not a guarantee of message loss.'
        : 'Under the supplied rates, the pause projection fits within the aged retention budget.',
  };
}
