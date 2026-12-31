type Known<T> = { readonly kind: 'known'; readonly value: T };
type Missing = { readonly kind: 'missing' };
type Prefetch =
  | {
      readonly kind: 'finite';
      readonly value: number;
      readonly semantics: 'per-consumer' | 'per-channel' | 'unknown';
    }
  | { readonly kind: 'unbounded'; readonly semantics: 'per-consumer' | 'per-channel' | 'unknown' }
  | { readonly kind: 'unknown' };

export interface QueuePrefetchMemoryFitObservation {
  readonly code:
    | 'within-budget'
    | 'budget-exceeded'
    | 'unbounded-prefetch'
    | 'semantics-unknown'
    | 'resident-size-missing'
    | 'window-count-missing'
    | 'conflicting-observations'
    | 'budget-missing';
  readonly scope: 'process' | 'channel';
  readonly scopeId: string;
  readonly replica: string;
  readonly revision: string;
  readonly sources: readonly { readonly file: string; readonly line?: number }[];
  readonly bufferedBytes?: string;
  readonly budgetBytes?: number;
  readonly excessBytes?: string;
  readonly evidenceLevel: 'model_inferred';
  readonly explanation: string;
}

type Row = {
  queue: { scope: string; name: string };
  consumer: { group: string; name: string };
  replica: string;
  revision: string;
  location: { file: string; line?: number };
  prefetch: Prefetch;
  residentBytesPerMessage: Known<number> | Missing;
  independentWindows: Known<number> | Missing;
  prefetchWindowId: string;
  budgetScope: 'process' | 'channel';
  budgetScopeId: string;
  budget: Known<number> | Missing;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function fail(message: string): never {
  throw new Error(`Invalid queue prefetch memory fit input: ${message}`);
}
function exactKeys(value: Record<string, unknown>, keys: readonly string[], label: string): void {
  if (Object.keys(value).length !== keys.length || keys.some((key) => !(key in value)))
    fail(`${label} contains missing or unexpected fields`);
}
function str(value: unknown, label: string, max = 512): string {
  if (typeof value !== 'string' || !value.trim() || value.length > max)
    fail(`${label} must be a non-empty string up to ${max} characters`);
  return value.trim();
}
function uint(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0)
    fail(`${label} must be a non-negative safe integer`);
  return value;
}
function knownOrMissing(value: unknown, label: string): Known<number> | Missing {
  if (!isRecord(value)) fail(`${label} must be an object`);
  if (value.kind === 'missing') {
    exactKeys(value, ['kind'], label);
    return { kind: 'missing' };
  }
  if (value.kind === 'known') {
    exactKeys(value, ['kind', 'value'], label);
    return { kind: 'known', value: uint(value.value, `${label}.value`) };
  }
  return fail(`${label}.kind must be known or missing`);
}
function parseRow(value: unknown): Row {
  if (!isRecord(value)) fail('entry must be an object');
  exactKeys(
    value,
    [
      'queue',
      'consumer',
      'replica',
      'revision',
      'location',
      'prefetch',
      'residentBytesPerMessage',
      'independentWindows',
      'prefetchWindowId',
      'budgetScope',
      'budgetScopeId',
      'budget',
    ],
    'entry',
  );
  for (const key of ['queue', 'consumer', 'location', 'prefetch'])
    if (!isRecord(value[key])) fail(`entry.${key} must be an object`);
  const queue = value.queue as Record<string, unknown>;
  const consumer = value.consumer as Record<string, unknown>;
  const location = value.location as Record<string, unknown>;
  const prefetch = value.prefetch as Record<string, unknown>;
  exactKeys(queue, ['scope', 'name'], 'queue');
  exactKeys(consumer, ['group', 'name'], 'consumer');
  if (
    Object.keys(location).some((key) => key !== 'file' && key !== 'line') ||
    !('file' in location)
  )
    fail('location contains missing or unexpected fields');
  const parsedLocation = {
    file: str(location.file, 'location.file', 1024),
    ...(location.line === undefined ? {} : { line: uint(location.line, 'location.line') }),
  };
  if (parsedLocation.line === 0) fail('location.line must be positive');
  let parsedPrefetch: Prefetch;
  if (prefetch.kind === 'unknown') {
    exactKeys(prefetch, ['kind'], 'prefetch');
    parsedPrefetch = { kind: 'unknown' };
  } else if (prefetch.kind === 'finite' || prefetch.kind === 'unbounded') {
    exactKeys(
      prefetch,
      prefetch.kind === 'finite' ? ['kind', 'value', 'semantics'] : ['kind', 'semantics'],
      'prefetch',
    );
    if (!['per-consumer', 'per-channel', 'unknown'].includes(String(prefetch.semantics)))
      fail('prefetch.semantics is unsupported');
    parsedPrefetch =
      prefetch.kind === 'finite'
        ? {
            kind: 'finite',
            value: uint(prefetch.value, 'prefetch.value'),
            semantics: prefetch.semantics as 'per-consumer' | 'per-channel' | 'unknown',
          }
        : {
            kind: 'unbounded',
            semantics: prefetch.semantics as 'per-consumer' | 'per-channel' | 'unknown',
          };
  } else return fail('prefetch.kind is unsupported');
  if (value.budgetScope !== 'process' && value.budgetScope !== 'channel')
    fail('budgetScope must be process or channel');
  return {
    queue: { scope: str(queue.scope, 'queue.scope'), name: str(queue.name, 'queue.name') },
    consumer: {
      group: str(consumer.group, 'consumer.group'),
      name: str(consumer.name, 'consumer.name'),
    },
    replica: str(value.replica, 'replica'),
    revision: str(value.revision, 'revision', 256),
    location: parsedLocation,
    prefetch: parsedPrefetch,
    residentBytesPerMessage: knownOrMissing(
      value.residentBytesPerMessage,
      'residentBytesPerMessage',
    ),
    independentWindows: knownOrMissing(value.independentWindows, 'independentWindows'),
    prefetchWindowId: str(value.prefetchWindowId, 'prefetchWindowId'),
    budgetScope: value.budgetScope,
    budgetScopeId: str(value.budgetScopeId, 'budgetScopeId'),
    budget: knownOrMissing(value.budget, 'budget'),
  };
}
const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** Compare normalized queue prefetch windows with explicit per-process or per-channel byte budgets. */
export function reviewQueuePrefetchMemoryFit(input: unknown): {
  readonly observations: readonly QueuePrefetchMemoryFitObservation[];
} {
  if (!isRecord(input)) fail('input must be an object');
  exactKeys(input, ['entries'], 'input');
  if (!Array.isArray(input.entries) || input.entries.length > 1000)
    fail('entries must contain at most 1,000 rows');
  const rows = input.entries.map(parseRow);
  const revisions = new Set(rows.map((row) => row.revision));
  if (revisions.size > 1) fail('entries contain mixed revisions');
  const scopeKey = (row: Row) => JSON.stringify([row.budgetScope, row.budgetScopeId, row.replica]);
  const groups = new Map<string, Row[]>();
  for (const row of rows) groups.set(scopeKey(row), [...(groups.get(scopeKey(row)) ?? []), row]);
  const observations: QueuePrefetchMemoryFitObservation[] = [];
  for (const group of groups.values()) {
    const first = group[0]!;
    const sources = group
      .map(({ location }) => location)
      .sort((a, b) => cmp(a.file, b.file) || (a.line ?? 0) - (b.line ?? 0));
    const add = (
      code: QueuePrefetchMemoryFitObservation['code'],
      explanation: string,
      extra: Partial<QueuePrefetchMemoryFitObservation> = {},
    ) =>
      observations.push({
        code,
        scope: first.budgetScope,
        scopeId: first.budgetScopeId,
        replica: first.replica,
        revision: first.revision,
        sources,
        evidenceLevel: 'model_inferred',
        explanation,
        ...extra,
      });
    const budgets = new Set(
      group.map((row) => (row.budget.kind === 'known' ? `known:${row.budget.value}` : 'missing')),
    );
    if (budgets.size > 1) {
      add(
        'conflicting-observations',
        'Entries in this budget scope disagree about the supplied byte budget.',
      );
      continue;
    }
    const budget = first.budget;
    if (budget.kind === 'missing') {
      add('budget-missing', 'No explicit finite byte budget is available for this scope.');
      continue;
    }
    const windowMap = new Map<string, Row[]>();
    for (const row of group) {
      const key =
        row.prefetch.kind !== 'unknown' && row.prefetch.semantics === 'per-channel'
          ? `channel:${row.prefetchWindowId}`
          : `consumer:${JSON.stringify([row.queue.scope, row.queue.name, row.consumer.group, row.consumer.name, row.prefetchWindowId])}`;
      windowMap.set(key, [...(windowMap.get(key) ?? []), row]);
    }
    let total = 0n;
    let unknownSize = false;
    let unknownWindows = false;
    for (const windowRows of windowMap.values()) {
      const row = windowRows[0]!;
      if (
        windowRows.some(
          (item) =>
            JSON.stringify(item.prefetch) !== JSON.stringify(row.prefetch) ||
            JSON.stringify(item.residentBytesPerMessage) !==
              JSON.stringify(row.residentBytesPerMessage) ||
            JSON.stringify(item.independentWindows) !== JSON.stringify(row.independentWindows),
        )
      ) {
        add(
          'conflicting-observations',
          'Entries assigned to one prefetch window contain conflicting normalized observations.',
        );
        unknownWindows = true;
        break;
      }
      if (row.prefetch.kind === 'unbounded') {
        add(
          'unbounded-prefetch',
          'An unbounded prefetch window cannot be proven to fit a finite byte budget.',
        );
        unknownWindows = true;
        break;
      }
      if (row.prefetch.kind === 'unknown' || row.prefetch.semantics === 'unknown') {
        add(
          'semantics-unknown',
          'Prefetch window semantics are unspecified, so the number of buffered windows cannot be inferred.',
        );
        unknownWindows = true;
        break;
      }
      if (row.residentBytesPerMessage.kind === 'missing') {
        add(
          'resident-size-missing',
          'Maximum resident bytes per message are missing for a prefetch window.',
        );
        unknownSize = true;
        break;
      }
      if (row.independentWindows.kind === 'missing') {
        add('window-count-missing', 'The number of independent prefetch windows is missing.');
        unknownWindows = true;
        break;
      }
      total +=
        BigInt(row.prefetch.value) *
        BigInt(row.residentBytesPerMessage.value) *
        BigInt(row.independentWindows.value);
    }
    if (unknownSize || unknownWindows) continue;
    const budgetBig = BigInt(budget.value);
    if (total > budgetBig)
      add(
        'budget-exceeded',
        'The exact worst-case buffered footprint exceeds the supplied budget.',
        {
          bufferedBytes: total.toString(),
          budgetBytes: budget.value,
          excessBytes: (total - budgetBig).toString(),
        },
      );
    else
      add(
        'within-budget',
        'The exact worst-case buffered footprint is within the supplied budget, including equality.',
        { bufferedBytes: total.toString(), budgetBytes: budget.value },
      );
  }
  return {
    observations: observations.sort(
      (a, b) =>
        cmp(a.scope, b.scope) ||
        cmp(a.scopeId, b.scopeId) ||
        cmp(a.replica, b.replica) ||
        cmp(a.code, b.code),
    ),
  };
}
