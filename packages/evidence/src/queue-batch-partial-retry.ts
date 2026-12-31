export const QUEUE_BATCH_PARTIAL_RETRY_VERSION = '1.0.0';
const MAX_ENTRIES = 1000;

export interface QueueBatchRetryLocation {
  readonly file: string;
  readonly line?: number;
}

export interface QueueBatchRetryConfig {
  readonly queue: { readonly scope: string; readonly name: string };
  readonly consumer: { readonly group: string; readonly name: string };
  readonly revision: string;
  readonly location: QueueBatchRetryLocation;
  readonly failureMode: 'partial' | 'whole-batch' | 'unknown';
  readonly batchSize: QueueBatchCount;
  readonly maxDeliveries: QueueBatchDeliveryCount;
}

export type QueueBatchCount =
  | { readonly kind: 'finite'; readonly value: number }
  | { readonly kind: 'unknown' }
  | { readonly kind: 'missing' };
export type QueueBatchDeliveryCount = QueueBatchCount | { readonly kind: 'unlimited' };

export type QueueBatchRetryObservationCode =
  | 'baseline-missing'
  | 'settings-unknown'
  | 'delivery-count-unbounded'
  | 'exposure-increased'
  | 'exposure-unchanged'
  | 'exposure-reduced';

export interface QueueBatchRetryObservation {
  readonly code: QueueBatchRetryObservationCode;
  readonly queue: QueueBatchRetryConfig['queue'];
  readonly consumer: QueueBatchRetryConfig['consumer'];
  readonly revision: string;
  readonly headSha: string;
  readonly file: string;
  readonly line?: number;
  readonly evidenceLevel: 'model_inferred';
  /** Exact decimal count, or null when the required settings are not bounded. */
  readonly beforeExtraPeerDeliveries: string | null;
  readonly extraPeerDeliveries: string | null;
  readonly deltaExtraPeerDeliveries: string | null;
  readonly contributingSettings: {
    readonly before?: Pick<QueueBatchRetryConfig, 'failureMode' | 'batchSize' | 'maxDeliveries'>;
    readonly after: Pick<QueueBatchRetryConfig, 'failureMode' | 'batchSize' | 'maxDeliveries'>;
  };
  readonly contributingLocations: {
    readonly before?: QueueBatchRetryLocation;
    readonly after: QueueBatchRetryLocation;
  };
  readonly explanation: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function fail(message: string): never {
  throw new Error(`Invalid queue batch partial retry input: ${message}`);
}

function exactKeys(value: Record<string, unknown>, keys: readonly string[], label: string): void {
  if (Object.keys(value).length !== keys.length || keys.some((key) => !(key in value))) {
    fail(`${label} contains missing or unexpected fields`);
  }
}

function parseString(value: unknown, label: string, maxLength: number): string {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > maxLength) {
    fail(`${label} must be a non-empty string up to ${maxLength} characters`);
  }
  return value.trim();
}

function parseIdentity(value: unknown, label: string, keys: readonly string[]) {
  if (!isRecord(value)) fail(`${label} must be an object`);
  exactKeys(value, keys, label);
  return Object.fromEntries(
    keys.map((key) => [key, parseString(value[key], `${label}.${key}`, 512)]),
  );
}

function parseLocation(value: unknown): QueueBatchRetryLocation {
  if (!isRecord(value) || Object.keys(value).some((key) => key !== 'file' && key !== 'line')) {
    fail('location must contain file and optional line');
  }
  const file = parseString(value.file, 'location.file', 1024);
  if (value.line === undefined) return { file };
  if (typeof value.line !== 'number' || !Number.isSafeInteger(value.line) || value.line < 1) {
    fail('location.line must be a positive safe integer');
  }
  return { file, line: value.line };
}

function parseCount(
  value: unknown,
  label: string,
  allowUnlimited: boolean,
): QueueBatchCount | QueueBatchDeliveryCount {
  if (!isRecord(value)) fail(`${label} must be an object`);
  if (value.kind === 'finite') {
    exactKeys(value, ['kind', 'value'], label);
    if (typeof value.value !== 'number' || !Number.isSafeInteger(value.value) || value.value < 1) {
      fail(`${label}.value must be a positive safe integer`);
    }
    return { kind: 'finite', value: value.value };
  }
  if (value.kind === 'unknown' || value.kind === 'missing') {
    exactKeys(value, ['kind'], label);
    return { kind: value.kind };
  }
  if (allowUnlimited && value.kind === 'unlimited') {
    exactKeys(value, ['kind'], label);
    return { kind: 'unlimited' };
  }
  fail(
    `${label}.kind must be finite, unknown${allowUnlimited ? ', missing, or unlimited' : ', or missing'}`,
  );
}

function parseConfigs(value: unknown, label: string): QueueBatchRetryConfig[] {
  if (!Array.isArray(value) || value.length > MAX_ENTRIES) {
    fail(`${label} must be an array with at most ${MAX_ENTRIES} entries`);
  }
  return value.map((item) => {
    if (!isRecord(item)) fail(`${label} entry must be an object`);
    exactKeys(
      item,
      ['queue', 'consumer', 'revision', 'location', 'failureMode', 'batchSize', 'maxDeliveries'],
      `${label} entry`,
    );
    if (
      item.failureMode !== 'partial' &&
      item.failureMode !== 'whole-batch' &&
      item.failureMode !== 'unknown'
    ) {
      fail('failureMode must be partial, whole-batch, or unknown');
    }
    return {
      queue: parseIdentity(item.queue, 'queue', [
        'scope',
        'name',
      ]) as QueueBatchRetryConfig['queue'],
      consumer: parseIdentity(item.consumer, 'consumer', [
        'group',
        'name',
      ]) as QueueBatchRetryConfig['consumer'],
      revision: parseString(item.revision, 'revision', 256),
      location: parseLocation(item.location),
      failureMode: item.failureMode,
      batchSize: parseCount(item.batchSize, 'batchSize', false) as QueueBatchCount,
      maxDeliveries: parseCount(
        item.maxDeliveries,
        'maxDeliveries',
        true,
      ) as QueueBatchDeliveryCount,
    };
  });
}

function key(config: QueueBatchRetryConfig): string {
  return JSON.stringify([
    config.queue.scope,
    config.queue.name,
    config.consumer.group,
    config.consumer.name,
  ]);
}

function assertUnique(configs: readonly QueueBatchRetryConfig[], label: string): void {
  const seen = new Set<string>();
  for (const config of configs) {
    const identity = key(config);
    if (seen.has(identity)) fail(`duplicate ${label} queue and consumer identity`);
    seen.add(identity);
  }
}

function extraPeerDeliveries(config: QueueBatchRetryConfig): bigint | null {
  if (
    config.failureMode === 'unknown' ||
    config.batchSize.kind !== 'finite' ||
    config.maxDeliveries.kind !== 'finite'
  ) {
    return null;
  }
  if (config.failureMode === 'partial') return 0n;
  return (BigInt(config.batchSize.value) - 1n) * (BigInt(config.maxDeliveries.value) - 1n);
}

/** Compare normalized retry semantics offline; this is a bound, not a traffic prediction. */
export function reviewQueueBatchPartialRetry(input: unknown): {
  readonly version: typeof QUEUE_BATCH_PARTIAL_RETRY_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly observations: readonly QueueBatchRetryObservation[];
} {
  if (!isRecord(input)) fail('input must be an object');
  exactKeys(input, ['headSha', 'before', 'after'], 'input');
  if (typeof input.headSha !== 'string' || !/^[a-f0-9]{40}$/.test(input.headSha)) {
    fail('headSha must be a 40-character lowercase hexadecimal SHA');
  }
  const before = parseConfigs(input.before, 'before');
  const after = parseConfigs(input.after, 'after');
  assertUnique(before, 'before');
  assertUnique(after, 'after');
  if (new Set(before.map((config) => config.revision)).size > 1) {
    fail('before contains mixed revisions');
  }
  if (new Set(after.map((config) => config.revision)).size > 1) {
    fail('after contains mixed revisions');
  }
  const beforeByKey = new Map(before.map((config) => [key(config), config]));
  const observations: QueueBatchRetryObservation[] = [];

  for (const current of after) {
    const prior = beforeByKey.get(key(current));
    const beforeCount = prior ? extraPeerDeliveries(prior) : null;
    const afterCount = extraPeerDeliveries(current);
    let code: QueueBatchRetryObservationCode;
    let explanation: string;
    if (!prior) {
      code = 'baseline-missing';
      explanation =
        'No matching baseline queue and consumer identity was supplied, so exposure change is unknown.';
    } else if (
      current.maxDeliveries.kind === 'unlimited' ||
      prior.maxDeliveries.kind === 'unlimited'
    ) {
      code = 'delivery-count-unbounded';
      explanation =
        'At least one delivery count is unlimited; no finite peer redelivery bound is reported.';
    } else if (beforeCount === null || afterCount === null) {
      code = 'settings-unknown';
      explanation =
        'A failure mode, batch size, or delivery count is missing or unknown; this is not measured zero exposure.';
    } else if (afterCount > beforeCount) {
      code = 'exposure-increased';
      explanation =
        'The normalized settings increase the bounded number of possible extra deliveries to otherwise successful batch peers for one persistently failing record.';
    } else if (afterCount < beforeCount) {
      code = 'exposure-reduced';
      explanation =
        'The normalized settings reduce the bounded number of possible extra deliveries to otherwise successful batch peers for one persistently failing record.';
    } else {
      code = 'exposure-unchanged';
      explanation =
        'The normalized settings leave the bounded number of possible extra deliveries to otherwise successful batch peers unchanged.';
    }
    const delta = beforeCount === null || afterCount === null ? null : afterCount - beforeCount;
    observations.push({
      code,
      queue: current.queue,
      consumer: current.consumer,
      revision: current.revision,
      headSha: input.headSha,
      file: current.location.file,
      ...(current.location.line === undefined ? {} : { line: current.location.line }),
      evidenceLevel: 'model_inferred',
      beforeExtraPeerDeliveries: beforeCount?.toString() ?? null,
      extraPeerDeliveries: afterCount?.toString() ?? null,
      deltaExtraPeerDeliveries: delta?.toString() ?? null,
      contributingSettings: {
        ...(prior
          ? {
              before: {
                failureMode: prior.failureMode,
                batchSize: prior.batchSize,
                maxDeliveries: prior.maxDeliveries,
              },
            }
          : {}),
        after: {
          failureMode: current.failureMode,
          batchSize: current.batchSize,
          maxDeliveries: current.maxDeliveries,
        },
      },
      contributingLocations: {
        ...(prior ? { before: prior.location } : {}),
        after: current.location,
      },
      explanation,
    });
  }
  return {
    version: QUEUE_BATCH_PARTIAL_RETRY_VERSION,
    evidenceLevel: 'model_inferred',
    observations,
  };
}
