export type CacheExpiryRefreshResetCode =
  | 'at-limit'
  | 'over-limit'
  | 'sliding-without-cap'
  | 'expiry-not-comparable'
  | 'missing-setting'
  | 'missing-requirement'
  | 'conflicting-settings'
  | 'conflicting-requirements';

interface Source {
  readonly file: string;
  readonly line?: number;
}

type AbsoluteCap =
  { readonly state: 'finite'; readonly seconds: number } | { readonly state: 'absent' | 'unknown' };
type Expiry =
  | { readonly mode: 'fixed'; readonly seconds: number }
  | {
      readonly mode: 'sliding';
      readonly seconds: number;
      readonly absoluteCap: AbsoluteCap;
      readonly refreshEnabled: boolean;
    }
  | { readonly mode: 'unknown' };
type RequirementValue =
  { readonly state: 'finite'; readonly seconds: number } | { readonly state: 'unknown' };

interface SettingEntry {
  readonly environment: string;
  readonly resource: string;
  readonly expiry: Expiry;
  readonly source: Source;
}
interface RequirementEntry {
  readonly environment: string;
  readonly resource: string;
  readonly maxLifetime: RequirementValue;
  readonly source: Source;
}

export interface CacheExpiryRefreshResetObservation {
  readonly code: CacheExpiryRefreshResetCode;
  readonly environment: string;
  readonly resource: string;
  readonly configuredSeconds?: number;
  readonly requiredMaxSeconds?: number;
  readonly sources: readonly {
    readonly role: 'setting' | 'requirement';
    readonly file: string;
    readonly line?: number;
  }[];
  readonly evidenceLevel: 'model_inferred';
}

export interface CacheExpiryRefreshResetResult {
  readonly unit: 'seconds';
  readonly observations: CacheExpiryRefreshResetObservation[];
}

const MAX_ENTRIES = 1000;
const MAX_IDENTITY_LENGTH = 128;
const MAX_FILE_LENGTH = 1024;
const IDENTITY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.:-]*$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function fail(): never {
  throw new Error('invalid normalized cache expiry refresh input');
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
  if (!isRecord(value) || Object.keys(value).some((key) => key !== 'file' && key !== 'line'))
    fail();
  if (typeof value.file !== 'string' || value.file.length > MAX_FILE_LENGTH || !value.file.trim())
    fail();
  if (value.line !== undefined && (!Number.isSafeInteger(value.line) || (value.line as number) < 1))
    fail();
  return { file: value.file, ...(value.line === undefined ? {} : { line: value.line as number }) };
}
function positiveSeconds(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) fail();
  return value;
}
function parseAbsoluteCap(value: unknown): AbsoluteCap {
  if (!isRecord(value)) fail();
  if (value.state === 'finite' && Object.keys(value).length === 2 && 'seconds' in value) {
    return { state: 'finite', seconds: positiveSeconds(value.seconds) };
  }
  if ((value.state === 'absent' || value.state === 'unknown') && Object.keys(value).length === 1) {
    return { state: value.state };
  }
  return fail();
}
function parseExpiry(value: unknown): Expiry {
  if (!isRecord(value)) fail();
  if (value.mode === 'fixed' && Object.keys(value).length === 2 && 'seconds' in value) {
    return { mode: 'fixed', seconds: positiveSeconds(value.seconds) };
  }
  if (value.mode === 'unknown' && Object.keys(value).length === 1) return { mode: 'unknown' };
  if (
    value.mode === 'sliding' &&
    Object.keys(value).length === 4 &&
    'seconds' in value &&
    typeof value.refreshEnabled === 'boolean'
  ) {
    return {
      mode: 'sliding',
      seconds: positiveSeconds(value.seconds),
      absoluteCap: parseAbsoluteCap(value.absoluteCap),
      refreshEnabled: value.refreshEnabled,
    };
  }
  return fail();
}
function parseRequirement(value: unknown): RequirementValue {
  if (!isRecord(value)) fail();
  if (value.state === 'finite' && Object.keys(value).length === 2 && 'seconds' in value) {
    return { state: 'finite', seconds: positiveSeconds(value.seconds) };
  }
  if (value.state === 'unknown' && Object.keys(value).length === 1) return { state: 'unknown' };
  return fail();
}
function parseEntries(
  value: unknown,
  role: 'setting' | 'requirement',
): (SettingEntry | RequirementEntry)[] {
  if (!Array.isArray(value) || value.length > MAX_ENTRIES) fail();
  return value.map((entry) => {
    const field = role === 'setting' ? 'expiry' : 'maxLifetime';
    if (
      !isRecord(entry) ||
      Object.keys(entry).some((key) => !['environment', 'resource', field, 'source'].includes(key))
    )
      fail();
    if (!validIdentity(entry.environment) || !validIdentity(entry.resource)) fail();
    const base = {
      environment: entry.environment,
      resource: entry.resource,
      source: parseSource(entry.source),
    };
    return role === 'setting'
      ? { ...base, expiry: parseExpiry(entry.expiry) }
      : { ...base, maxLifetime: parseRequirement(entry.maxLifetime) };
  });
}
function key(environment: string, resource: string): string {
  return JSON.stringify([environment, resource]);
}
function expirySignature(expiry: Expiry): string {
  return JSON.stringify(expiry);
}
function requirementSignature(value: RequirementValue): string {
  return value.state === 'finite' ? `finite:${value.seconds}` : value.state;
}

/** Compares normalized expiry bounds with declared maximum age since write, in seconds. */
export function reviewCacheExpiryRefreshReset(input: unknown): CacheExpiryRefreshResetResult {
  if (
    !isRecord(input) ||
    Object.keys(input).some((field) => field !== 'settings' && field !== 'requirements')
  )
    fail();
  const settings = new Map<string, SettingEntry[]>();
  const requirements = new Map<string, RequirementEntry[]>();
  for (const entry of parseEntries(input.settings, 'setting') as SettingEntry[]) {
    const id = key(entry.environment, entry.resource);
    settings.set(id, [...(settings.get(id) ?? []), entry]);
  }
  for (const entry of parseEntries(input.requirements, 'requirement') as RequirementEntry[]) {
    const id = key(entry.environment, entry.resource);
    requirements.set(id, [...(requirements.get(id) ?? []), entry]);
  }
  const ids = [...new Set([...settings.keys(), ...requirements.keys()])].sort(compare);
  const observations: CacheExpiryRefreshResetObservation[] = [];
  for (const id of ids) {
    const declared = settings.get(id) ?? [];
    const required = requirements.get(id) ?? [];
    const first = declared[0] ?? required[0]!;
    const sources = [
      ...declared.map(({ source }) => ({ role: 'setting' as const, ...source })),
      ...required.map(({ source }) => ({ role: 'requirement' as const, ...source })),
    ].sort(
      (a, b) => compare(a.file, b.file) || (a.line ?? 0) - (b.line ?? 0) || compare(a.role, b.role),
    );
    const add = (
      code: CacheExpiryRefreshResetCode,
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

    if (new Set(declared.map(({ expiry }) => expirySignature(expiry))).size > 1) {
      add('conflicting-settings');
      continue;
    }
    if (new Set(required.map(({ maxLifetime }) => requirementSignature(maxLifetime))).size > 1) {
      add('conflicting-requirements');
      continue;
    }
    if (!declared.length) {
      add('missing-setting');
      continue;
    }
    if (!required.length) {
      add('missing-requirement');
      continue;
    }
    const expiry = declared[0]!.expiry;
    const maximum = required[0]!.maxLifetime;
    if (expiry.mode === 'unknown' || maximum.state !== 'finite') {
      add('expiry-not-comparable');
      continue;
    }
    if (
      expiry.mode === 'sliding' &&
      expiry.refreshEnabled &&
      expiry.absoluteCap.state === 'absent'
    ) {
      add('sliding-without-cap', undefined, maximum.seconds);
      continue;
    }
    if (
      expiry.mode === 'sliding' &&
      expiry.refreshEnabled &&
      expiry.absoluteCap.state === 'unknown'
    ) {
      add('expiry-not-comparable');
      continue;
    }
    const bound =
      expiry.mode === 'fixed' || !expiry.refreshEnabled
        ? expiry.seconds
        : expiry.absoluteCap.state === 'finite'
          ? expiry.absoluteCap.seconds
          : undefined;
    if (bound === undefined) {
      add('expiry-not-comparable');
      continue;
    }
    if (bound === maximum.seconds) add('at-limit', bound, maximum.seconds);
    else if (bound > maximum.seconds) add('over-limit', bound, maximum.seconds);
  }
  return { unit: 'seconds', observations };
}
