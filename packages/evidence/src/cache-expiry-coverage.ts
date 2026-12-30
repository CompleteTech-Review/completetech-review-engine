export type CacheExpiryObservationCode =
  | 'at-limit'
  | 'over-limit'
  | 'expiry-disabled'
  | 'expiry-not-comparable'
  | 'missing-setting'
  | 'missing-requirement'
  | 'conflicting-settings'
  | 'conflicting-requirements';

interface Source {
  readonly file: string;
  readonly line?: number;
}

type ExpiryValue =
  | { readonly state: 'finite'; readonly seconds: number }
  | { readonly state: 'disabled' | 'unknown' };

type RequirementValue =
  { readonly state: 'finite'; readonly seconds: number } | { readonly state: 'unknown' };

interface SettingEntry {
  readonly environment: string;
  readonly resource: string;
  readonly expiry: ExpiryValue;
  readonly source: Source;
}

interface RequirementEntry {
  readonly environment: string;
  readonly resource: string;
  readonly maxLifetime: RequirementValue;
  readonly source: Source;
}

export interface CacheExpirySource {
  readonly role: 'setting' | 'requirement';
  readonly file: string;
  readonly line?: number;
}

export interface CacheExpiryObservation {
  readonly code: CacheExpiryObservationCode;
  readonly environment: string;
  readonly resource: string;
  readonly configuredSeconds?: number;
  readonly requiredMaxSeconds?: number;
  readonly sources: readonly CacheExpirySource[];
  readonly evidenceLevel: 'model_inferred';
}

export interface CacheExpiryReviewResult {
  readonly unit: 'seconds';
  readonly observations: CacheExpiryObservation[];
}

const MAX_ENTRIES = 1000;
const MAX_IDENTITY_LENGTH = 128;
const MAX_FILE_LENGTH = 1024;
const IDENTITY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.:-]*$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function fail(): never {
  throw new Error('invalid normalized cache expiry input');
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

function parseExpiry(value: unknown): ExpiryValue {
  if (!isRecord(value)) fail();
  const keys = Object.keys(value);
  if (value.state === 'finite' && keys.length === 2 && 'seconds' in value) {
    return { state: 'finite', seconds: parsePositiveSeconds(value.seconds) };
  }
  if ((value.state === 'disabled' || value.state === 'unknown') && keys.length === 1) {
    return { state: value.state };
  }
  return fail();
}

function parseRequirementValue(value: unknown): RequirementValue {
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

function parseSettings(value: unknown): SettingEntry[] {
  if (!Array.isArray(value) || value.length > MAX_ENTRIES) fail();
  return value.map((entry) => {
    if (
      !isRecord(entry) ||
      Object.keys(entry).some(
        (key) => !['environment', 'resource', 'expiry', 'source'].includes(key),
      )
    ) {
      fail();
    }
    if (!validIdentity(entry.environment) || !validIdentity(entry.resource)) fail();
    return {
      environment: entry.environment,
      resource: entry.resource,
      expiry: parseExpiry(entry.expiry),
      source: parseSource(entry.source),
    };
  });
}

function parseRequirements(value: unknown): RequirementEntry[] {
  if (!Array.isArray(value) || value.length > MAX_ENTRIES) fail();
  return value.map((entry) => {
    if (
      !isRecord(entry) ||
      Object.keys(entry).some(
        (key) => !['environment', 'resource', 'maxLifetime', 'source'].includes(key),
      )
    ) {
      fail();
    }
    if (!validIdentity(entry.environment) || !validIdentity(entry.resource)) fail();
    return {
      environment: entry.environment,
      resource: entry.resource,
      maxLifetime: parseRequirementValue(entry.maxLifetime),
      source: parseSource(entry.source),
    };
  });
}

function groupKey(environment: string, resource: string): string {
  return JSON.stringify([environment, resource]);
}

function signature(value: ExpiryValue | RequirementValue): string {
  return value.state === 'finite' ? `finite:${value.seconds}` : value.state;
}

/**
 * Compares caller-normalized cache expiry settings to explicit maximum lifetime requirements
 * in seconds, keyed by environment and resource. Zero is rejected as an invalid duration so
 * vendor-specific meanings of zero are never inferred.
 */
export function reviewCacheExpiry(input: unknown): CacheExpiryReviewResult {
  if (
    !isRecord(input) ||
    Object.keys(input).some((key) => key !== 'settings' && key !== 'requirements')
  ) {
    fail();
  }

  const settings = new Map<string, SettingEntry[]>();
  const requirements = new Map<string, RequirementEntry[]>();

  for (const item of parseSettings(input.settings)) {
    const id = groupKey(item.environment, item.resource);
    settings.set(id, [...(settings.get(id) ?? []), item]);
  }
  for (const item of parseRequirements(input.requirements)) {
    const id = groupKey(item.environment, item.resource);
    requirements.set(id, [...(requirements.get(id) ?? []), item]);
  }

  const ids = [...new Set([...settings.keys(), ...requirements.keys()])].sort(compare);
  const observations: CacheExpiryObservation[] = [];

  for (const id of ids) {
    const declared = settings.get(id) ?? [];
    const required = requirements.get(id) ?? [];
    const first = declared[0] ?? required[0]!;
    const sources: CacheExpirySource[] = [
      ...declared.map((item) => ({ role: 'setting' as const, ...item.source })),
      ...required.map((item) => ({ role: 'requirement' as const, ...item.source })),
    ].sort(
      (a, b) => compare(a.file, b.file) || (a.line ?? 0) - (b.line ?? 0) || compare(a.role, b.role),
    );

    const add = (
      code: CacheExpiryObservationCode,
      configuredSeconds?: number,
      requiredMaxSeconds?: number,
    ) =>
      observations.push({
        code,
        environment: first.environment,
        resource: first.resource,
        ...(configuredSeconds === undefined ? {} : { configuredSeconds }),
        ...(requiredMaxSeconds === undefined ? {} : { requiredMaxSeconds }),
        sources,
        evidenceLevel: 'model_inferred',
      });

    if (new Set(declared.map((item) => signature(item.expiry))).size > 1) {
      add('conflicting-settings');
      continue;
    }
    if (new Set(required.map((item) => signature(item.maxLifetime))).size > 1) {
      add('conflicting-requirements');
      continue;
    }
    if (declared.length === 0) {
      add('missing-setting');
      continue;
    }
    if (required.length === 0) {
      add('missing-requirement');
      continue;
    }

    const settingValue = declared[0]!.expiry;
    const reqValue = required[0]!.maxLifetime;

    if (settingValue.state === 'disabled') {
      add('expiry-disabled', undefined, reqValue.state === 'finite' ? reqValue.seconds : undefined);
      continue;
    }
    if (settingValue.state !== 'finite' || reqValue.state !== 'finite') {
      add('expiry-not-comparable');
      continue;
    }
    if (settingValue.seconds === reqValue.seconds) {
      add('at-limit', settingValue.seconds, reqValue.seconds);
    } else if (settingValue.seconds > reqValue.seconds) {
      add('over-limit', settingValue.seconds, reqValue.seconds);
    }
  }

  return { unit: 'seconds', observations };
}
