export type CacheStaleServingCode =
  | 'within-limit'
  | 'at-limit'
  | 'over-limit'
  | 'window-disabled'
  | 'window-unknown'
  | 'missing-setting'
  | 'missing-requirement'
  | 'conflicting-settings'
  | 'conflicting-requirements'
  | 'duration-overflow';

export type CacheStaleServingMode = 'freshness' | 'stale-while-revalidate' | 'stale-if-error';

interface Source {
  readonly file: string;
  readonly line?: number;
}

type WindowValue =
  | { readonly state: 'finite'; readonly seconds: number }
  | { readonly state: 'disabled' | 'unknown' };
type RequirementValue =
  { readonly state: 'finite'; readonly seconds: number } | { readonly state: 'unknown' };

interface SettingEntry {
  readonly environment: string;
  readonly resource: string;
  readonly freshness: WindowValue;
  readonly staleWhileRevalidate?: WindowValue;
  readonly staleIfError?: WindowValue;
  readonly source: Source;
}

interface RequirementEntry {
  readonly environment: string;
  readonly resource: string;
  readonly maxAge: RequirementValue;
  readonly source: Source;
}

export interface CacheStaleServingSource {
  readonly role: 'setting' | 'requirement';
  readonly file: string;
  readonly line?: number;
}

export interface CacheStaleServingObservation {
  readonly code: CacheStaleServingCode;
  readonly mode: CacheStaleServingMode;
  readonly environment: string;
  readonly resource: string;
  readonly configuredSeconds?: number;
  readonly totalMaxAgeSeconds?: number;
  readonly requiredMaxAgeSeconds?: number;
  readonly sources: readonly CacheStaleServingSource[];
  readonly evidenceLevel: 'model_inferred';
}

export interface CacheStaleServingReviewResult {
  readonly unit: 'seconds';
  readonly observations: CacheStaleServingObservation[];
}

const MAX_ENTRIES = 1000;
const MAX_IDENTITY_LENGTH = 128;
const MAX_FILE_LENGTH = 1024;
const IDENTITY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.:-]*$/;
const MODES: readonly CacheStaleServingMode[] = [
  'freshness',
  'stale-while-revalidate',
  'stale-if-error',
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function fail(): never {
  throw new Error('invalid normalized cache stale-serving input');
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
function parseSeconds(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) fail();
  return value;
}
function parseWindow(value: unknown): WindowValue {
  if (!isRecord(value)) fail();
  const keys = Object.keys(value);
  if (value.state === 'finite' && keys.length === 2 && 'seconds' in value) {
    return { state: 'finite', seconds: parseSeconds(value.seconds) };
  }
  if ((value.state === 'disabled' || value.state === 'unknown') && keys.length === 1)
    return { state: value.state };
  return fail();
}
function parseRequirement(value: unknown): RequirementValue {
  if (!isRecord(value)) fail();
  const keys = Object.keys(value);
  if (value.state === 'finite' && keys.length === 2 && 'seconds' in value) {
    return { state: 'finite', seconds: parseSeconds(value.seconds) };
  }
  if (value.state === 'unknown' && keys.length === 1) return { state: 'unknown' };
  return fail();
}
function parseSettings(value: unknown): SettingEntry[] {
  if (!Array.isArray(value) || value.length > MAX_ENTRIES) fail();
  return value.map((entry) => {
    if (
      !isRecord(entry) ||
      Object.keys(entry).some(
        (key) =>
          ![
            'environment',
            'resource',
            'freshness',
            'staleWhileRevalidate',
            'staleIfError',
            'source',
          ].includes(key),
      )
    )
      fail();
    if (
      !validIdentity(entry.environment) ||
      !validIdentity(entry.resource) ||
      !('freshness' in entry)
    )
      fail();
    return {
      environment: entry.environment,
      resource: entry.resource,
      freshness: parseWindow(entry.freshness),
      ...(entry.staleWhileRevalidate === undefined
        ? {}
        : { staleWhileRevalidate: parseWindow(entry.staleWhileRevalidate) }),
      ...(entry.staleIfError === undefined
        ? {}
        : { staleIfError: parseWindow(entry.staleIfError) }),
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
        (key) => !['environment', 'resource', 'maxAge', 'source'].includes(key),
      )
    )
      fail();
    if (!validIdentity(entry.environment) || !validIdentity(entry.resource)) fail();
    return {
      environment: entry.environment,
      resource: entry.resource,
      maxAge: parseRequirement(entry.maxAge),
      source: parseSource(entry.source),
    };
  });
}
function groupKey(environment: string, resource: string): string {
  return JSON.stringify([environment, resource]);
}
function valueFor(entry: SettingEntry, mode: CacheStaleServingMode): WindowValue | undefined {
  return mode === 'freshness'
    ? entry.freshness
    : mode === 'stale-while-revalidate'
      ? entry.staleWhileRevalidate
      : entry.staleIfError;
}
function signature(value: WindowValue | RequirementValue | undefined): string {
  return value === undefined
    ? 'absent'
    : value.state === 'finite'
      ? `finite:${value.seconds}`
      : value.state;
}

/** Reviews caller-normalized cache freshness and alternate stale-serving windows in seconds. */
export function reviewCacheStaleServingWindow(input: unknown): CacheStaleServingReviewResult {
  if (
    !isRecord(input) ||
    Object.keys(input).some((key) => key !== 'settings' && key !== 'requirements')
  )
    fail();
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
  const observations: CacheStaleServingObservation[] = [];
  for (const id of ids) {
    const declared = settings.get(id) ?? [];
    const required = requirements.get(id) ?? [];
    const first = declared[0] ?? required[0]!;
    const sources: CacheStaleServingSource[] = [
      ...declared.map((item) => ({ role: 'setting' as const, ...item.source })),
      ...required.map((item) => ({ role: 'requirement' as const, ...item.source })),
    ].sort(
      (a, b) => compare(a.file, b.file) || (a.line ?? 0) - (b.line ?? 0) || compare(a.role, b.role),
    );
    const add = (
      mode: CacheStaleServingMode,
      code: CacheStaleServingCode,
      configuredSeconds?: number,
      totalMaxAgeSeconds?: number,
      requiredMaxAgeSeconds?: number,
    ) =>
      observations.push({
        code,
        mode,
        environment: first.environment,
        resource: first.resource,
        ...(configuredSeconds === undefined ? {} : { configuredSeconds }),
        ...(totalMaxAgeSeconds === undefined ? {} : { totalMaxAgeSeconds }),
        ...(requiredMaxAgeSeconds === undefined ? {} : { requiredMaxAgeSeconds }),
        sources,
        evidenceLevel: 'model_inferred',
      });

    for (const mode of MODES) {
      const values = declared.map((item) => valueFor(item, mode));
      if (new Set(values.map(signature)).size > 1) {
        add(mode, 'conflicting-settings');
        continue;
      }
      if (mode !== 'freshness' && values[0] === undefined) continue;
      const reqValues = required.map((item) => item.maxAge);
      if (new Set(reqValues.map(signature)).size > 1) {
        add(mode, 'conflicting-requirements');
        continue;
      }
      if (declared.length === 0) {
        add(mode, 'missing-setting');
        continue;
      }
      if (required.length === 0) {
        add(mode, 'missing-requirement');
        continue;
      }
      const setting = values[0]!;
      const req = reqValues[0]!;
      if (setting.state === 'disabled') {
        add(
          mode,
          'window-disabled',
          undefined,
          undefined,
          req.state === 'finite' ? req.seconds : undefined,
        );
        continue;
      }
      if (setting.state !== 'finite' || req.state !== 'finite') {
        add(mode, 'window-unknown');
        continue;
      }
      let total = setting.seconds;
      if (mode !== 'freshness') {
        const fresh = declared[0]!.freshness;
        if (fresh.state !== 'finite') {
          add(
            mode,
            fresh.state === 'disabled' ? 'window-disabled' : 'window-unknown',
            setting.seconds,
            undefined,
            req.seconds,
          );
          continue;
        }
        if (setting.seconds > Number.MAX_SAFE_INTEGER - fresh.seconds) {
          add(mode, 'duration-overflow', setting.seconds, undefined, req.seconds);
          continue;
        }
        total = fresh.seconds + setting.seconds;
      }
      const code =
        total === req.seconds ? 'at-limit' : total > req.seconds ? 'over-limit' : 'within-limit';
      add(mode, code, setting.seconds, total, req.seconds);
    }
  }
  return { unit: 'seconds', observations };
}
