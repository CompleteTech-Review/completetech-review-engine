export type CacheNegativeExpiryObservationCode =
  | 'miss-at-limit'
  | 'miss-over-limit'
  | 'indefinite-retention'
  | 'invalidation-unknown'
  | 'not-comparable'
  | 'missing-policy'
  | 'missing-limit'
  | 'conflicting-policies'
  | 'conflicting-limits';

export type NegativeCacheRetentionState = 'finite' | 'disabled' | 'indefinite' | 'unknown';
export type CreateInvalidationState = 'bypass' | 'guaranteed-invalidation' | 'none' | 'unknown';

interface Source {
  readonly file: string;
  readonly line?: number;
}

type RetentionValue =
  | { readonly state: 'finite'; readonly seconds: number }
  | { readonly state: 'disabled' }
  | { readonly state: 'indefinite' }
  | { readonly state: 'unknown' };

type VisibilityLimitValue =
  { readonly state: 'finite'; readonly seconds: number } | { readonly state: 'unknown' };

type InvalidationValue = { readonly state: CreateInvalidationState };

type EntryScope = { readonly kind: 'default' } | { readonly kind: 'key'; readonly key: string };

interface PolicyEntry {
  readonly environment: string;
  readonly keySpace: string;
  readonly scope: EntryScope;
  readonly hitTtl?: RetentionValue;
  readonly missRetention: RetentionValue;
  readonly invalidation: InvalidationValue;
  readonly source: Source;
}

interface LimitEntry {
  readonly environment: string;
  readonly keySpace: string;
  readonly scope: EntryScope;
  readonly maxVisibilityDelay: VisibilityLimitValue;
  readonly source: Source;
}

export interface CacheNegativeExpirySource {
  readonly role: 'default-policy' | 'override-policy' | 'visibility-limit';
  readonly file: string;
  readonly line?: number;
}

export interface CacheNegativeExpiryObservation {
  readonly code: CacheNegativeExpiryObservationCode;
  readonly environment: string;
  readonly keySpace: string;
  readonly policyScope: 'default' | 'override';
  readonly key?: string;
  readonly effectiveMissState?: NegativeCacheRetentionState;
  readonly effectiveMissSeconds?: number;
  readonly hitTtlSeconds?: number;
  readonly maxVisibilityDelaySeconds?: number;
  readonly invalidationState?: CreateInvalidationState;
  readonly sources: readonly CacheNegativeExpirySource[];
  readonly evidenceLevel: 'model_inferred';
}

export interface CacheNegativeExpiryResult {
  readonly unit: 'seconds';
  readonly observations: readonly CacheNegativeExpiryObservation[];
}

const MAX_ENTRIES = 1000;
const MAX_OBSERVATIONS = 1000;
const MAX_IDENTITY_LENGTH = 128;
const MAX_FILE_LENGTH = 1024;
const IDENTITY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.:-]*$/;
const INVALID_INPUT_ERROR = 'invalid normalized cache negative expiry input';

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function fail(): never {
  throw new Error(INVALID_INPUT_ERROR);
}

function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function validIdentity(value: unknown): value is string {
  return (
    typeof value === 'string' && value.length <= MAX_IDENTITY_LENGTH && IDENTITY_PATTERN.test(value)
  );
}

function parseSource(value: unknown): Source {
  if (!isRecord(value) || Object.keys(value).some((key) => key !== 'file' && key !== 'line')) {
    fail();
  }
  if (typeof value.file !== 'string' || value.file.length > MAX_FILE_LENGTH || !value.file.trim()) {
    fail();
  }
  if (
    value.line !== undefined &&
    (!Number.isSafeInteger(value.line) || (value.line as number) < 1)
  ) {
    fail();
  }
  return {
    file: value.file,
    ...(value.line === undefined ? {} : { line: value.line as number }),
  };
}

function parsePositiveSeconds(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) {
    fail();
  }
  return value;
}

function parseRetention(value: unknown): RetentionValue {
  if (!isRecord(value)) fail();
  const keys = Object.keys(value);
  if (value.state === 'finite' && keys.length === 2 && 'seconds' in value) {
    return { state: 'finite', seconds: parsePositiveSeconds(value.seconds) };
  }
  if (
    (value.state === 'disabled' || value.state === 'indefinite' || value.state === 'unknown') &&
    keys.length === 1
  ) {
    return { state: value.state };
  }
  return fail();
}

function parseVisibilityLimit(value: unknown): VisibilityLimitValue {
  if (!isRecord(value)) fail();
  const keys = Object.keys(value);
  if (value.state === 'finite' && keys.length === 2 && 'seconds' in value) {
    return { state: 'finite', seconds: parsePositiveSeconds(value.seconds) };
  }
  if (value.state === 'unknown' && keys.length === 1) {
    return { state: 'unknown' };
  }
  return fail();
}

function parseInvalidation(value: unknown): InvalidationValue {
  if (!isRecord(value)) fail();
  const keys = Object.keys(value);
  if (
    keys.length === 1 &&
    (value.state === 'bypass' ||
      value.state === 'guaranteed-invalidation' ||
      value.state === 'none' ||
      value.state === 'unknown')
  ) {
    return { state: value.state };
  }
  return fail();
}

function parseScope(value: unknown, allowOmitted: boolean): EntryScope {
  if (value === undefined && allowOmitted) {
    return { kind: 'default' };
  }
  if (!isRecord(value)) fail();
  const keys = Object.keys(value);
  if (value.kind === 'default' && keys.length === 1) {
    return { kind: 'default' };
  }
  if (value.kind === 'key' && keys.length === 2 && validIdentity(value.key)) {
    return { kind: 'key', key: value.key };
  }
  return fail();
}

function parsePolicies(value: unknown): PolicyEntry[] {
  if (!Array.isArray(value) || value.length > MAX_ENTRIES) fail();
  const allowed = new Set([
    'environment',
    'keySpace',
    'scope',
    'hitTtl',
    'missRetention',
    'invalidation',
    'source',
  ]);
  return value.map((entry) => {
    if (!isRecord(entry) || Object.keys(entry).some((key) => !allowed.has(key))) {
      fail();
    }
    if (!validIdentity(entry.environment) || !validIdentity(entry.keySpace)) {
      fail();
    }
    return {
      environment: entry.environment,
      keySpace: entry.keySpace,
      scope: parseScope(entry.scope, false),
      ...(entry.hitTtl === undefined ? {} : { hitTtl: parseRetention(entry.hitTtl) }),
      missRetention: parseRetention(entry.missRetention),
      invalidation: parseInvalidation(entry.invalidation),
      source: parseSource(entry.source),
    };
  });
}

function parseLimits(value: unknown): LimitEntry[] {
  if (!Array.isArray(value) || value.length > MAX_ENTRIES) fail();
  const allowed = new Set(['environment', 'keySpace', 'scope', 'maxVisibilityDelay', 'source']);
  return value.map((entry) => {
    if (!isRecord(entry) || Object.keys(entry).some((key) => !allowed.has(key))) {
      fail();
    }
    if (!validIdentity(entry.environment) || !validIdentity(entry.keySpace)) {
      fail();
    }
    return {
      environment: entry.environment,
      keySpace: entry.keySpace,
      scope: parseScope(entry.scope, true),
      maxVisibilityDelay: parseVisibilityLimit(entry.maxVisibilityDelay),
      source: parseSource(entry.source),
    };
  });
}

function targetId(environment: string, keySpace: string, key?: string): string {
  return JSON.stringify([environment, keySpace, key ?? null]);
}

function retentionSignature(value: RetentionValue | VisibilityLimitValue): string {
  return value.state === 'finite' ? `finite:${value.seconds}` : value.state;
}

function policySignature(entry: PolicyEntry): string {
  return JSON.stringify([
    retentionSignature(entry.missRetention),
    entry.hitTtl === undefined ? null : retentionSignature(entry.hitTtl),
    entry.invalidation.state,
  ]);
}

interface TargetInfo {
  readonly environment: string;
  readonly keySpace: string;
  readonly key?: string;
}

/**
 * Compares caller-normalized negative cache retention policies (inherited defaults and per-key
 * overrides) against explicit maximum visibility delay limits for newly created records in seconds.
 * Tagged states distinguish disabled negative caching from indefinite retention, and zero is
 * rejected rather than interpreted.
 */
export function reviewCacheNegativeExpiry(input: unknown): CacheNegativeExpiryResult {
  if (
    !isRecord(input) ||
    Object.keys(input).some((key) => key !== 'policies' && key !== 'visibilityLimits')
  ) {
    fail();
  }

  const policiesByTarget = new Map<string, PolicyEntry[]>();
  const limitsByTarget = new Map<string, LimitEntry[]>();
  const targets = new Map<string, TargetInfo>();

  const register = (environment: string, keySpace: string, key?: string): string => {
    const id = targetId(environment, keySpace, key);
    if (!targets.has(id)) {
      if (targets.size >= MAX_OBSERVATIONS) {
        fail();
      }
      targets.set(id, {
        environment,
        keySpace,
        ...(key === undefined ? {} : { key }),
      });
    }
    return id;
  };

  for (const policy of parsePolicies(input.policies)) {
    const key = policy.scope.kind === 'key' ? policy.scope.key : undefined;
    const id = register(policy.environment, policy.keySpace, key);
    policiesByTarget.set(id, [...(policiesByTarget.get(id) ?? []), policy]);
  }

  for (const limit of parseLimits(input.visibilityLimits)) {
    const key = limit.scope.kind === 'key' ? limit.scope.key : undefined;
    const id = register(limit.environment, limit.keySpace, key);
    limitsByTarget.set(id, [...(limitsByTarget.get(id) ?? []), limit]);
  }

  const orderedTargets = [...targets.values()].sort(
    (a, b) =>
      compare(a.environment, b.environment) ||
      compare(a.keySpace, b.keySpace) ||
      compare(a.key ?? '', b.key ?? ''),
  );

  const observations: CacheNegativeExpiryObservation[] = [];

  for (const target of orderedTargets) {
    const exactId = targetId(target.environment, target.keySpace, target.key);
    const defaultId = targetId(target.environment, target.keySpace);

    const exactPolicies = policiesByTarget.get(exactId) ?? [];
    const exactLimits = limitsByTarget.get(exactId) ?? [];

    const usedOverride = target.key !== undefined && exactPolicies.length > 0;
    const applicablePolicies =
      exactPolicies.length > 0
        ? exactPolicies
        : target.key !== undefined
          ? (policiesByTarget.get(defaultId) ?? [])
          : [];
    const applicableLimits =
      exactLimits.length > 0
        ? exactLimits
        : target.key !== undefined
          ? (limitsByTarget.get(defaultId) ?? [])
          : [];

    const sources: CacheNegativeExpirySource[] = [
      ...applicablePolicies.map((item) => ({
        role:
          item.scope.kind === 'key' ? ('override-policy' as const) : ('default-policy' as const),
        ...item.source,
      })),
      ...applicableLimits.map((item) => ({
        role: 'visibility-limit' as const,
        ...item.source,
      })),
    ].sort(
      (a, b) => compare(a.file, b.file) || (a.line ?? 0) - (b.line ?? 0) || compare(a.role, b.role),
    );

    const add = (
      code: CacheNegativeExpiryObservationCode,
      extra: Omit<
        CacheNegativeExpiryObservation,
        'code' | 'environment' | 'keySpace' | 'policyScope' | 'key' | 'sources' | 'evidenceLevel'
      > = {},
    ) => {
      observations.push({
        code,
        environment: target.environment,
        keySpace: target.keySpace,
        policyScope: usedOverride ? 'override' : 'default',
        ...(target.key === undefined ? {} : { key: target.key }),
        ...extra,
        sources,
        evidenceLevel: 'model_inferred',
      });
    };

    if (new Set(applicablePolicies.map(policySignature)).size > 1) {
      add('conflicting-policies');
      continue;
    }
    if (
      new Set(applicableLimits.map((item) => retentionSignature(item.maxVisibilityDelay))).size > 1
    ) {
      add('conflicting-limits');
      continue;
    }
    if (applicablePolicies.length === 0) {
      add('missing-policy');
      continue;
    }
    if (applicableLimits.length === 0) {
      add('missing-limit');
      continue;
    }

    const policy = applicablePolicies[0]!;
    const limit = applicableLimits[0]!;
    const missRetention = policy.missRetention;
    const maxVisibilityDelay = limit.maxVisibilityDelay;

    if (missRetention.state === 'disabled') {
      continue;
    }
    if (
      policy.invalidation.state === 'bypass' ||
      policy.invalidation.state === 'guaranteed-invalidation'
    ) {
      continue;
    }
    if (missRetention.state === 'unknown' || maxVisibilityDelay.state === 'unknown') {
      add('not-comparable', {
        effectiveMissState: missRetention.state,
        invalidationState: policy.invalidation.state,
      });
      continue;
    }

    const detail = {
      effectiveMissState: missRetention.state,
      ...(policy.hitTtl?.state === 'finite' ? { hitTtlSeconds: policy.hitTtl.seconds } : {}),
      maxVisibilityDelaySeconds: maxVisibilityDelay.seconds,
      invalidationState: policy.invalidation.state,
    };

    if (missRetention.state === 'indefinite') {
      add(
        policy.invalidation.state === 'unknown' ? 'invalidation-unknown' : 'indefinite-retention',
        detail,
      );
      continue;
    }

    const missSeconds = missRetention.seconds;
    const limitSeconds = maxVisibilityDelay.seconds;

    if (missSeconds === limitSeconds) {
      add('miss-at-limit', {
        ...detail,
        effectiveMissSeconds: missSeconds,
      });
    } else if (missSeconds > limitSeconds) {
      add(policy.invalidation.state === 'unknown' ? 'invalidation-unknown' : 'miss-over-limit', {
        ...detail,
        effectiveMissSeconds: missSeconds,
      });
    }
  }

  return { unit: 'seconds', observations };
}
