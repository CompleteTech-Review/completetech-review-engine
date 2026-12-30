export interface QueueIdentity {
  readonly scope: string;
  readonly name: string;
}
export interface ConsumerIdentity {
  readonly group: string;
  readonly name: string;
}
export interface SourceLocation {
  readonly file: string;
  readonly line?: number;
}
export interface Duration {
  readonly value: number;
  readonly unit: string;
}
export type RenewalSetting =
  | { readonly kind: 'disabled' }
  | { readonly kind: 'unknown' }
  | {
      readonly kind: 'enabled';
      readonly firstDelay: Duration;
      readonly interval: Duration;
      readonly initialVisibility: Duration;
      readonly renewedVisibility: Duration;
      readonly deliveryAllowance: Duration;
    };
export interface QueueConsumerVisibilityRenewalEntry {
  readonly queue: QueueIdentity;
  readonly consumer: ConsumerIdentity;
  readonly revision: string;
  readonly location: SourceLocation;
  readonly renewal: RenewalSetting;
}
export type RenewalPhase = 'initial' | 'recurring';
export type RenewalObservationCode =
  'renewal-margin-nonpositive' | 'renewal-disabled' | 'observation-missing';
export interface QueueConsumerVisibilityRenewalObservation {
  readonly code: RenewalObservationCode;
  readonly phase?: RenewalPhase;
  readonly queue: QueueIdentity;
  readonly consumer: ConsumerIdentity;
  readonly revision: string;
  readonly file: string;
  readonly line?: number;
  readonly headSha: string;
  readonly evidenceLevel: 'model_inferred';
  readonly margin?: { readonly exact: string };
  readonly inputs: { readonly before?: RenewalSetting; readonly after?: RenewalSetting };
  readonly explanation: string;
  readonly recommendation: string;
}
const MAX_ENTRIES = 1000;
function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function fail(message: string): never {
  throw new Error(`Invalid queue consumer visibility renewal input: ${message}`);
}
function hasOnlyKeys(record: Record<string, unknown>, allowed: readonly string[]): boolean {
  const set = new Set(allowed);
  return Object.keys(record).every((key) => set.has(key));
}
function parseString(value: unknown, max: number, label: string): string {
  if (typeof value !== 'string') fail(`${label} must be a string`);
  const result = value.trim();
  if (!result || result.length > max)
    fail(`${label} must be a non-empty string up to ${max} characters`);
  return result;
}
function parseDuration(value: unknown, label: string): Duration {
  if (!isRecord(value) || !hasOnlyKeys(value, ['value', 'unit']))
    fail(`${label} must contain only value and unit`);
  if (typeof value.value !== 'number' || !Number.isSafeInteger(value.value) || value.value < 0)
    fail(`${label}.value must be a non-negative safe integer`);
  return { value: value.value, unit: parseString(value.unit, 64, `${label}.unit`) };
}
function parsePositiveLine(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1)
    fail('location.line must be a positive safe integer');
  return value;
}
function parseIdentity(
  value: unknown,
  keys: readonly string[],
  label: string,
): Record<string, string> {
  if (!isRecord(value) || !hasOnlyKeys(value, keys)) fail(`${label} contains unexpected fields`);
  return Object.fromEntries(
    keys.map((key) => [key, parseString(value[key], 512, `${label}.${key}`)]),
  );
}
function parseEntry(value: unknown): QueueConsumerVisibilityRenewalEntry {
  if (
    !isRecord(value) ||
    !hasOnlyKeys(value, ['queue', 'consumer', 'revision', 'location', 'renewal'])
  )
    fail('entry contains unexpected fields');
  const parsedQueue = parseIdentity(value.queue, ['scope', 'name'], 'queue');
  const queue: QueueIdentity = { scope: parsedQueue.scope!, name: parsedQueue.name! };
  const parsedConsumer = parseIdentity(value.consumer, ['group', 'name'], 'consumer');
  const consumer: ConsumerIdentity = { group: parsedConsumer.group!, name: parsedConsumer.name! };
  if (!isRecord(value.location) || !hasOnlyKeys(value.location, ['file', 'line']))
    fail('location contains unexpected fields');
  const location: SourceLocation = {
    file: parseString(value.location.file, 1024, 'location.file'),
    ...(value.location.line === undefined ? {} : { line: parsePositiveLine(value.location.line) }),
  };
  if (!isRecord(value.renewal)) fail('renewal must be an object');
  let renewal: RenewalSetting;
  if (value.renewal.kind === 'disabled' || value.renewal.kind === 'unknown') {
    if (!hasOnlyKeys(value.renewal, ['kind']))
      fail('disabled or unknown renewal contains unexpected fields');
    renewal = { kind: value.renewal.kind };
  } else if (value.renewal.kind === 'enabled') {
    if (
      !hasOnlyKeys(value.renewal, [
        'kind',
        'firstDelay',
        'interval',
        'initialVisibility',
        'renewedVisibility',
        'deliveryAllowance',
      ])
    )
      fail('enabled renewal contains unexpected fields');
    renewal = {
      kind: 'enabled',
      firstDelay: parseDuration(value.renewal.firstDelay, 'firstDelay'),
      interval: parseDuration(value.renewal.interval, 'interval'),
      initialVisibility: parseDuration(value.renewal.initialVisibility, 'initialVisibility'),
      renewedVisibility: parseDuration(value.renewal.renewedVisibility, 'renewedVisibility'),
      deliveryAllowance: parseDuration(value.renewal.deliveryAllowance, 'deliveryAllowance'),
    };
  } else fail('renewal.kind must be enabled, disabled, or unknown');
  return {
    queue,
    consumer,
    revision: parseString(value.revision, 256, 'revision'),
    location,
    renewal,
  };
}
function parseEntries(value: unknown, label: string): QueueConsumerVisibilityRenewalEntry[] {
  if (!Array.isArray(value) || value.length > MAX_ENTRIES)
    fail(`${label} must be an array with at most ${MAX_ENTRIES} entries`);
  return value.map(parseEntry);
}
function identityKey(
  item: Pick<QueueConsumerVisibilityRenewalEntry, 'queue' | 'consumer'>,
): string {
  return JSON.stringify([
    item.queue.scope,
    item.queue.name,
    item.consumer.group,
    item.consumer.name,
  ]);
}
function margin(
  setting: Extract<RenewalSetting, { kind: 'enabled' }>,
  phase: RenewalPhase,
): bigint {
  const visibility = phase === 'initial' ? setting.initialVisibility : setting.renewedVisibility;
  const delay = phase === 'initial' ? setting.firstDelay : setting.interval;
  return BigInt(visibility.value) - BigInt(delay.value) - BigInt(setting.deliveryAllowance.value);
}
function checkUnits(
  setting: Extract<RenewalSetting, { kind: 'enabled' }>,
  expected?: string,
): string {
  const durations = [
    setting.firstDelay,
    setting.interval,
    setting.initialVisibility,
    setting.renewedVisibility,
    setting.deliveryAllowance,
  ];
  const unit = expected ?? durations[0]!.unit;
  if (durations.some((duration) => duration.unit !== unit))
    throw new Error('Queue consumer visibility renewal uses inconsistent units');
  return unit;
}
/** Compare caller-normalized renewal timing against visibility windows offline. */
export function reviewQueueConsumerVisibilityRenewal(input: unknown): {
  readonly observations: readonly QueueConsumerVisibilityRenewalObservation[];
} {
  if (!isRecord(input) || !hasOnlyKeys(input, ['headSha', 'before', 'after']))
    fail('input must contain only headSha, before, and after');
  if (typeof input.headSha !== 'string' || !/^[a-f0-9]{40}$/.test(input.headSha))
    fail('headSha must be a 40-character lowercase hexadecimal SHA');
  const before = parseEntries(input.before, 'before');
  const after = parseEntries(input.after, 'after');
  const beforeRevisions = new Set(before.map((item) => item.revision));
  const afterRevisions = new Set(after.map((item) => item.revision));
  if (beforeRevisions.size > 1)
    throw new Error('Queue consumer visibility renewal review contains mixed revisions in before');
  if (afterRevisions.size > 1)
    throw new Error('Queue consumer visibility renewal review contains mixed revisions in after');
  for (const [items, label] of [
    [before, 'before'],
    [after, 'after'],
  ] as const) {
    const seen = new Set<string>();
    for (const item of items) {
      const key = identityKey(item);
      if (seen.has(key)) throw new Error(`Duplicate ${label} queue consumer identity`);
      seen.add(key);
    }
  }
  const beforeByKey = new Map(before.map((item) => [identityKey(item), item]));
  const afterByKey = new Map(after.map((item) => [identityKey(item), item]));
  const observations: QueueConsumerVisibilityRenewalObservation[] = [];
  const push = (
    code: RenewalObservationCode,
    target: QueueConsumerVisibilityRenewalEntry,
    phase?: RenewalPhase,
    exact?: bigint,
    prior?: QueueConsumerVisibilityRenewalEntry,
  ) => {
    observations.push({
      code,
      ...(phase === undefined ? {} : { phase }),
      queue: target.queue,
      consumer: target.consumer,
      revision: target.revision,
      file: target.location.file,
      ...(target.location.line === undefined ? {} : { line: target.location.line }),
      headSha: input.headSha as string,
      evidenceLevel: 'model_inferred',
      ...(exact === undefined ? {} : { margin: { exact: exact.toString() } }),
      inputs: { ...(prior === undefined ? {} : { before: prior.renewal }), after: target.renewal },
      explanation:
        code === 'renewal-margin-nonpositive'
          ? `The ${phase} renewal timing has a nonpositive caller-modeled visibility margin.`
          : code === 'renewal-disabled'
            ? 'Visibility renewal is explicitly disabled for this consumer.'
            : 'The renewal timing or comparable consumer observation is missing or unknown.',
      recommendation:
        'Review the configured renewal schedule, visibility window, and delivery allowance together.',
    });
  };
  for (const item of after) {
    const prior = beforeByKey.get(identityKey(item));
    if (item.renewal.kind === 'disabled') {
      push('renewal-disabled', item, undefined, undefined, prior);
      continue;
    }
    if (item.renewal.kind === 'unknown') {
      push('observation-missing', item, undefined, undefined, prior);
      continue;
    }
    const current = item.renewal;
    const unit = checkUnits(current);
    const previous = prior?.renewal;
    if (previous?.kind === 'enabled') checkUnits(previous, unit);
    for (const phase of ['initial', 'recurring'] as const) {
      const nextMargin = margin(current, phase);
      const previousMargin = previous?.kind === 'enabled' ? margin(previous, phase) : undefined;
      if (nextMargin <= 0n && (previousMargin === undefined || previousMargin > 0n))
        push('renewal-margin-nonpositive', item, phase, nextMargin, prior);
    }
  }
  for (const item of before)
    if (!afterByKey.has(identityKey(item))) push('observation-missing', item);
  observations.sort(
    (a, b) =>
      identityKey(a).localeCompare(identityKey(b)) || (a.phase ?? '').localeCompare(b.phase ?? ''),
  );
  return { observations };
}
