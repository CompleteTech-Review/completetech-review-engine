export interface QueueOrderedGroupBlockingMessage {
  readonly id: string;
  readonly earliestStartDelayMilliseconds?: string;
  readonly remainingLifetimeMilliseconds?: string;
  readonly code: 'start-known' | 'expiry-risk' | 'start-unknown' | 'expiry-unknown';
  readonly explanation: string;
}

export interface QueueOrderedGroupBlockingGroup {
  readonly group: string;
  readonly code: 'empty' | 'inconclusive-order' | 'inconclusive-duration' | 'assessed';
  readonly aggregateDrainFitsHeadLifetime?: boolean;
  readonly messages: readonly QueueOrderedGroupBlockingMessage[];
}

export interface QueueOrderedGroupBlockingObservation {
  readonly evidenceLevel: 'model_inferred';
  readonly groups: readonly QueueOrderedGroupBlockingGroup[];
  readonly explanation: string;
}

type RecordValue = Record<string, unknown>;

function isRecord(value: unknown): value is RecordValue {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function fail(message: string): never {
  throw new Error(`Invalid queue ordered group blocking input: ${message}`);
}

function exactKeys(value: RecordValue, keys: readonly string[], label: string): void {
  if (Object.keys(value).length !== keys.length || keys.some((key) => !(key in value))) {
    fail(`${label} contains missing or unexpected fields`);
  }
}

function parseString(value: unknown, label: string, maxLength = 256): string {
  if (typeof value !== 'string' || !value.trim() || value.length > maxLength) {
    fail(`${label} must be a non-empty string up to ${maxLength} characters`);
  }
  return value.trim();
}

function parseInteger(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    fail(`${label} must be a non-negative safe integer`);
  }
  return value;
}

function parseKnownOrUnknown(value: unknown, label: string): number | undefined {
  if (!isRecord(value)) fail(`${label} must be an object`);
  if (value.kind === 'known') {
    exactKeys(value, ['kind', 'milliseconds'], label);
    return parseInteger(value.milliseconds, `${label}.milliseconds`);
  }
  if (value.kind === 'unknown') {
    exactKeys(value, ['kind'], label);
    return undefined;
  }
  fail(`${label}.kind must be known or unknown`);
}

/** Model FIFO service starts and retention exposure from bounded caller-supplied group snapshots. */
export function reviewQueueOrderedGroupBlocking(
  input: unknown,
): QueueOrderedGroupBlockingObservation {
  if (!isRecord(input)) fail('input must be an object');
  exactKeys(input, ['groups'], 'input');
  if (!Array.isArray(input.groups) || input.groups.length > 50) {
    fail('groups must be an array of at most 50 groups');
  }

  let totalMessages = 0;
  const groups = input.groups.map((rawGroup, groupIndex): QueueOrderedGroupBlockingGroup => {
    const label = `groups[${groupIndex}]`;
    if (!isRecord(rawGroup)) fail(`${label} must be an object`);
    exactKeys(
      rawGroup,
      ['group', 'ordering', 'retentionMilliseconds', 'headDelay', 'messages'],
      label,
    );
    const group = parseString(rawGroup.group, `${label}.group`);
    if (rawGroup.ordering !== 'known' && rawGroup.ordering !== 'unknown') {
      fail(`${label}.ordering must be known or unknown`);
    }
    const retention = BigInt(
      parseInteger(rawGroup.retentionMilliseconds, `${label}.retentionMilliseconds`),
    );
    const headDelay = parseKnownOrUnknown(rawGroup.headDelay, `${label}.headDelay`);
    if (!Array.isArray(rawGroup.messages) || rawGroup.messages.length > 100) {
      fail(`${label}.messages must be an array of at most 100 messages`);
    }
    totalMessages += rawGroup.messages.length;
    if (totalMessages > 500) fail('input must contain at most 500 messages in total');

    const messages = rawGroup.messages.map((rawMessage, messageIndex) => {
      const messageLabel = `${label}.messages[${messageIndex}]`;
      if (!isRecord(rawMessage)) fail(`${messageLabel} must be an object`);
      exactKeys(rawMessage, ['id', 'age', 'serviceDuration'], messageLabel);
      const id = parseString(rawMessage.id, `${messageLabel}.id`);
      const ageValue = parseKnownOrUnknown(rawMessage.age, `${messageLabel}.age`);
      const duration = parseKnownOrUnknown(
        rawMessage.serviceDuration,
        `${messageLabel}.serviceDuration`,
      );
      return { id, age: ageValue === undefined ? undefined : BigInt(ageValue), duration };
    });

    if (messages.length === 0) return { group, code: 'empty', messages: [] };
    if (rawGroup.ordering === 'unknown') {
      return {
        group,
        code: 'inconclusive-order',
        messages: messages.map(({ id }) => ({
          id,
          code: 'start-unknown',
          explanation:
            'Group ordering is unknown, so FIFO service starts and expiry comparisons are inconclusive.',
        })),
      };
    }
    if (headDelay === undefined) {
      return {
        group,
        code: 'inconclusive-duration',
        messages: messages.map(({ id }) => ({
          id,
          code: 'start-unknown',
          explanation:
            'The first message remaining delay is unknown, so service starts cannot be projected.',
        })),
      };
    }

    let elapsed = BigInt(headDelay);
    let allDurationsKnown = true;
    let blocked = false;
    const results: QueueOrderedGroupBlockingMessage[] = [];
    for (const message of messages) {
      if (blocked) {
        results.push({
          id: message.id,
          code: 'start-unknown',
          explanation:
            'An earlier service duration is unknown, so this message start cannot be projected.',
        });
        continue;
      }
      const delay = elapsed;
      const remaining = message.age === undefined ? undefined : retention - message.age;
      if (message.age === undefined) {
        results.push({
          id: message.id,
          code: 'expiry-unknown',
          earliestStartDelayMilliseconds: delay.toString(),
          explanation:
            'The FIFO service start is projected, but message age is unknown so expiry cannot be assessed.',
        });
      } else if (delay > remaining!) {
        results.push({
          id: message.id,
          code: 'expiry-risk',
          earliestStartDelayMilliseconds: delay.toString(),
          remainingLifetimeMilliseconds: (remaining! > 0n ? remaining! : 0n).toString(),
          explanation:
            'Under the supplied FIFO durations, the message reaches retention before its earliest service start; this is a model projection, not a delivery or loss guarantee.',
        });
      } else {
        results.push({
          id: message.id,
          code: 'start-known',
          earliestStartDelayMilliseconds: delay.toString(),
          remainingLifetimeMilliseconds: (remaining! > 0n ? remaining! : 0n).toString(),
          explanation:
            'The projected earliest FIFO service start is at or before the supplied remaining retention.',
        });
      }
      if (message.duration === undefined) {
        allDurationsKnown = false;
        blocked = true;
      } else {
        elapsed += BigInt(message.duration);
      }
    }

    const headRemaining = messages[0]?.age === undefined ? undefined : retention - messages[0].age;
    return {
      group,
      code: allDurationsKnown ? 'assessed' : 'inconclusive-duration',
      ...(allDurationsKnown && headRemaining !== undefined
        ? { aggregateDrainFitsHeadLifetime: elapsed <= (headRemaining > 0n ? headRemaining : 0n) }
        : {}),
      messages: results,
    };
  });

  return {
    evidenceLevel: 'model_inferred',
    groups,
    explanation:
      'Independent bounded group projections use only caller-supplied ordering, ages, retention, head delay, and service durations; they do not guarantee delivery or establish observed expiry.',
  };
}
