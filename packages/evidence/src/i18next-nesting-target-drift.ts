/** Compares caller-resolved i18next nesting targets across two explicit locales. */
export const I18NEXT_NESTING_TARGET_DRIFT_VERSION = '1.0.0';

export const I18NEXT_NESTING_TARGET_DRIFT_LIMITS = {
  maxKeys: 20_000,
  maxReferences: 100_000,
  maxLocaleLength: 128,
  maxNamespaceLength: 256,
  maxPathSegments: 32,
  maxPathSegmentLength: 1_024,
  maxFileLength: 1_024,
  maxTotalCharacters: 2_000_000,
} as const;

export interface I18nextNestingTargetKey {
  readonly locale: string;
  readonly namespace: string;
  readonly keyPath: readonly string[];
}

export interface I18nextNestingTargetLocation {
  readonly file: string;
  readonly line: number;
  readonly column: number;
}

export type I18nextNestingTargetReference =
  | {
      readonly from: I18nextNestingTargetKey;
      readonly to: I18nextNestingTargetKey;
      readonly location: I18nextNestingTargetLocation;
      readonly kind?: 'static';
    }
  | {
      readonly from: I18nextNestingTargetKey;
      readonly kind: 'dynamic';
      readonly location: I18nextNestingTargetLocation;
      readonly to?: never;
    };

export interface I18nextNestingTargetDriftInput {
  readonly sourceLocale: string;
  readonly targetLocale: string;
  /** Combined normalized inventory for both explicitly selected locales. */
  readonly keys: readonly I18nextNestingTargetKey[];
  readonly references: readonly I18nextNestingTargetReference[];
  readonly complete: boolean;
}

export interface I18nextNestingTargetDriftDiagnostic {
  readonly key: { readonly namespace: string; readonly keyPath: readonly string[] };
  readonly sourceLocations: readonly I18nextNestingTargetLocation[];
  readonly targetLocations: readonly I18nextNestingTargetLocation[];
  readonly sourceTargets: readonly {
    readonly namespace: string;
    readonly keyPath: readonly string[];
  }[];
  readonly targetTargets: readonly {
    readonly namespace: string;
    readonly keyPath: readonly string[];
  }[];
}

export interface I18nextNestingTargetDriftResult {
  readonly validatorVersion: typeof I18NEXT_NESTING_TARGET_DRIFT_VERSION;
  readonly evidenceLevel: 'static_tool';
  readonly status: 'checked' | 'uncertain';
  readonly uncertainty: readonly (
    'dynamic-reference' | 'incomplete-inventory' | 'unresolved-target' | 'locale-alignment'
  )[];
  readonly diagnostics: readonly I18nextNestingTargetDriftDiagnostic[];
}

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const ownerId = (namespace: string, path: readonly string[]): string =>
  JSON.stringify([namespace, path]);

function plain(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return (
    (proto === Object.prototype || proto === null) &&
    Object.getOwnPropertySymbols(value).length === 0
  );
}

function dense(value: unknown): asserts value is readonly unknown[] {
  if (!Array.isArray(value)) throw new Error('invalid input');
  for (let i = 0; i < value.length; i++)
    if (!Object.hasOwn(value, i)) throw new Error('invalid input');
}

function identity(raw: unknown, chars: { count: number }): I18nextNestingTargetKey {
  if (!plain(raw)) throw new Error('invalid input');
  const { locale, namespace, keyPath } = raw;
  if (
    typeof locale !== 'string' ||
    !locale.trim() ||
    locale.length > I18NEXT_NESTING_TARGET_DRIFT_LIMITS.maxLocaleLength ||
    typeof namespace !== 'string' ||
    !namespace.trim() ||
    namespace.length > I18NEXT_NESTING_TARGET_DRIFT_LIMITS.maxNamespaceLength
  )
    throw new Error('invalid input');
  dense(keyPath);
  if (!keyPath.length || keyPath.length > I18NEXT_NESTING_TARGET_DRIFT_LIMITS.maxPathSegments)
    throw new Error('invalid input');
  const path: string[] = [];
  for (const part of keyPath) {
    if (
      typeof part !== 'string' ||
      !part ||
      part.length > I18NEXT_NESTING_TARGET_DRIFT_LIMITS.maxPathSegmentLength
    )
      throw new Error('invalid input');
    chars.count += part.length;
    path.push(part);
  }
  chars.count += locale.length + namespace.length;
  if (chars.count > I18NEXT_NESTING_TARGET_DRIFT_LIMITS.maxTotalCharacters)
    throw new Error('resource limit');
  return { locale, namespace, keyPath: path };
}

function location(raw: unknown, chars: { count: number }): I18nextNestingTargetLocation {
  if (!plain(raw)) throw new Error('invalid input');
  const { file, line, column } = raw;
  if (
    typeof file !== 'string' ||
    !file.trim() ||
    file.length > I18NEXT_NESTING_TARGET_DRIFT_LIMITS.maxFileLength ||
    !Number.isSafeInteger(line) ||
    (line as number) < 1 ||
    !Number.isSafeInteger(column) ||
    (column as number) < 1
  )
    throw new Error('invalid input');
  chars.count += file.length;
  if (chars.count > I18NEXT_NESTING_TARGET_DRIFT_LIMITS.maxTotalCharacters)
    throw new Error('resource limit');
  return { file, line: line as number, column: column as number };
}

function targetId(key: I18nextNestingTargetKey): string {
  return ownerId(key.namespace, key.keyPath);
}

export function analyzeI18nextNestingTargetDrift(
  input: I18nextNestingTargetDriftInput,
): I18nextNestingTargetDriftResult {
  if (
    !plain(input) ||
    typeof input.complete !== 'boolean' ||
    typeof input.sourceLocale !== 'string' ||
    !input.sourceLocale.trim() ||
    typeof input.targetLocale !== 'string' ||
    !input.targetLocale.trim() ||
    input.sourceLocale === input.targetLocale ||
    input.sourceLocale.length > I18NEXT_NESTING_TARGET_DRIFT_LIMITS.maxLocaleLength ||
    input.targetLocale.length > I18NEXT_NESTING_TARGET_DRIFT_LIMITS.maxLocaleLength
  )
    throw new Error('invalid input');
  dense(input.keys);
  dense(input.references);
  if (
    input.keys.length > I18NEXT_NESTING_TARGET_DRIFT_LIMITS.maxKeys ||
    input.references.length > I18NEXT_NESTING_TARGET_DRIFT_LIMITS.maxReferences
  )
    throw new Error('resource limit');
  const chars = { count: input.sourceLocale.length + input.targetLocale.length };
  const inventory = new Set<string>();
  const owners = new Map<string, { namespace: string; keyPath: readonly string[] }>();
  for (const raw of input.keys) {
    const key = identity(raw, chars);
    if (key.locale !== input.sourceLocale && key.locale !== input.targetLocale)
      throw new Error('invalid input');
    const id = JSON.stringify([key.locale, key.namespace, key.keyPath]);
    if (inventory.has(id)) throw new Error('invalid input');
    inventory.add(id);
    owners.set(targetId(key), { namespace: key.namespace, keyPath: key.keyPath });
  }
  const uncertainties = new Set<I18nextNestingTargetDriftResult['uncertainty'][number]>();
  if (!input.complete) uncertainties.add('incomplete-inventory');
  const refs = new Map<
    string,
    Map<'source' | 'target', Array<{ id: string; loc: I18nextNestingTargetLocation }>>
  >();
  const unresolvedOwners = new Set<string>();
  for (const raw of input.references) {
    if (!plain(raw)) throw new Error('invalid input');
    const from = identity(raw.from, chars);
    if (from.locale !== input.sourceLocale && from.locale !== input.targetLocale)
      throw new Error('invalid input');
    const side = from.locale === input.sourceLocale ? 'source' : 'target';
    const owner = targetId(from);
    const fromInventoryId = JSON.stringify([from.locale, from.namespace, from.keyPath]);
    const loc = location(raw.location, chars);
    if (!inventory.has(fromInventoryId)) {
      if (input.complete) throw new Error('invalid input');
      uncertainties.add('incomplete-inventory');
      continue;
    }
    if (raw.kind === 'dynamic') {
      if (Object.hasOwn(raw, 'to')) throw new Error('invalid input');
      uncertainties.add('dynamic-reference');
      unresolvedOwners.add(owner);
      continue;
    }
    if (raw.kind !== undefined && raw.kind !== 'static') throw new Error('invalid input');
    const to = identity(raw.to, chars);
    if (to.locale !== from.locale) {
      uncertainties.add('locale-alignment');
      unresolvedOwners.add(owner);
      continue;
    }
    if (!inventory.has(JSON.stringify([to.locale, to.namespace, to.keyPath]))) {
      uncertainties.add('unresolved-target');
      unresolvedOwners.add(owner);
      continue;
    }
    const pair =
      refs.get(owner) ??
      new Map([
        ['source', []],
        ['target', []],
      ] as const);
    const list = pair.get(side)!;
    list.push({ id: targetId(to), loc });
    refs.set(owner, pair);
  }
  const diagnostics: I18nextNestingTargetDriftDiagnostic[] = [];
  for (const id of [...owners.keys()].sort(cmp)) {
    const sourceOwner = JSON.parse(id) as [string, string[]];
    const sourcePresent = inventory.has(JSON.stringify([input.sourceLocale, ...sourceOwner]));
    const targetPresent = inventory.has(JSON.stringify([input.targetLocale, ...sourceOwner]));
    if (!sourcePresent || !targetPresent) {
      if (!input.complete) uncertainties.add('incomplete-inventory');
      continue;
    }
    const pair =
      refs.get(id) ??
      new Map([
        ['source', []],
        ['target', []],
      ] as const);
    const source = [...(pair.get('source') ?? [])].sort((a, b) => cmp(a.id, b.id));
    const target = [...(pair.get('target') ?? [])].sort((a, b) => cmp(a.id, b.id));
    if (
      unresolvedOwners.has(id) ||
      source.map((x) => x.id).join('\n') === target.map((x) => x.id).join('\n')
    )
      continue;
    const toObject = (value: string) => {
      const [namespace, keyPath] = JSON.parse(value) as [string, string[]];
      return { namespace, keyPath };
    };
    diagnostics.push({
      key: owners.get(id)!,
      sourceLocations: source.map((x) => x.loc),
      targetLocations: target.map((x) => x.loc),
      sourceTargets: source.map((x) => toObject(x.id)),
      targetTargets: target.map((x) => toObject(x.id)),
    });
  }
  const uncertainty = [...uncertainties].sort(cmp);
  return {
    validatorVersion: I18NEXT_NESTING_TARGET_DRIFT_VERSION,
    evidenceLevel: 'static_tool',
    status: uncertainty.length ? 'uncertain' : 'checked',
    uncertainty,
    diagnostics,
  };
}
