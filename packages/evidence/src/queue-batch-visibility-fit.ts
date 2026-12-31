export interface QueueBatchVisibilityFitObservation {
  readonly code:
    | 'window-newly-exceeded'
    | 'window-already-exceeded'
    | 'window-exceeded-unverified'
    | 'unavailable';
  readonly queue: { readonly scope: string; readonly name: string };
  readonly revision: string;
  readonly file: string;
  readonly line?: number;
  readonly headSha: string;
  readonly evidenceLevel: 'model_inferred';
  readonly waves?: number;
  readonly totalDurationMs?: number;
  readonly excessMs?: number;
  readonly inputs: { readonly before?: unknown; readonly after?: unknown };
  readonly explanation: string;
  readonly recommendation: string;
}

interface Entry {
  readonly queue: { readonly scope: string; readonly name: string };
  readonly revision: string;
  readonly location: { readonly file: string; readonly line?: number };
  readonly batchSize: number;
  readonly parallelSlots: number;
  readonly perWaveDurationMs: number;
  readonly acknowledgementAllowanceMs: number;
  readonly visibilityWindowMs?: number;
  readonly renewal: 'none' | 'dynamic-guaranteed' | 'dynamic-unbounded';
}

const MAX_ENTRIES = 1000;
const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER);
const messages: Record<QueueBatchVisibilityFitObservation['code'], [string, string]> = {
  'window-newly-exceeded': [
    'The worst-case completion bound now exceeds the explicitly supplied visibility window, while the comparable retained queue record fit.',
    'Increase the guaranteed visibility window or reduce the batch completion bound.',
  ],
  'window-already-exceeded': [
    'The worst-case completion bound exceeds the explicitly supplied visibility window in both retained and reviewed queue records.',
    'Review the existing window and completion bound against the caller supplied guarantee.',
  ],
  'window-exceeded-unverified': [
    'The worst-case completion bound exceeds the visibility window, but a comparable retained queue record is unavailable.',
    'Supply a comparable retained queue record to determine whether this is a new excess.',
  ],
  unavailable: [
    'A common visibility start and fixed processing bound could not be established, or dynamic renewal has no finite guaranteed effective window.',
    'Supply a common start, fixed worst-case processing bound, and finite guaranteed effective window.',
  ],
};

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function fail(message: string): never {
  throw new Error(`Invalid queue batch visibility fit input: ${message}`);
}
function only(value: Record<string, unknown>, keys: readonly string[]): boolean {
  return Object.keys(value).every((key) => keys.includes(key));
}
function string(value: unknown, label: string, max = 512): string {
  if (typeof value !== 'string' || value.trim().length === 0 || value.trim().length > max) {
    fail(`${label} must be a non-empty string up to ${max} characters`);
  }
  return value.trim();
}
function integer(value: unknown, label: string, positive = false): number {
  if (
    typeof value !== 'number' ||
    !Number.isSafeInteger(value) ||
    (positive ? value < 1 : value < 0)
  )
    fail(`${label} must be a ${positive ? 'positive' : 'non-negative'} safe integer`);
  return value;
}
function parseEntry(value: unknown): Entry {
  const keys = [
    'queue',
    'revision',
    'location',
    'batchSize',
    'parallelSlots',
    'perWaveDurationMs',
    'acknowledgementAllowanceMs',
    'visibilityWindowMs',
    'renewal',
  ];
  if (!record(value) || !only(value, keys)) fail('entry contains unexpected fields');
  if (!record(value.queue) || !only(value.queue, ['scope', 'name']))
    fail('queue identity is invalid');
  if (!record(value.location) || !only(value.location, ['file', 'line']))
    fail('location is invalid');
  if (value.location.line !== undefined) integer(value.location.line, 'location.line', true);
  if (
    value.renewal !== 'none' &&
    value.renewal !== 'dynamic-guaranteed' &&
    value.renewal !== 'dynamic-unbounded'
  ) {
    fail('renewal must be none, dynamic-guaranteed, or dynamic-unbounded');
  }
  return {
    queue: {
      scope: string(value.queue.scope, 'queue.scope'),
      name: string(value.queue.name, 'queue.name'),
    },
    revision: string(value.revision, 'revision', 256),
    location: {
      file: string(value.location.file, 'location.file', 1024),
      ...(value.location.line === undefined ? {} : { line: value.location.line as number }),
    },
    batchSize: integer(value.batchSize, 'batchSize', true),
    parallelSlots: integer(value.parallelSlots, 'parallelSlots', true),
    perWaveDurationMs: integer(value.perWaveDurationMs, 'perWaveDurationMs', true),
    acknowledgementAllowanceMs: integer(
      value.acknowledgementAllowanceMs,
      'acknowledgementAllowanceMs',
    ),
    ...(value.visibilityWindowMs === undefined
      ? {}
      : { visibilityWindowMs: integer(value.visibilityWindowMs, 'visibilityWindowMs', true) }),
    renewal: value.renewal,
  };
}
function parseEntries(value: unknown, label: string): Entry[] {
  if (!Array.isArray(value) || value.length > MAX_ENTRIES)
    fail(`${label} must be an array with at most ${MAX_ENTRIES} entries`);
  const entries = value.map(parseEntry);
  const seen = new Set<string>();
  for (const entry of entries) {
    const key = JSON.stringify([entry.queue.scope, entry.queue.name]);
    if (seen.has(key)) fail('Duplicate queue batch identity');
    seen.add(key);
  }
  const revisions = new Set(entries.map((entry) => entry.revision));
  if (revisions.size > 1) fail(`${label} contains mixed revisions`);
  return entries;
}
function key(entry: Entry): string {
  return JSON.stringify([entry.queue.scope, entry.queue.name]);
}
function calc(entry: Entry): { waves: number; total: bigint } {
  const waves = Math.ceil(entry.batchSize / entry.parallelSlots);
  const total =
    BigInt(waves) * BigInt(entry.perWaveDurationMs) + BigInt(entry.acknowledgementAllowanceMs);
  if (BigInt(waves) > MAX_SAFE || total > MAX_SAFE)
    fail('derived duration exceeds the supported safe integer range');
  return { waves, total };
}

/** Compare bounded caller supplied queue batch records against their visibility windows offline. */
export function reviewQueueBatchVisibilityFit(input: unknown): {
  readonly observations: readonly QueueBatchVisibilityFitObservation[];
} {
  if (
    !record(input) ||
    !only(input, ['headSha', 'commonVisibilityStart', 'fixedProcessingModel', 'before', 'after'])
  ) {
    fail('input contains unexpected fields');
  }
  if (typeof input.headSha !== 'string' || !/^[a-f0-9]{40}$/.test(input.headSha))
    fail('headSha must be a 40-character lowercase hexadecimal SHA');
  if (
    typeof input.commonVisibilityStart !== 'boolean' ||
    typeof input.fixedProcessingModel !== 'boolean'
  ) {
    fail('commonVisibilityStart and fixedProcessingModel must be booleans');
  }
  const before = parseEntries(input.before, 'before');
  const after = parseEntries(input.after, 'after');
  const beforeByKey = new Map(before.map((entry) => [key(entry), entry]));
  const observations: QueueBatchVisibilityFitObservation[] = [];
  for (const entry of after) {
    const prior = beforeByKey.get(key(entry));
    const result = calc(entry);
    const unavailable =
      !input.commonVisibilityStart ||
      !input.fixedProcessingModel ||
      entry.visibilityWindowMs === undefined ||
      entry.renewal === 'dynamic-unbounded';
    if (unavailable) {
      const [explanation, recommendation] = messages.unavailable;
      observations.push({
        code: 'unavailable',
        queue: entry.queue,
        revision: entry.revision,
        file: entry.location.file,
        ...(entry.location.line === undefined ? {} : { line: entry.location.line }),
        headSha: input.headSha,
        evidenceLevel: 'model_inferred',
        inputs: { ...(prior ? { before: prior } : {}), after: entry },
        explanation,
        recommendation,
      });
      continue;
    }
    const excess = result.total - BigInt(entry.visibilityWindowMs);
    if (excess <= 0n) continue;
    const priorResult =
      prior && prior.visibilityWindowMs !== undefined && prior.renewal !== 'dynamic-unbounded'
        ? calc(prior)
        : undefined;
    const priorFits =
      priorResult !== undefined &&
      prior?.visibilityWindowMs !== undefined &&
      priorResult.total <= BigInt(prior.visibilityWindowMs);
    const code = priorFits
      ? 'window-newly-exceeded'
      : priorResult
        ? 'window-already-exceeded'
        : 'window-exceeded-unverified';
    const [explanation, recommendation] = messages[code];
    observations.push({
      code,
      queue: entry.queue,
      revision: entry.revision,
      file: entry.location.file,
      ...(entry.location.line === undefined ? {} : { line: entry.location.line }),
      headSha: input.headSha,
      evidenceLevel: 'model_inferred',
      waves: result.waves,
      totalDurationMs: Number(result.total),
      excessMs: Number(excess),
      inputs: { ...(prior ? { before: prior } : {}), after: entry },
      explanation,
      recommendation,
    });
  }
  const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  observations.sort(
    (a, b) =>
      compare(a.queue.scope, b.queue.scope) ||
      compare(a.queue.name, b.queue.name) ||
      compare(a.code, b.code),
  );
  return { observations };
}
