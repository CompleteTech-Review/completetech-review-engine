/** Bounded offline ownership check for explicitly declared i18next plural families. */

import type { CldrPluralCategory } from './icu-plural-selectors.js';

export const I18NEXT_PLURAL_FAMILY_COLLISIONS_VERSION = '1.0.0';

export const I18NEXT_PLURAL_FAMILY_COLLISIONS_LIMITS = {
  maxLocales: 500,
  maxFamilies: 5_000,
  maxNamespaces: 500,
  maxKeysPerNamespace: 20_000,
  maxCategories: 6,
  maxStringLength: 1_024,
  maxTotalCharacters: 1_000_000,
  maxDiagnostics: 20_000,
} as const;

export interface I18nextPluralFamilyCollisionFamily {
  readonly locale: string;
  readonly namespace: string;
  /** Exact declared base key. Underscores and separators are opaque. */
  readonly baseKey: string;
  readonly context?: string;
}

export interface I18nextPluralFamilyCollisionNamespace {
  readonly namespace: string;
  readonly complete: boolean;
  /** Concrete keys decoded from this namespace. */
  readonly keys: readonly string[];
}

export interface I18nextPluralFamilyCollisionLocale {
  readonly locale: string;
  /** Explicit cardinal categories for this locale; omitted data is inconclusive. */
  readonly categories?: readonly CldrPluralCategory[];
  readonly namespaces: readonly I18nextPluralFamilyCollisionNamespace[];
  /** Logical namespace to ordered inherited resource namespaces. */
  readonly namespaceFallbacks?: Readonly<Record<string, readonly string[]>>;
}

export interface I18nextPluralFamilyCollisionsInput {
  readonly separators: { readonly key: string; readonly context: string };
  readonly locales: readonly I18nextPluralFamilyCollisionLocale[];
  readonly families: readonly I18nextPluralFamilyCollisionFamily[];
}

export interface I18nextPluralFamilyCollisionIdentity {
  readonly namespace: string;
  readonly baseKey: string;
  readonly context?: string;
  readonly category: CldrPluralCategory;
}

export type I18nextPluralFamilyCollisionDiagnosticCode =
  'ambiguous-key-ownership' | 'missing-locale-categories' | 'unknown-key-inventory';

export interface I18nextPluralFamilyCollisionDiagnostic {
  readonly code: I18nextPluralFamilyCollisionDiagnosticCode;
  readonly locale?: string;
  readonly namespace?: string;
  readonly key?: string;
  readonly families?: readonly I18nextPluralFamilyCollisionIdentity[];
}

export interface I18nextPluralFamilyCollisionsResult {
  readonly validatorVersion: string;
  readonly evidenceLevel: 'static_tool';
  readonly status: 'checked' | 'inconclusive';
  readonly diagnostics: readonly I18nextPluralFamilyCollisionDiagnostic[];
}

const CATEGORY_ORDER: readonly CldrPluralCategory[] = [
  'zero',
  'one',
  'two',
  'few',
  'many',
  'other',
];
const CATEGORY_SET = new Set<string>(CATEGORY_ORDER);

function cmp(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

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

function str(value: unknown, allowEmpty = false): string {
  if (typeof value !== 'string') throw new Error('invalid input');
  if (value.length > I18NEXT_PLURAL_FAMILY_COLLISIONS_LIMITS.maxStringLength)
    throw new Error('resource limit');
  if (!allowEmpty && !value.trim()) throw new Error('invalid input');
  return value;
}

interface Namespace {
  readonly complete: boolean;
  readonly keys: ReadonlySet<string>;
}
interface Locale {
  readonly categories?: ReadonlySet<CldrPluralCategory>;
  readonly namespaces: ReadonlyMap<string, Namespace>;
  readonly fallbacks: ReadonlyMap<string, readonly string[]>;
}

function familyIdentity(
  family: I18nextPluralFamilyCollisionFamily,
  category: CldrPluralCategory,
): I18nextPluralFamilyCollisionIdentity {
  return {
    namespace: family.namespace,
    baseKey: family.baseKey,
    ...(family.context !== undefined ? { context: family.context } : {}),
    category,
  };
}

export function checkI18nextPluralFamilyCollisions(
  input: I18nextPluralFamilyCollisionsInput,
): I18nextPluralFamilyCollisionsResult {
  if (!plain(input) || !plain(input.separators)) throw new Error('invalid input');
  const keySeparator = str(input.separators.key, true);
  const contextSeparator = str(input.separators.context, true);
  let characters = keySeparator.length + contextSeparator.length;
  const countString = (value: string): void => {
    characters += value.length;
    if (characters > I18NEXT_PLURAL_FAMILY_COLLISIONS_LIMITS.maxTotalCharacters)
      throw new Error('resource limit');
  };

  dense(input.locales);
  if (input.locales.length > I18NEXT_PLURAL_FAMILY_COLLISIONS_LIMITS.maxLocales)
    throw new Error('resource limit');
  const locales = new Map<string, Locale>();
  for (const raw of input.locales) {
    if (!plain(raw)) throw new Error('invalid input');
    const locale = str(raw.locale);
    countString(locale);
    if (locales.has(locale)) throw new Error('duplicate locale');
    dense(raw.namespaces);
    if (raw.namespaces.length > I18NEXT_PLURAL_FAMILY_COLLISIONS_LIMITS.maxNamespaces)
      throw new Error('resource limit');
    const namespaces = new Map<string, Namespace>();
    for (const entry of raw.namespaces) {
      if (!plain(entry) || typeof entry.complete !== 'boolean') throw new Error('invalid input');
      const namespace = str(entry.namespace);
      countString(namespace);
      if (namespaces.has(namespace)) throw new Error('duplicate namespace');
      dense(entry.keys);
      if (entry.keys.length > I18NEXT_PLURAL_FAMILY_COLLISIONS_LIMITS.maxKeysPerNamespace)
        throw new Error('resource limit');
      const keys = new Set<string>();
      for (const rawKey of entry.keys) {
        const key = str(rawKey, true);
        countString(key);
        keys.add(key);
      }
      namespaces.set(namespace, { complete: entry.complete, keys });
    }
    let categories: ReadonlySet<CldrPluralCategory> | undefined;
    if (raw.categories !== undefined) {
      dense(raw.categories);
      if (
        !raw.categories.length ||
        raw.categories.length > I18NEXT_PLURAL_FAMILY_COLLISIONS_LIMITS.maxCategories
      )
        throw new Error('invalid input');
      const valid = new Set<CldrPluralCategory>();
      for (const item of raw.categories) {
        if (typeof item !== 'string' || !CATEGORY_SET.has(item)) throw new Error('invalid input');
        valid.add(item as CldrPluralCategory);
      }
      if (!valid.has('other')) throw new Error('invalid input');
      categories = valid;
    }
    const fallbacks = new Map<string, readonly string[]>();
    if (raw.namespaceFallbacks !== undefined) {
      if (!plain(raw.namespaceFallbacks)) throw new Error('invalid input');
      for (const [logical, rawChain] of Object.entries(raw.namespaceFallbacks)) {
        str(logical);
        countString(logical);
        dense(rawChain);
        const chain: string[] = [];
        for (const value of rawChain) {
          const name = str(value);
          countString(name);
          if (!chain.includes(name)) chain.push(name);
        }
        fallbacks.set(logical, chain);
      }
    }
    locales.set(locale, { ...(categories ? { categories } : {}), namespaces, fallbacks });
  }

  dense(input.families);
  if (input.families.length > I18NEXT_PLURAL_FAMILY_COLLISIONS_LIMITS.maxFamilies)
    throw new Error('resource limit');
  const families = new Map<string, I18nextPluralFamilyCollisionFamily>();
  for (const raw of input.families) {
    if (!plain(raw)) throw new Error('invalid input');
    const locale = str(raw.locale);
    const namespace = str(raw.namespace);
    const baseKey = str(raw.baseKey, true);
    const context = raw.context === undefined ? undefined : str(raw.context, true);
    for (const value of [locale, namespace, baseKey, ...(context === undefined ? [] : [context])])
      countString(value);
    const normalized = {
      locale,
      namespace,
      baseKey,
      ...(context !== undefined ? { context } : {}),
    };
    families.set(JSON.stringify([locale, namespace, baseKey, context ?? null]), normalized);
  }

  const diagnostics: I18nextPluralFamilyCollisionDiagnostic[] = [];
  let inconclusive = false;
  const append = (diagnostic: I18nextPluralFamilyCollisionDiagnostic): void => {
    if (diagnostics.length >= I18NEXT_PLURAL_FAMILY_COLLISIONS_LIMITS.maxDiagnostics)
      throw new Error('resource limit');
    diagnostics.push(diagnostic);
  };
  const candidates = new Map<
    string,
    Map<string, Map<string, Map<string, I18nextPluralFamilyCollisionIdentity>>>
  >();
  const sortedFamilies = [...families.values()].sort(
    (a, b) =>
      cmp(a.locale, b.locale) ||
      cmp(a.namespace, b.namespace) ||
      cmp(a.baseKey, b.baseKey) ||
      cmp(a.context ?? '', b.context ?? ''),
  );
  const missingCategories = new Set<string>();
  const unknownInventories = new Set<string>();
  for (const family of sortedFamilies) {
    const locale = locales.get(family.locale);
    if (!locale) {
      missingCategories.add(family.locale);
      continue;
    }
    if (!locale.categories) missingCategories.add(family.locale);
    const names = [family.namespace, ...(locale.fallbacks.get(family.namespace) ?? [])];
    for (const namespaceName of names) {
      const namespace = locale.namespaces.get(namespaceName);
      if (!namespace || !namespace.complete)
        unknownInventories.add(JSON.stringify([family.locale, namespaceName]));
      if (!locale.categories) continue;
      for (const category of CATEGORY_ORDER) {
        if (!locale.categories.has(category)) continue;
        const key =
          family.context === undefined
            ? `${family.baseKey}${keySeparator}${category}`
            : `${family.baseKey}${contextSeparator}${family.context}${keySeparator}${category}`;
        if (!namespace?.keys.has(key)) continue;
        const byNamespace = candidates.get(family.locale) ?? new Map();
        candidates.set(family.locale, byNamespace);
        const byKey = byNamespace.get(namespaceName) ?? new Map();
        byNamespace.set(namespaceName, byKey);
        const owners = byKey.get(key) ?? new Map();
        byKey.set(key, owners);
        const identity = familyIdentity(family, category);
        owners.set(
          JSON.stringify([
            identity.namespace,
            identity.baseKey,
            identity.context ?? null,
            identity.category,
          ]),
          identity,
        );
      }
    }
  }
  for (const locale of [...missingCategories].sort(cmp)) {
    inconclusive = true;
    append({ code: 'missing-locale-categories', locale });
  }
  for (const serialized of [...unknownInventories].sort(cmp)) {
    const [locale, namespace] = JSON.parse(serialized) as [string, string];
    inconclusive = true;
    append({ code: 'unknown-key-inventory', locale, namespace });
  }
  for (const [locale, namespaces] of [...candidates].sort(([a], [b]) => cmp(a, b))) {
    for (const [namespace, keys] of [...namespaces].sort(([a], [b]) => cmp(a, b))) {
      for (const [key, owners] of [...keys].sort(([a], [b]) => cmp(a, b))) {
        if (owners.size < 2) continue;
        const ownerList = [...owners.values()].sort(
          (a, b) =>
            cmp(a.namespace, b.namespace) ||
            cmp(a.baseKey, b.baseKey) ||
            cmp(a.context ?? '', b.context ?? '') ||
            cmp(a.category, b.category),
        );
        append({ code: 'ambiguous-key-ownership', locale, namespace, key, families: ownerList });
      }
    }
  }
  return {
    validatorVersion: I18NEXT_PLURAL_FAMILY_COLLISIONS_VERSION,
    evidenceLevel: 'static_tool',
    status: inconclusive ? 'inconclusive' : 'checked',
    diagnostics,
  };
}
