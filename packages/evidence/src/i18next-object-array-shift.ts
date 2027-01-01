/** Offline comparison of retained i18next consumers against decoded target snapshots. */
export const I18NEXT_OBJECT_ARRAY_SHIFT_VERSION = '1.0.0';

const LIMITS = {
  resources: 512,
  callSites: 5000,
  label: 256,
  key: 1024,
  nodes: 20_000,
  depth: 32,
  characters: 1_000_000,
  value: 100_000,
} as const;

interface Scope {
  readonly locale: string;
  readonly namespace: string;
}

interface Resource extends Scope {
  readonly file: string;
  readonly tree: unknown;
  readonly complete: boolean;
  readonly fallbackComplete: boolean;
}

type Path = readonly (string | number)[];

export interface I18nextCallSite extends Scope {
  readonly id: string;
  readonly sourceRef: string;
  readonly containerPath: Path;
  readonly expectedContainer: 'array' | 'object' | 'either';
  /** Empty for a container return. Otherwise relative to the container, ending at a string. */
  readonly readPath: Path;
}

interface Snapshot {
  readonly resources: readonly Resource[];
  readonly callSites: readonly I18nextCallSite[];
}

export interface I18nextObjectArrayShiftInput {
  readonly before: Snapshot;
  readonly after: Snapshot;
}

interface RetainedSite extends I18nextCallSite {
  readonly beforeSourceRef: string;
}

interface Observation extends RetainedSite {
  readonly beforeFile: string;
  readonly afterFile: string;
}

type Shift = Observation & { readonly code: 'array-to-object' | 'object-to-array' };
type TextualLookup = Observation & { readonly status: 'preserved' | 'lost' };
type Inconclusive = RetainedSite & {
  readonly reason: 'missing-inventory' | 'incomplete-inventory' | 'incomplete-fallback';
  readonly beforeFile?: string;
  readonly afterFile?: string;
};

export interface I18nextObjectArrayShiftResult {
  readonly validatorVersion: typeof I18NEXT_OBJECT_ARRAY_SHIFT_VERSION;
  readonly evidenceLevel: 'static_tool';
  readonly diagnostics: readonly Shift[];
  readonly textualLookups: readonly TextualLookup[];
  readonly inconclusive: readonly Inconclusive[];
}

function invalid(): never {
  throw new Error('invalid input');
}

function limit(exceeded: boolean): void {
  if (exceeded) throw new Error('resource limit');
}

function plain(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function field(record: object, key: string | number): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(record, key);
  if (!descriptor?.enumerable || !('value' in descriptor)) invalid();
  return descriptor.value;
}

function record(value: unknown): Record<string, unknown> {
  if (!plain(value) || Object.getOwnPropertySymbols(value).length) invalid();
  return value;
}

function dense(value: unknown, max: number): readonly unknown[] {
  if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype) invalid();
  limit(value.length > max);
  // The only non-element property allowed on a decoded array is length.
  if (Reflect.ownKeys(value).length !== value.length + 1) invalid();
  const items: unknown[] = [];
  for (let i = 0; i < value.length; i++) items.push(field(value, i));
  return items;
}

function label(value: unknown, max: number = LIMITS.label): string {
  if (typeof value !== 'string' || value.length > max || !value.trim()) invalid();
  return value;
}

function isArrayIndex(value: number): boolean {
  return Number.isInteger(value) && value >= 0 && value < 0xffff_ffff && !Object.is(value, -0);
}

function isIndexKey(key: string): boolean {
  const number = Number(key);
  return isArrayIndex(number) && String(number) === key;
}

/** Classify numeric maps once, including those used by many different calls. */
function validateTree(root: unknown, numericObjects: WeakSet<object>): void {
  if (!plain(root)) invalid();
  const seen = new Set<object>();
  let nodes = 0;
  let characters = 0;

  function visit(value: unknown, depth: number): void {
    limit(++nodes > LIMITS.nodes || depth > LIMITS.depth);
    if (typeof value === 'string') {
      characters += value.length;
      limit(value.length > LIMITS.value || characters > LIMITS.characters);
      return;
    }
    if (!value || typeof value !== 'object' || seen.has(value)) invalid();
    seen.add(value);
    if (Array.isArray(value)) {
      const items = dense(value, LIMITS.nodes - nodes);
      for (const [i, item] of items.entries()) {
        characters += String(i).length;
        limit(characters > LIMITS.characters);
        visit(item, depth + 1);
      }
      return;
    }
    const object = record(value);
    const keys = Object.getOwnPropertyNames(object);
    limit(keys.length > LIMITS.nodes - nodes);
    let numeric = keys.length > 0;
    for (const key of keys) {
      characters += key.length;
      limit(key.length > LIMITS.key || characters > LIMITS.characters);
      numeric &&= isIndexKey(key);
      visit(field(object, key), depth + 1);
    }
    if (numeric) numericObjects.add(object);
  }

  visit(root, 0);
}

function path(value: unknown): Path {
  return dense(value, LIMITS.depth).map((segment) => {
    if (typeof segment === 'string' && segment.length <= LIMITS.key) return segment;
    if (typeof segment === 'number' && isArrayIndex(segment)) return segment;
    return invalid();
  });
}

function scope(raw: object): Scope {
  return { locale: label(field(raw, 'locale')), namespace: label(field(raw, 'namespace')) };
}

function resourceId({ locale, namespace }: Scope): string {
  return JSON.stringify([locale, namespace]);
}

function readSite(raw: object): I18nextCallSite {
  const containerPath = path(field(raw, 'containerPath'));
  const readPath = path(field(raw, 'readPath'));
  const expectedContainer = field(raw, 'expectedContainer');
  if (!containerPath.length || typeof containerPath[0] !== 'string') invalid();
  limit(containerPath.length + readPath.length > LIMITS.depth);
  if (
    expectedContainer !== 'array' &&
    expectedContainer !== 'object' &&
    expectedContainer !== 'either'
  ) {
    invalid();
  }
  if (expectedContainer === 'either' && !readPath.length) invalid();
  if (readPath.length) {
    const segmentType = expectedContainer === 'array' ? 'number' : 'string';
    if (typeof readPath[0] !== segmentType) invalid();
  }

  return {
    ...scope(raw),
    id: label(field(raw, 'id')),
    sourceRef: label(field(raw, 'sourceRef'), LIMITS.key),
    containerPath,
    expectedContainer,
    readPath,
  };
}

function snapshot(value: unknown) {
  const raw = record(value);
  const resources = new Map<string, Resource>();
  const numericObjects = new WeakSet<object>();
  for (const item of dense(field(raw, 'resources'), LIMITS.resources)) {
    const entry = record(item);
    const identity = scope(entry);
    const key = resourceId(identity);
    const complete = field(entry, 'complete');
    const fallbackComplete = field(entry, 'fallbackComplete');
    if (
      resources.has(key) ||
      typeof complete !== 'boolean' ||
      typeof fallbackComplete !== 'boolean'
    ) {
      invalid();
    }
    const tree = field(entry, 'tree');
    validateTree(tree, numericObjects);
    resources.set(key, {
      ...identity,
      tree,
      complete,
      fallbackComplete,
      file: label(field(entry, 'file'), LIMITS.key),
    });
  }

  const sites = new Map<string, I18nextCallSite>();
  let characters = 0;
  for (const item of dense(field(raw, 'callSites'), LIMITS.callSites)) {
    const site = readSite(record(item));
    const key = JSON.stringify([site.locale, site.namespace, site.id]);
    if (sites.has(key)) invalid();
    for (const segment of [...site.containerPath, ...site.readPath]) {
      characters += String(segment).length;
    }
    limit(characters > LIMITS.characters);
    sites.set(key, site);
  }
  return { resources, numericObjects, sites };
}

function samePath(a: Path, b: Path): boolean {
  return a.length === b.length && a.every((segment, i) => segment === b[i]);
}

function lookup(value: unknown, path: Path, textual = false): unknown {
  for (const [i, segment] of path.entries()) {
    if (!value || typeof value !== 'object' || !Object.hasOwn(value, segment)) return undefined;
    if (Array.isArray(value)) {
      // Only a textual lookup at the declared boundary may cross an array by a string key.
      if (typeof segment === 'string' && !(textual && i === 0 && isIndexKey(segment))) {
        return undefined;
      }
    } else if (typeof segment !== 'string') return undefined;
    value = field(value, segment);
  }
  return value;
}

function kind(value: unknown, numericObjects: WeakSet<object>) {
  if (Array.isArray(value)) return 'array';
  if (plain(value) && numericObjects.has(value)) return 'object';
  return undefined;
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function compareI18nextObjectArrayShift(
  input: I18nextObjectArrayShiftInput,
): I18nextObjectArrayShiftResult {
  const raw = record(input);
  const before = snapshot(field(raw, 'before'));
  const after = snapshot(field(raw, 'after'));
  const diagnostics: Shift[] = [];
  const textualLookups: TextualLookup[] = [];
  const inconclusive: Inconclusive[] = [];
  const ordered = [...after.sites.entries()].sort(
    ([, a], [, b]) =>
      compareText(a.locale, b.locale) ||
      compareText(a.namespace, b.namespace) ||
      compareText(a.id, b.id),
  );

  // Each retained call contributes at most one result, bounded by the 5,000-site limit.
  for (const [key, site] of ordered) {
    const previous = before.sites.get(key);
    if (
      !previous ||
      previous.expectedContainer !== site.expectedContainer ||
      !samePath(previous.containerPath, site.containerPath) ||
      !samePath(previous.readPath, site.readPath)
    ) {
      continue;
    }

    const retained = { ...site, beforeSourceRef: previous.sourceRef };
    const resourceKey = resourceId(site);
    const old = before.resources.get(resourceKey);
    const next = after.resources.get(resourceKey);
    if (!old || !next) {
      inconclusive.push({
        ...retained,
        reason: 'missing-inventory',
        ...(old && { beforeFile: old.file }),
        ...(next && { afterFile: next.file }),
      });
      continue;
    }
    const observation = { ...retained, beforeFile: old.file, afterFile: next.file };
    if (!old.complete || !next.complete || !old.fallbackComplete || !next.fallbackComplete) {
      inconclusive.push({
        ...observation,
        reason: !old.complete || !next.complete ? 'incomplete-inventory' : 'incomplete-fallback',
      });
      continue;
    }

    const from = lookup(old.tree, site.containerPath);
    const to = lookup(next.tree, site.containerPath);
    const fromKind = kind(from, before.numericObjects);
    const toKind = kind(to, after.numericObjects);
    if (!fromKind || !toKind || fromKind === toKind) continue;

    const textual = site.expectedContainer === 'either';
    if (!textual && site.expectedContainer !== fromKind) continue;
    if (site.readPath.length && typeof lookup(from, site.readPath, textual) !== 'string') continue;
    if (textual) {
      const resolved = typeof lookup(to, site.readPath, true) === 'string';
      textualLookups.push({ ...observation, status: resolved ? 'preserved' : 'lost' });
    } else {
      diagnostics.push({
        ...observation,
        code: fromKind === 'array' ? 'array-to-object' : 'object-to-array',
      });
    }
  }
  return {
    validatorVersion: I18NEXT_OBJECT_ARRAY_SHIFT_VERSION,
    evidenceLevel: 'static_tool',
    diagnostics,
    textualLookups,
    inconclusive,
  };
}
