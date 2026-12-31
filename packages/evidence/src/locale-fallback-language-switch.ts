/** Offline comparison of explicit i18next fallback orders over normalized locale inventories. */

export const LOCALE_FALLBACK_LANGUAGE_SWITCH_VERSION = '1.0.0';

export const LOCALE_FALLBACK_LANGUAGE_SWITCH_LIMITS = {
  maxRequestedLocales: 256,
  maxLocales: 512,
  maxNamespaces: 256,
  maxResourceObservations: 512,
  maxLabelLength: 1024,
  maxPathSegments: 32,
  maxRequiredKeys: 5000,
  maxDiagnostics: 20_000,
} as const;

export interface LocaleFallbackResourceObservation {
  readonly locale: string;
  readonly namespace: string;
  readonly file: string;
  readonly tree: unknown;
  readonly complete: boolean;
}

export interface LocaleFallbackSnapshot {
  readonly locales: readonly string[];
  readonly localesComplete: boolean;
  readonly resourcesComplete: boolean;
  readonly fallbackOrderByLocale: Readonly<Record<string, readonly string[]>>;
  readonly resources: readonly LocaleFallbackResourceObservation[];
}

export interface LocaleFallbackLanguageSwitchInput {
  readonly requestedLocales: readonly string[];
  readonly namespaces: readonly string[];
  readonly requiredKeysByNamespace: Readonly<Record<string, readonly (readonly string[])[]>>;
  readonly base: LocaleFallbackSnapshot;
  readonly head: LocaleFallbackSnapshot;
}

export interface LocaleFallbackLanguageSwitchDiagnostic {
  readonly code: 'fallback-language-switch' | 'unknown-resolution';
  readonly requestedLocale: string;
  readonly namespace: string;
  readonly path: readonly string[];
  readonly baseLocale?: string;
  readonly headLocale?: string;
  readonly baseFile?: string;
  readonly headFile?: string;
}

export interface LocaleFallbackLanguageSwitchResult {
  readonly validatorVersion: string;
  readonly evidenceLevel: 'static_tool';
  readonly diagnostics: readonly LocaleFallbackLanguageSwitchDiagnostic[];
}

type Resource = LocaleFallbackResourceObservation;
type SnapshotIndex = {
  readonly locales: Set<string>;
  readonly orders: Map<string, readonly string[]>;
  readonly resources: Map<string, Resource>;
  readonly localesComplete: boolean;
  readonly resourcesComplete: boolean;
};

function plain(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}
function noSymbols(value: object): void {
  if (Object.getOwnPropertySymbols(value).length) throw new Error('invalid input');
}
function data(obj: Record<string, unknown>, key: string): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(obj, key);
  if (!descriptor || !('value' in descriptor)) throw new Error('invalid input');
  return descriptor.value;
}
function label(value: unknown): string {
  if (
    typeof value !== 'string' ||
    !value.trim() ||
    value.length > LOCALE_FALLBACK_LANGUAGE_SWITCH_LIMITS.maxLabelLength
  )
    throw new Error('invalid label');
  return value;
}
function key(locale: string, namespace: string): string {
  return JSON.stringify([locale, namespace]);
}

function validateTree(root: unknown): asserts root is Record<string, unknown> {
  let nodes = 0;
  let characters = 0;
  const seen = new Set<object>();
  function visit(value: unknown, depth: number): void {
    if (++nodes > 20_000 || depth > 32) throw new Error('resource limit');
    if (typeof value === 'string') {
      characters += value.length;
      if (value.length > 100_000 || characters > 1_000_000) throw new Error('resource limit');
      return;
    }
    if (!plain(value) || seen.has(value)) throw new Error('invalid resource tree');
    seen.add(value);
    noSymbols(value);
    for (const [name, descriptor] of Object.entries(Object.getOwnPropertyDescriptors(value))) {
      if (!name || name.length > 1024 || !descriptor.enumerable || !('value' in descriptor))
        throw new Error('invalid resource tree');
      characters += name.length;
      if (characters > 1_000_000) throw new Error('resource limit');
      visit(descriptor.value, depth + 1);
    }
  }
  if (!plain(root)) throw new Error('invalid resource tree');
  visit(root, 0);
}
function resolve(
  tree: Record<string, unknown>,
  path: readonly string[],
): 'missing' | 'unsupported' | 'present' {
  let cursor: unknown = tree;
  for (const segment of path) {
    if (!plain(cursor) || !Object.hasOwn(cursor, segment)) return 'missing';
    cursor = data(cursor, segment);
  }
  return typeof cursor === 'string' ? 'present' : 'unsupported';
}
function snapshot(
  raw: unknown,
  namespaces: Set<string>,
  requestedLocales: Set<string>,
): SnapshotIndex {
  if (!plain(raw)) throw new Error('invalid input');
  noSymbols(raw);
  const rawLocales = data(raw, 'locales');
  const localesComplete = data(raw, 'localesComplete');
  const resourcesComplete = data(raw, 'resourcesComplete');
  const rawOrders = data(raw, 'fallbackOrderByLocale');
  const rawResources = data(raw, 'resources');
  if (
    !Array.isArray(rawLocales) ||
    rawLocales.length > LOCALE_FALLBACK_LANGUAGE_SWITCH_LIMITS.maxLocales ||
    typeof localesComplete !== 'boolean' ||
    typeof resourcesComplete !== 'boolean' ||
    !plain(rawOrders) ||
    !Array.isArray(rawResources) ||
    rawResources.length > LOCALE_FALLBACK_LANGUAGE_SWITCH_LIMITS.maxResourceObservations
  )
    throw new Error('invalid input');
  noSymbols(rawOrders);
  const locales = new Set<string>();
  for (let i = 0; i < rawLocales.length; i++) {
    if (!Object.hasOwn(rawLocales, i)) throw new Error('invalid input');
    const locale = label(rawLocales[i]);
    if (locales.has(locale)) throw new Error('duplicate locale');
    locales.add(locale);
  }
  const orders = new Map<string, readonly string[]>();
  for (const requested of requestedLocales) {
    if (!locales.has(requested)) continue;
    const rawOrder = data(rawOrders, requested);
    if (
      !Array.isArray(rawOrder) ||
      rawOrder.length === 0 ||
      rawOrder.length > LOCALE_FALLBACK_LANGUAGE_SWITCH_LIMITS.maxLocales
    )
      throw new Error('invalid fallback order');
    const order: string[] = [];
    const seen = new Set<string>();
    for (let i = 0; i < rawOrder.length; i++) {
      if (!Object.hasOwn(rawOrder, i)) throw new Error('invalid fallback order');
      const candidate = label(rawOrder[i]);
      if (!locales.has(candidate) || seen.has(candidate)) throw new Error('invalid fallback order');
      seen.add(candidate);
      order.push(candidate);
    }
    if (!seen.has(requested)) throw new Error('invalid fallback order');
    orders.set(requested, order);
  }
  for (const requested of Object.keys(rawOrders))
    if (!requestedLocales.has(requested) || !locales.has(requested))
      throw new Error('invalid fallback order');
  const resources = new Map<string, Resource>();
  for (let i = 0; i < rawResources.length; i++) {
    if (!Object.hasOwn(rawResources, i)) throw new Error('invalid input');
    const item = rawResources[i];
    if (!plain(item)) throw new Error('invalid input');
    noSymbols(item);
    const locale = label(data(item, 'locale'));
    const namespace = label(data(item, 'namespace'));
    const file = label(data(item, 'file'));
    const tree = data(item, 'tree');
    const complete = data(item, 'complete');
    if (!locales.has(locale) || !namespaces.has(namespace) || typeof complete !== 'boolean')
      throw new Error('invalid resource observation');
    validateTree(tree);
    const id = key(locale, namespace);
    if (resources.has(id)) throw new Error('duplicate resource observation');
    resources.set(id, { locale, namespace, file, tree, complete });
  }
  return { locales, localesComplete, resourcesComplete, orders, resources };
}

export function compareLocaleFallbackLanguageSwitches(
  input: LocaleFallbackLanguageSwitchInput,
): LocaleFallbackLanguageSwitchResult {
  if (!plain(input)) throw new Error('invalid input');
  noSymbols(input);
  const rawRequested = data(input, 'requestedLocales');
  const rawNamespaces = data(input, 'namespaces');
  const rawRequired = data(input, 'requiredKeysByNamespace');
  if (
    !Array.isArray(rawRequested) ||
    rawRequested.length > LOCALE_FALLBACK_LANGUAGE_SWITCH_LIMITS.maxRequestedLocales ||
    !Array.isArray(rawNamespaces) ||
    rawNamespaces.length > LOCALE_FALLBACK_LANGUAGE_SWITCH_LIMITS.maxNamespaces ||
    !plain(rawRequired)
  )
    throw new Error('invalid input');
  noSymbols(rawRequired);
  const requested: string[] = [];
  const requestedSet = new Set<string>();
  for (let i = 0; i < rawRequested.length; i++) {
    if (!Object.hasOwn(rawRequested, i)) throw new Error('invalid input');
    const value = label(rawRequested[i]);
    if (requestedSet.has(value)) throw new Error('duplicate requested locale');
    requestedSet.add(value);
    requested.push(value);
  }
  const namespaceList: string[] = [];
  const namespaceSet = new Set<string>();
  for (let i = 0; i < rawNamespaces.length; i++) {
    if (!Object.hasOwn(rawNamespaces, i)) throw new Error('invalid input');
    const value = label(rawNamespaces[i]);
    if (namespaceSet.has(value)) throw new Error('duplicate namespace');
    namespaceSet.add(value);
    namespaceList.push(value);
  }
  const required = new Map<string, readonly (readonly string[])[]>();
  let count = 0;
  for (const namespace of namespaceList) {
    const paths = data(rawRequired, namespace);
    if (!Array.isArray(paths)) throw new Error('invalid required paths');
    const unique = new Map<string, readonly string[]>();
    for (let i = 0; i < paths.length; i++) {
      if (
        !Object.hasOwn(paths, i) ||
        ++count > LOCALE_FALLBACK_LANGUAGE_SWITCH_LIMITS.maxRequiredKeys ||
        !Array.isArray(paths[i]) ||
        paths[i].length === 0 ||
        paths[i].length > LOCALE_FALLBACK_LANGUAGE_SWITCH_LIMITS.maxPathSegments
      )
        throw new Error('invalid required path');
      const path = paths[i] as readonly unknown[];
      const copy: string[] = [];
      for (let j = 0; j < path.length; j++) {
        if (!Object.hasOwn(path, j)) throw new Error('invalid required path');
        copy.push(label(path[j]));
      }
      unique.set(JSON.stringify(copy), copy);
    }
    required.set(
      namespace,
      [...unique.values()].sort((a, b) => {
        const left = JSON.stringify(a);
        const right = JSON.stringify(b);
        return left < right ? -1 : left > right ? 1 : 0;
      }),
    );
  }
  for (const namespace of Object.keys(rawRequired))
    if (!namespaceSet.has(namespace)) throw new Error('invalid required paths');
  const base = snapshot(data(input, 'base'), namespaceSet, requestedSet);
  const head = snapshot(data(input, 'head'), namespaceSet, requestedSet);
  const diagnostics: LocaleFallbackLanguageSwitchDiagnostic[] = [];
  for (const locale of requested) {
    if (
      !base.locales.has(locale) ||
      !head.locales.has(locale) ||
      !base.orders.has(locale) ||
      !head.orders.has(locale)
    )
      throw new Error('invalid requested locale');
    for (const namespace of namespaceList)
      for (const path of required.get(namespace)!) {
        const find = (
          side: SnapshotIndex,
        ): { locale?: string; file?: string; unknown: boolean } => {
          for (const candidate of side.orders.get(locale)!) {
            const resource = side.resources.get(key(candidate, namespace));
            if (!resource) {
              if (!side.resourcesComplete) return { unknown: true };
              continue;
            }
            const state = resolve(resource.tree as Record<string, unknown>, path);
            if (state === 'present')
              return { locale: candidate, file: resource.file, unknown: false };
            if (state === 'unsupported' || !resource.complete) return { unknown: true };
          }
          return { unknown: true };
        };
        const before = find(base);
        const after = find(head);
        if (before.unknown || after.unknown || !before.locale || !after.locale) {
          diagnostics.push({
            code: 'unknown-resolution',
            requestedLocale: locale,
            namespace,
            path,
          });
        } else if (
          before.locale !== after.locale &&
          before.locale !== locale &&
          after.locale !== locale
        ) {
          diagnostics.push({
            code: 'fallback-language-switch',
            requestedLocale: locale,
            namespace,
            path,
            baseLocale: before.locale,
            headLocale: after.locale,
            ...(before.file ? { baseFile: before.file } : {}),
            ...(after.file ? { headFile: after.file } : {}),
          });
        }
        if (diagnostics.length > LOCALE_FALLBACK_LANGUAGE_SWITCH_LIMITS.maxDiagnostics)
          throw new Error('resource limit');
      }
  }
  return {
    validatorVersion: LOCALE_FALLBACK_LANGUAGE_SWITCH_VERSION,
    evidenceLevel: 'static_tool',
    diagnostics,
  };
}
