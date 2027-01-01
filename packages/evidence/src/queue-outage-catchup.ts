type RecordValue = Record<string, unknown>;

export interface QueueOutageCatchupObservation {
  readonly code:
    | 'drained-within-objective'
    | 'capacity-overflow'
    | 'not-drained-within-objective'
    | 'incomplete-schedule';
  readonly queue: { readonly scope: string; readonly name: string };
  readonly revision: string;
  readonly file: string;
  readonly line?: number;
  readonly evidenceLevel: 'model_inferred';
  readonly backlogAtRecoveryStartMessages: string;
  readonly firstDrainMilliseconds?: string;
  readonly firstOverflowMilliseconds?: string;
  readonly overflowMessages?: string;
  readonly objectiveMilliseconds: string;
  readonly explanation: string;
}

const MAX_QUEUES = 1_000;
const MAX_PHASES = 1_000;
const MESSAGE_SCALE = 1_000n;

function isRecord(value: unknown): value is RecordValue {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function fail(message: string): never {
  throw new Error(`Invalid queue outage catchup input: ${message}`);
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

function parseInteger(value: unknown, label: string, minimum: number): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < minimum) {
    fail(`${label} must be a safe integer greater than or equal to ${minimum}`);
  }
  return value;
}

function ceilDiv(numerator: bigint, denominator: bigint): bigint {
  return (numerator + denominator - 1n) / denominator;
}

function roundMessagesUp(milliMessages: bigint): bigint {
  return ceilDiv(milliMessages, MESSAGE_SCALE);
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Model an outage and caller-supplied recovery schedule; this makes no runtime claims. */
export function reviewQueueOutageCatchup(input: unknown): {
  readonly observations: readonly QueueOutageCatchupObservation[];
} {
  if (!isRecord(input)) fail('input must be an object');
  exactKeys(input, ['queues'], 'input');
  if (!Array.isArray(input.queues) || input.queues.length > MAX_QUEUES) {
    fail(`queues must be an array with at most ${MAX_QUEUES} entries`);
  }
  const seen = new Set<string>();
  const observations = input.queues.map((item, index): QueueOutageCatchupObservation => {
    const label = `queues[${index}]`;
    if (!isRecord(item)) fail(`${label} must be an object`);
    const keys = [
      'scope',
      'name',
      'revision',
      'location',
      'initialBacklogMessages',
      'arrivalRateMessagesPerSecond',
      'outageDurationMilliseconds',
      'capacityMessages',
      'objectiveMilliseconds',
      'recoveryPhases',
    ];
    exactKeys(item, keys, label);
    const queue = {
      scope: parseString(item.scope, `${label}.scope`, 512),
      name: parseString(item.name, `${label}.name`, 512),
    };
    const revision = parseString(item.revision, `${label}.revision`, 256);
    if (
      !isRecord(item.location) ||
      Object.keys(item.location).some((key) => key !== 'file' && key !== 'line') ||
      !('file' in item.location)
    )
      fail(`${label}.location must contain a file and optional line`);
    const file = parseString(item.location.file, `${label}.location.file`, 1_024);
    const line =
      item.location.line === undefined
        ? undefined
        : parseInteger(item.location.line, `${label}.location.line`, 1);
    const identity = JSON.stringify([queue.scope, queue.name, revision]);
    if (seen.has(identity)) fail('Duplicate queue outage policy identity');
    seen.add(identity);

    const initial = BigInt(
      parseInteger(item.initialBacklogMessages, `${label}.initialBacklogMessages`, 0),
    );
    const arrivalRate = BigInt(
      parseInteger(item.arrivalRateMessagesPerSecond, `${label}.arrivalRateMessagesPerSecond`, 0),
    );
    const outage = BigInt(
      parseInteger(item.outageDurationMilliseconds, `${label}.outageDurationMilliseconds`, 0),
    );
    const capacity = BigInt(parseInteger(item.capacityMessages, `${label}.capacityMessages`, 0));
    const objective = BigInt(
      parseInteger(item.objectiveMilliseconds, `${label}.objectiveMilliseconds`, 0),
    );
    if (!Array.isArray(item.recoveryPhases) || item.recoveryPhases.length > MAX_PHASES) {
      fail(`${label}.recoveryPhases must be an array with at most ${MAX_PHASES} phases`);
    }
    const phases = item.recoveryPhases.map((phase, phaseIndex) => {
      const phaseLabel = `${label}.recoveryPhases[${phaseIndex}]`;
      if (!isRecord(phase)) fail(`${phaseLabel} must be an object`);
      exactKeys(phase, ['serviceRateMessagesPerSecond', 'durationMilliseconds'], phaseLabel);
      return {
        serviceRate: BigInt(
          parseInteger(
            phase.serviceRateMessagesPerSecond,
            `${phaseLabel}.serviceRateMessagesPerSecond`,
            0,
          ),
        ),
        duration: BigInt(
          parseInteger(phase.durationMilliseconds, `${phaseLabel}.durationMilliseconds`, 0),
        ),
      };
    });

    let backlog = initial * MESSAGE_SCALE;
    let elapsed = 0n;
    let firstOverflow: bigint | undefined = initial > capacity ? 0n : undefined;
    let overflowAmount = initial > capacity ? initial - capacity : 0n;
    let firstDrain: bigint | undefined = backlog === 0n ? 0n : undefined;
    const capacityMilli = capacity * MESSAGE_SCALE;
    const outageGrowth = arrivalRate * outage;
    if (backlog <= capacityMilli && backlog + outageGrowth > capacityMilli) {
      firstOverflow = (capacityMilli - backlog) / arrivalRate + 1n;
    }
    backlog += outageGrowth;
    elapsed += outage;
    backlog = roundMessagesUp(backlog) * MESSAGE_SCALE;
    const backlogAtRecoveryStart = roundMessagesUp(backlog);
    if (backlog > capacityMilli) overflowAmount = roundMessagesUp(backlog - capacityMilli);

    let scheduled = outage;
    for (const phase of phases) scheduled += phase.duration;
    if (scheduled < objective) {
      return {
        queue,
        revision,
        file,
        ...(line === undefined ? {} : { line }),
        evidenceLevel: 'model_inferred',
        code: 'incomplete-schedule',
        backlogAtRecoveryStartMessages: backlogAtRecoveryStart.toString(),
        objectiveMilliseconds: objective.toString(),
        explanation:
          'The supplied outage and recovery schedule ends before the objective, so the objective cannot be evaluated.',
      };
    }

    for (const phase of phases) {
      const net = phase.serviceRate - arrivalRate;
      if (backlog > capacityMilli) {
        overflowAmount =
          overflowAmount > roundMessagesUp(backlog - capacityMilli)
            ? overflowAmount
            : roundMessagesUp(backlog - capacityMilli);
      }
      if (firstDrain === undefined && net > 0n && backlog > 0n) {
        const drainDuration = ceilDiv(backlog, net);
        if (drainDuration <= phase.duration) firstDrain = elapsed + drainDuration;
      }
      if (firstOverflow === undefined && net < 0n) {
        const growth = -net;
        if (backlog <= capacityMilli && backlog + growth * phase.duration > capacityMilli) {
          firstOverflow = elapsed + (capacityMilli - backlog) / growth + 1n;
        }
      }
      backlog += (arrivalRate - phase.serviceRate) * phase.duration;
      if (backlog < 0n) backlog = 0n;
      elapsed += phase.duration;
      backlog = roundMessagesUp(backlog) * MESSAGE_SCALE;
      if (backlog > capacityMilli) {
        const excess = roundMessagesUp(backlog - capacityMilli);
        if (excess > overflowAmount) overflowAmount = excess;
      }
    }
    const base = {
      queue,
      revision,
      file,
      ...(line === undefined ? {} : { line }),
      evidenceLevel: 'model_inferred' as const,
      backlogAtRecoveryStartMessages: backlogAtRecoveryStart.toString(),
      objectiveMilliseconds: objective.toString(),
      ...(firstDrain === undefined ? {} : { firstDrainMilliseconds: firstDrain.toString() }),
    };
    if (firstOverflow !== undefined)
      return {
        ...base,
        code: 'capacity-overflow',
        firstOverflowMilliseconds: firstOverflow.toString(),
        overflowMessages: overflowAmount.toString(),
        explanation:
          'The modeled backlog exceeds configured capacity before it drains; overflow is reported even if later recovery drains the queue.',
      };
    if (firstDrain !== undefined && firstDrain <= objective)
      return {
        ...base,
        code: 'drained-within-objective',
        explanation: 'The modeled backlog drains at or before the caller-supplied objective.',
      };
    return {
      ...base,
      code: 'not-drained-within-objective',
      explanation: 'The modeled backlog does not drain by the caller-supplied objective.',
    };
  });
  observations.sort(
    (a, b) =>
      compareStrings(a.queue.scope, b.queue.scope) ||
      compareStrings(a.queue.name, b.queue.name) ||
      compareStrings(a.revision, b.revision),
  );
  return { observations };
}
