/** Offline comparison of normalized cache writers and their declared invalidation paths. */

export type CacheInvalidationStatus =
  | 'covered'
  | 'invalidation-regression'
  | 'new-write-uncovered'
  | 'uncovered'
  | 'namespace-changed'
  | 'dynamic-key-inconclusive';

export interface CacheInvalidationSource {
  readonly file: string;
  readonly line?: number;
}

export interface CacheWriterDeclaration {
  readonly environment: string;
  readonly resource: string;
  readonly mutation: string;
  /** null means the normalized writer's key family is dynamic or unresolved. */
  readonly keyFamily: string | null;
  readonly source: CacheInvalidationSource;
}

export interface CacheInvalidationDeclaration {
  readonly environment: string;
  readonly mutation: string;
  readonly kind: 'direct' | 'group';
  /** Direct invalidations name one stable key family. Group invalidations name a declared group. */
  readonly target: string;
  readonly source: CacheInvalidationSource;
}

export interface CacheInvalidationGroupDeclaration {
  readonly environment: string;
  readonly group: string;
  readonly keyFamilies: readonly string[];
  readonly source: CacheInvalidationSource;
}

export interface CacheInvalidationSnapshot {
  readonly writers: readonly CacheWriterDeclaration[];
  readonly invalidations: readonly CacheInvalidationDeclaration[];
  readonly groups: readonly CacheInvalidationGroupDeclaration[];
}

export interface CacheInvalidationRequirement {
  readonly environment: string;
  readonly resource: string;
  readonly mutation: string;
  readonly keyFamily: string;
  readonly source: CacheInvalidationSource;
}

export interface CacheInvalidationCoverageInput {
  readonly previous: CacheInvalidationSnapshot;
  readonly current: CacheInvalidationSnapshot;
  readonly requirements: readonly CacheInvalidationRequirement[];
}

export interface CacheInvalidationObservation {
  readonly environment: string;
  readonly resource: string;
  readonly mutation: string;
  readonly keyFamily: string;
  readonly status: CacheInvalidationStatus;
  readonly sources: readonly ({
    readonly role:
      | 'requirement'
      | 'previous-writer'
      | 'current-writer'
      | 'previous-invalidation'
      | 'previous-group'
      | 'invalidation'
      | 'group';
  } & CacheInvalidationSource)[];
  readonly evidenceLevel: 'model_inferred';
}

export interface CacheInvalidationCoverageReport {
  readonly observations: readonly CacheInvalidationObservation[];
}

const ITEM_LIMIT = 1000;
const ID_LIMIT = 128;
const FILE_LIMIT = 1024;
const ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]*$/;
function fail(): never {
  throw new Error('invalid normalized cache invalidation input');
}
const record = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);
const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const validId = (value: unknown): value is string =>
  typeof value === 'string' && value.length <= ID_LIMIT && ID.test(value);
const dense = (value: unknown): value is readonly unknown[] => {
  if (!Array.isArray(value) || value.length > ITEM_LIMIT) return false;
  for (let i = 0; i < value.length; i++) if (!(i in value)) return false;
  return true;
};
function keys(value: Record<string, unknown>, allowed: readonly string[]): boolean {
  return Object.keys(value).every((key) => allowed.includes(key));
}
function source(value: unknown): CacheInvalidationSource {
  if (
    !record(value) ||
    !keys(value, ['file', 'line']) ||
    typeof value.file !== 'string' ||
    !value.file.trim() ||
    value.file.length > FILE_LIMIT ||
    (value.line !== undefined && (!Number.isSafeInteger(value.line) || (value.line as number) < 1))
  )
    fail();
  return { file: value.file, ...(value.line === undefined ? {} : { line: value.line as number }) };
}
function parseWriter(value: unknown): CacheWriterDeclaration {
  if (
    !record(value) ||
    !keys(value, ['environment', 'resource', 'mutation', 'keyFamily', 'source']) ||
    !validId(value.environment) ||
    !validId(value.resource) ||
    !validId(value.mutation) ||
    (value.keyFamily !== null && !validId(value.keyFamily))
  )
    fail();
  return {
    environment: value.environment,
    resource: value.resource,
    mutation: value.mutation,
    keyFamily: value.keyFamily,
    source: source(value.source),
  };
}
function parseInvalidation(value: unknown): CacheInvalidationDeclaration {
  if (
    !record(value) ||
    !keys(value, ['environment', 'mutation', 'kind', 'target', 'source']) ||
    !validId(value.environment) ||
    !validId(value.mutation) ||
    (value.kind !== 'direct' && value.kind !== 'group') ||
    !validId(value.target)
  )
    fail();
  return {
    environment: value.environment,
    mutation: value.mutation,
    kind: value.kind,
    target: value.target,
    source: source(value.source),
  };
}
function parseGroup(value: unknown): CacheInvalidationGroupDeclaration {
  if (
    !record(value) ||
    !keys(value, ['environment', 'group', 'keyFamilies', 'source']) ||
    !validId(value.environment) ||
    !validId(value.group) ||
    !dense(value.keyFamilies) ||
    value.keyFamilies.some((family) => !validId(family))
  )
    fail();
  return {
    environment: value.environment,
    group: value.group,
    keyFamilies: [...new Set(value.keyFamilies as string[])].sort(cmp),
    source: source(value.source),
  };
}
function parseSnapshot(value: unknown): CacheInvalidationSnapshot {
  if (
    !record(value) ||
    !keys(value, ['writers', 'invalidations', 'groups']) ||
    !dense(value.writers) ||
    !dense(value.invalidations) ||
    !dense(value.groups)
  )
    fail();
  return {
    writers: value.writers.map(parseWriter),
    invalidations: value.invalidations.map(parseInvalidation),
    groups: value.groups.map(parseGroup),
  };
}
function parseRequirement(value: unknown): CacheInvalidationRequirement {
  if (
    !record(value) ||
    !keys(value, ['environment', 'resource', 'mutation', 'keyFamily', 'source']) ||
    !validId(value.environment) ||
    !validId(value.resource) ||
    !validId(value.mutation) ||
    !validId(value.keyFamily)
  )
    fail();
  return {
    environment: value.environment,
    resource: value.resource,
    mutation: value.mutation,
    keyFamily: value.keyFamily,
    source: source(value.source),
  };
}
const route = (w: Pick<CacheWriterDeclaration, 'environment' | 'resource' | 'mutation'>) =>
  JSON.stringify([w.environment, w.resource, w.mutation]);
const writerKey = (w: CacheWriterDeclaration) =>
  JSON.stringify([w.environment, w.resource, w.mutation, w.keyFamily]);
function hasInvalidation(
  snapshot: CacheInvalidationSnapshot,
  writer: CacheWriterDeclaration,
): boolean {
  if (writer.keyFamily === null) return false;
  return snapshot.invalidations.some(
    (entry) =>
      entry.environment === writer.environment &&
      entry.mutation === writer.mutation &&
      (entry.kind === 'direct'
        ? entry.target === writer.keyFamily
        : snapshot.groups.some(
            (group) =>
              group.environment === entry.environment &&
              group.group === entry.target &&
              group.keyFamilies.includes(writer.keyFamily!),
          )),
  );
}
function sortedSources(
  items: CacheInvalidationObservation['sources'],
): CacheInvalidationObservation['sources'] {
  return [...items].sort(
    (a, b) => cmp(a.file, b.file) || (a.line ?? 0) - (b.line ?? 0) || cmp(a.role, b.role),
  );
}

/** Compares explicit declarations only; it does not infer TTL or freshness guarantees. */
export function reviewCacheInvalidationCoverage(input: unknown): CacheInvalidationCoverageReport {
  if (
    !record(input) ||
    !keys(input, ['previous', 'current', 'requirements']) ||
    !dense(input.requirements)
  )
    fail();
  const previous = parseSnapshot(input.previous);
  const current = parseSnapshot(input.current);
  const requirements = input.requirements.map(parseRequirement);
  const seen = new Set<string>();
  for (const item of requirements) {
    const key = writerKey(item);
    if (seen.has(key)) fail();
    seen.add(key);
  }
  const observations: CacheInvalidationObservation[] = [];
  for (const req of requirements) {
    const routeKey = route(req);
    const old = previous.writers.filter(
      (w) => route(w) === routeKey && w.keyFamily === req.keyFamily,
    );
    const now = current.writers.filter((w) => route(w) === routeKey);
    const relevant = now;
    for (const writer of relevant) {
      const changed = writer.keyFamily !== req.keyFamily;
      const hadCoverage = old.some((w) => hasInvalidation(previous, w));
      const hasCoverage = hasInvalidation(current, writer);
      let status: CacheInvalidationStatus;
      if (writer.keyFamily === null) status = 'dynamic-key-inconclusive';
      else if (hasCoverage) status = 'covered';
      else if (changed && !now.some((entry) => entry.keyFamily === req.keyFamily))
        status = 'namespace-changed';
      else if (!old.some((w) => writerKey(w) === writerKey(writer))) status = 'new-write-uncovered';
      else if (hadCoverage) status = 'invalidation-regression';
      else status = 'uncovered';
      const sources: CacheInvalidationObservation['sources'][number][] = [
        { role: 'requirement', ...req.source },
        ...old.map((w) => ({ role: 'previous-writer' as const, ...w.source })),
        ...relevant.map((w) => ({ role: 'current-writer' as const, ...w.source })),
        ...previous.invalidations
          .filter(
            (entry) =>
              entry.environment === (old[0]?.environment ?? req.environment) &&
              entry.mutation === req.mutation,
          )
          .map((entry) => ({ role: 'previous-invalidation' as const, ...entry.source })),
        ...previous.groups
          .filter(
            (group) =>
              group.environment === req.environment &&
              previous.invalidations.some(
                (entry) =>
                  entry.kind === 'group' &&
                  entry.target === group.group &&
                  entry.environment === group.environment &&
                  entry.mutation === req.mutation,
              ),
          )
          .map((group) => ({ role: 'previous-group' as const, ...group.source })),
        ...current.invalidations
          .filter(
            (entry) =>
              entry.environment === writer.environment && entry.mutation === writer.mutation,
          )
          .map((entry) => ({ role: 'invalidation' as const, ...entry.source })),
        ...current.groups
          .filter(
            (group) =>
              group.environment === writer.environment &&
              current.invalidations.some(
                (entry) =>
                  entry.kind === 'group' &&
                  entry.target === group.group &&
                  entry.environment === group.environment &&
                  entry.mutation === writer.mutation,
              ),
          )
          .map((group) => ({ role: 'group' as const, ...group.source })),
      ];
      observations.push({
        environment: req.environment,
        resource: req.resource,
        mutation: req.mutation,
        keyFamily: writer.keyFamily ?? req.keyFamily,
        status,
        sources: sortedSources(sources),
        evidenceLevel: 'model_inferred',
      });
    }
  }
  observations.sort(
    (a, b) =>
      cmp(a.environment, b.environment) ||
      cmp(a.resource, b.resource) ||
      cmp(a.mutation, b.mutation) ||
      cmp(a.keyFamily, b.keyFamily) ||
      cmp(a.status, b.status),
  );
  return { observations };
}
