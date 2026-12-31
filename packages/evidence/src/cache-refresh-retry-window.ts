/** Offline comparison of bounded refresh retry schedules with stale-response windows. */
export const CACHE_REFRESH_RETRY_WINDOW_VERSION = '1.0.0';
const LIMIT = 1000;

type RecordValue = Record<string, unknown>;

export interface CacheRefreshRetryWindowObservation {
  readonly revision: string;
  readonly cacheKeyClass: string;
  readonly location: { readonly file: string; readonly line: number };
  readonly code: 'refresh-disabled' | 'fits' | 'retry-outside-window' | 'unknown';
  readonly evidenceLevel: 'model_inferred';
  readonly availableMilliseconds?: string;
  readonly firstRetryOutsideWindow?: number;
  readonly finishMilliseconds?: string;
  readonly reason?: 'unresolved-policy' | 'missing-duration' | 'unbounded-wait';
  readonly assumptions: readonly string[];
}

export interface CacheRefreshRetryWindowComparison {
  readonly cacheKeyClass: string;
  readonly fromRevision: string;
  readonly toRevision: string;
  readonly fromCode: CacheRefreshRetryWindowObservation['code'];
  readonly toCode: CacheRefreshRetryWindowObservation['code'];
  readonly changed: boolean;
  readonly fromLocation: CacheRefreshRetryWindowObservation['location'];
  readonly toLocation: CacheRefreshRetryWindowObservation['location'];
}

function isRecord(value: unknown): value is RecordValue {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function fail(message: string): never {
  throw new Error(`Invalid cache refresh retry window input: ${message}`);
}

function exactKeys(value: RecordValue, keys: readonly string[], label: string): void {
  if (Object.keys(value).length !== keys.length || keys.some((key) => !(key in value))) {
    fail(`${label} contains missing or unexpected fields`);
  }
}

function string(value: unknown, label: string, max = 256): string {
  if (typeof value !== 'string' || !value.trim() || value.length > max) {
    fail(`${label} must be a non-empty string up to ${max} characters`);
  }
  return value.trim();
}

function duration(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function location(value: unknown, label: string): { file: string; line: number } {
  if (!isRecord(value)) fail(`${label} must be an object`);
  exactKeys(value, ['file', 'line'], label);
  const file = string(value.file, `${label}.file`, 1024);
  if (!Number.isSafeInteger(value.line) || (value.line as number) < 1) {
    fail(`${label}.line must be a positive safe integer`);
  }
  return { file, line: value.line as number };
}

/** Compare caller-normalized cache policies across ordered revisions. */
export function reviewCacheRefreshRetryWindows(input: unknown): {
  readonly validatorVersion: typeof CACHE_REFRESH_RETRY_WINDOW_VERSION;
  readonly observations: readonly CacheRefreshRetryWindowObservation[];
  readonly comparisons: readonly CacheRefreshRetryWindowComparison[];
} {
  if (!isRecord(input)) fail('input must be an object');
  exactKeys(input, ['revisions'], 'input');
  if (!Array.isArray(input.revisions) || input.revisions.length > LIMIT) fail('invalid revisions');

  const observations: CacheRefreshRetryWindowObservation[] = [];
  const byRevision = new Map<string, Map<string, CacheRefreshRetryWindowObservation>>();
  for (const [revisionIndex, revisionInput] of input.revisions.entries()) {
    if (!isRecord(revisionInput)) fail('revision must be an object');
    exactKeys(revisionInput, ['revision', 'caches'], 'revision');
    const revision = string(revisionInput.revision, 'revision.revision');
    if (!Array.isArray(revisionInput.caches) || revisionInput.caches.length > LIMIT) {
      fail('revision.caches must be a bounded array');
    }
    const classes = new Map<string, CacheRefreshRetryWindowObservation>();
    for (const cache of revisionInput.caches) {
      if (!isRecord(cache)) fail('cache must be an object');
      exactKeys(cache, ['cacheKeyClass', 'location', 'refresh'], 'cache');
      const cacheKeyClass = string(cache.cacheKeyClass, 'cache.cacheKeyClass');
      if (classes.has(cacheKeyClass)) fail('cache key classes must be unique within a revision');
      const source = location(cache.location, 'cache.location');
      if (!isRecord(cache.refresh)) fail('cache.refresh must be an object');
      const refresh = cache.refresh;
      const common = {
        revision,
        cacheKeyClass,
        location: source,
        evidenceLevel: 'model_inferred' as const,
        assumptions: [
          'All durations are caller-normalized milliseconds and are policy bounds, not measured latency.',
          'The effective refresh lead and stale allowance are additive available time for the retry schedule.',
          'Attempt durations and backoffs are treated as worst-case sequential waits.',
        ],
      };
      let observation: CacheRefreshRetryWindowObservation;
      if (refresh.state === 'disabled') {
        exactKeys(refresh, ['state'], 'cache.refresh');
        observation = { ...common, code: 'refresh-disabled' };
      } else if (refresh.state !== 'enabled') {
        fail('cache.refresh.state must be enabled or disabled');
      } else {
        exactKeys(
          refresh,
          [
            'state',
            'policyResolved',
            'effectiveRefreshLeadMs',
            'staleAllowanceMs',
            'attemptDurationBoundsMs',
            'consecutiveBackoffsMs',
          ],
          'cache.refresh',
        );
        const attempts = refresh.attemptDurationBoundsMs;
        const backoffs = refresh.consecutiveBackoffsMs;
        if (attempts !== undefined && (!Array.isArray(attempts) || attempts.length > LIMIT))
          fail('invalid attempt duration bounds');
        if (backoffs !== undefined && (!Array.isArray(backoffs) || backoffs.length > LIMIT))
          fail('invalid consecutive backoffs');
        if (
          Array.isArray(attempts) &&
          attempts.some((value) => value !== undefined && !duration(value))
        )
          fail('attempt durations must be non-negative safe integers');
        if (
          Array.isArray(backoffs) &&
          backoffs.some((value) => value !== undefined && !duration(value))
        )
          fail('backoffs must be non-negative safe integers');
        const reason: CacheRefreshRetryWindowObservation['reason'] =
          refresh.policyResolved !== true
            ? 'unresolved-policy'
            : !Array.isArray(attempts) ||
                attempts.length === 0 ||
                !Array.isArray(backoffs) ||
                backoffs.length !== attempts.length - 1 ||
                !duration(refresh.effectiveRefreshLeadMs) ||
                !duration(refresh.staleAllowanceMs)
              ? 'missing-duration'
              : attempts.some((value) => value === undefined) ||
                  backoffs.some((value) => value === undefined)
                ? 'unbounded-wait'
                : undefined;
        if (reason) {
          observation = { ...common, code: 'unknown', reason };
        } else {
          const available =
            BigInt(refresh.effectiveRefreshLeadMs as number) +
            BigInt(refresh.staleAllowanceMs as number);
          let elapsed = 0n;
          let outside: { retry: number; finish: bigint } | undefined;
          for (let i = 0; i < attempts!.length; i++) {
            if (i > 0) elapsed += BigInt(backoffs![i - 1] as number);
            elapsed += BigInt(attempts![i] as number);
            if (i > 0 && outside === undefined && elapsed > available)
              outside = { retry: i, finish: elapsed };
          }
          observation = outside
            ? {
                ...common,
                code: 'retry-outside-window',
                availableMilliseconds: available.toString(),
                firstRetryOutsideWindow: outside.retry,
                finishMilliseconds: outside.finish.toString(),
              }
            : {
                ...common,
                code: 'fits',
                availableMilliseconds: available.toString(),
                finishMilliseconds: elapsed.toString(),
              };
        }
      }
      classes.set(cacheKeyClass, observation);
      observations.push(observation);
    }
    byRevision.set(revision, classes);
    if (
      revisionIndex > 0 &&
      input.revisions
        .slice(0, revisionIndex)
        .some((prior) => isRecord(prior) && prior.revision === revision)
    )
      fail('revision identifiers must be unique');
  }

  const comparisons: CacheRefreshRetryWindowComparison[] = [];
  for (let i = 1; i < input.revisions.length; i++) {
    const fromRevision = string(
      (input.revisions[i - 1] as RecordValue).revision,
      'revision.revision',
    );
    const toRevision = string((input.revisions[i] as RecordValue).revision, 'revision.revision');
    const from = byRevision.get(fromRevision)!;
    const to = byRevision.get(toRevision)!;
    for (const [cacheKeyClass, before] of from) {
      const after = to.get(cacheKeyClass);
      if (!after) continue;
      comparisons.push({
        cacheKeyClass,
        fromRevision,
        toRevision,
        fromCode: before.code,
        toCode: after.code,
        changed: before.code !== after.code,
        fromLocation: before.location,
        toLocation: after.location,
      });
    }
  }
  return { validatorVersion: CACHE_REFRESH_RETRY_WINDOW_VERSION, observations, comparisons };
}
