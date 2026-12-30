type State = 'known' | 'unset' | 'unknown' | 'invalid';
type Code =
  | 'exact-budget'
  | 'over-budget'
  | 'missing-requirement'
  | 'missing-declaration'
  | 'limit-not-comparable'
  | 'conflicting-declarations'
  | 'conflicting-requirements'
  | 'invalid-declared-limit'
  | 'invalid-required-budget';

interface Source {
  readonly file: string;
  readonly line?: number;
}
interface Entry {
  readonly environment: string;
  readonly resource: string;
  readonly limit:
    { readonly state: 'known'; readonly bytes: unknown } | { readonly state: 'unset' | 'unknown' };
  readonly source: Source;
}

export interface CacheCapacityObservation {
  readonly code: Code;
  readonly environment: string;
  readonly resource: string;
  readonly declaredBytes?: number;
  readonly requiredBytes?: number;
  readonly sources: readonly {
    readonly role: 'declaration' | 'requirement';
    readonly file: string;
    readonly line?: number;
  }[];
  readonly evidenceLevel: 'model_inferred';
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function fail(): never {
  throw new Error('invalid normalized cache capacity input');
}
function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
function validIdentity(value: unknown): value is string {
  return (
    typeof value === 'string' && value.length <= 128 && /^[A-Za-z0-9][A-Za-z0-9_.:-]*$/.test(value)
  );
}
function parseSource(value: unknown): Source {
  if (!isRecord(value) || Object.keys(value).some((key) => key !== 'file' && key !== 'line'))
    fail();
  if (typeof value.file !== 'string' || value.file.length > 1024 || !value.file.trim()) fail();
  if (value.line !== undefined && (!Number.isSafeInteger(value.line) || (value.line as number) < 1))
    fail();
  return { file: value.file, ...(value.line === undefined ? {} : { line: value.line as number }) };
}
function parseLimit(value: unknown): Entry['limit'] {
  if (!isRecord(value)) fail();
  if (value.state === 'known' && Object.keys(value).length === 2 && 'bytes' in value)
    return { state: 'known', bytes: value.bytes };
  if ((value.state === 'unset' || value.state === 'unknown') && Object.keys(value).length === 1)
    return { state: value.state };
  return fail();
}
function parseEntries(value: unknown, field: 'maximum' | 'budget'): Entry[] {
  if (!Array.isArray(value) || value.length > 1000) fail();
  return value.map((entry) => {
    if (
      !isRecord(entry) ||
      Object.keys(entry).some((key) => !['environment', 'resource', field, 'source'].includes(key))
    )
      fail();
    if (!validIdentity(entry.environment) || !validIdentity(entry.resource)) fail();
    return {
      environment: entry.environment,
      resource: entry.resource,
      limit: parseLimit(entry[field]),
      source: parseSource(entry.source),
    };
  });
}
function state(value: Entry['limit']): { state: State; bytes?: number } {
  if (value.state !== 'known') return { state: value.state };
  if (typeof value.bytes !== 'number' || !Number.isSafeInteger(value.bytes) || value.bytes < 0)
    return { state: 'invalid' };
  return { state: 'known', bytes: value.bytes };
}
function key(environment: string, resource: string): string {
  return JSON.stringify([environment, resource]);
}

/** Compares caller-normalized cache declarations to independently supplied byte budgets. */
export function reviewCacheCapacity(input: unknown): { observations: CacheCapacityObservation[] } {
  if (
    !isRecord(input) ||
    Object.keys(input).some((key) => key !== 'declarations' && key !== 'requirements')
  )
    fail();
  const declarations = new Map<string, Entry[]>();
  const requirements = new Map<string, Entry[]>();
  for (const item of parseEntries(input.declarations, 'maximum')) {
    const id = key(item.environment, item.resource);
    declarations.set(id, [...(declarations.get(id) ?? []), item]);
  }
  for (const item of parseEntries(input.requirements, 'budget')) {
    const id = key(item.environment, item.resource);
    requirements.set(id, [...(requirements.get(id) ?? []), item]);
  }

  const ids = [...new Set([...declarations.keys(), ...requirements.keys()])].sort(compare);
  const observations: CacheCapacityObservation[] = [];
  for (const id of ids) {
    const declared = declarations.get(id) ?? [];
    const required = requirements.get(id) ?? [];
    const first = declared[0] ?? required[0]!;
    const d = declared.map((item) => state(item.limit));
    const r = required.map((item) => state(item.limit));
    const sources = [
      ...declared.map((item) => ({ role: 'declaration' as const, ...item.source })),
      ...required.map((item) => ({ role: 'requirement' as const, ...item.source })),
    ].sort(
      (a, b) => compare(a.file, b.file) || (a.line ?? 0) - (b.line ?? 0) || compare(a.role, b.role),
    );
    const add = (code: Code, declaredBytes?: number, requiredBytes?: number) =>
      observations.push({
        code,
        environment: first.environment,
        resource: first.resource,
        ...(declaredBytes === undefined ? {} : { declaredBytes }),
        ...(requiredBytes === undefined ? {} : { requiredBytes }),
        sources,
        evidenceLevel: 'model_inferred',
      });

    if (new Set(d.map((value) => `${value.state}:${value.bytes ?? ''}`)).size > 1) {
      add('conflicting-declarations');
      continue;
    }
    if (new Set(r.map((value) => `${value.state}:${value.bytes ?? ''}`)).size > 1) {
      add('conflicting-requirements');
      continue;
    }
    if (d.some((value) => value.state === 'invalid')) {
      add('invalid-declared-limit');
      continue;
    }
    if (r.some((value) => value.state === 'invalid')) {
      add('invalid-required-budget');
      continue;
    }
    if (declared.length === 0) {
      add('missing-declaration');
      continue;
    }
    if (required.length === 0) {
      add('missing-requirement');
      continue;
    }
    const maximum = d[0]!;
    const budget = r[0]!;
    if (maximum.state !== 'known' || budget.state !== 'known') {
      add('limit-not-comparable');
    } else if (maximum.bytes === budget.bytes) {
      add('exact-budget', maximum.bytes, budget.bytes);
    } else if (maximum.bytes! > budget.bytes!) {
      add('over-budget', maximum.bytes, budget.bytes);
    }
  }
  return { observations };
}
