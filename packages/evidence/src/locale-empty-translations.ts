/** Detect required i18next strings that are blank in decoded resources. */
export const LOCALE_EMPTY_TRANSLATIONS_VERSION = '1.0.0';

export const LOCALE_EMPTY_TRANSLATIONS_LIMITS = {
  maxNamespaces: 256,
  maxResourceObservations: 512,
  maxNamespaceLength: 256,
  maxFilePathLength: 1024,
  maxRequiredKeys: 5000,
  maxPathSegments: 32,
  maxSegmentLength: 1024,
  maxTreeNodes: 20000,
  maxTreeDepth: 32,
  maxTreeCharacters: 1000000,
  maxStringLength: 100000,
  maxDiagnostics: 20000,
} as const;

export interface EmptyTranslationResource {
  readonly namespace: string;
  readonly file: string;
  readonly tree: unknown;
  readonly complete: boolean;
}

export interface LocaleEmptyTranslationsInput {
  readonly namespaces: readonly string[];
  readonly requiredKeysByNamespace: Readonly<Record<string, readonly (readonly string[])[]>>;
  readonly sourceResources: readonly EmptyTranslationResource[];
  readonly targetResources: readonly EmptyTranslationResource[];
  readonly exemptions: readonly { readonly namespace: string; readonly path: readonly string[] }[];
}

export interface EmptyTranslationLocation {
  readonly namespace: string;
  readonly path: readonly string[];
}

export interface EmptyTranslationDiagnostic extends EmptyTranslationLocation {
  readonly code: 'empty-translation';
  readonly sourceFile: string;
  readonly targetFile: string;
}

export interface EmptyTranslationCoverage extends EmptyTranslationLocation {
  readonly status: 'checked' | 'unknown' | 'exempt';
}

export interface LocaleEmptyTranslationsResult {
  readonly validatorVersion: string;
  readonly evidenceLevel: 'static_tool';
  readonly diagnostics: readonly EmptyTranslationDiagnostic[];
  readonly coverage: readonly EmptyTranslationCoverage[];
}

function plain(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function ownValue(object: Record<string, unknown>, key: string): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(object, key);
  if (!descriptor || !('value' in descriptor)) throw new Error('invalid input');
  return descriptor.value;
}

function label(value: unknown, limit: number, error: string): string {
  if (typeof value !== 'string' || !value.trim() || value.length > limit) throw new Error(error);
  return value;
}

function validateTree(root: unknown): asserts root is Record<string, unknown> {
  let nodes = 0;
  let characters = 0;
  const seen = new Set<object>();
  function visit(value: unknown, depth: number): void {
    if (
      ++nodes > LOCALE_EMPTY_TRANSLATIONS_LIMITS.maxTreeNodes ||
      depth > LOCALE_EMPTY_TRANSLATIONS_LIMITS.maxTreeDepth
    )
      throw new Error('resource limit');
    if (typeof value === 'string') {
      if (value.length > LOCALE_EMPTY_TRANSLATIONS_LIMITS.maxStringLength)
        throw new Error('resource limit');
      characters += value.length;
      if (characters > LOCALE_EMPTY_TRANSLATIONS_LIMITS.maxTreeCharacters)
        throw new Error('resource limit');
      return;
    }
    if (!plain(value) || seen.has(value)) throw new Error('invalid resource tree');
    seen.add(value);
    if (Object.getOwnPropertySymbols(value).length) throw new Error('invalid resource tree');
    for (const [key, descriptor] of Object.entries(Object.getOwnPropertyDescriptors(value))) {
      if (
        !key ||
        key.length > LOCALE_EMPTY_TRANSLATIONS_LIMITS.maxSegmentLength ||
        !descriptor.enumerable ||
        !('value' in descriptor)
      )
        throw new Error('invalid resource tree');
      characters += key.length;
      if (characters > LOCALE_EMPTY_TRANSLATIONS_LIMITS.maxTreeCharacters)
        throw new Error('resource limit');
      visit(descriptor.value, depth + 1);
    }
  }
  if (!plain(root)) throw new Error('invalid resource tree');
  visit(root, 0);
}

function indexResources(value: unknown): Map<string, EmptyTranslationResource> {
  if (
    !Array.isArray(value) ||
    value.length > LOCALE_EMPTY_TRANSLATIONS_LIMITS.maxResourceObservations
  )
    throw new Error('resource limit');
  const result = new Map<string, EmptyTranslationResource>();
  for (let i = 0; i < value.length; i++) {
    if (!Object.hasOwn(value, i) || !plain(value[i])) throw new Error('invalid input');
    const item = value[i] as Record<string, unknown>;
    if (Object.getOwnPropertySymbols(item).length) throw new Error('invalid input');
    const namespace = label(
      ownValue(item, 'namespace'),
      LOCALE_EMPTY_TRANSLATIONS_LIMITS.maxNamespaceLength,
      'invalid namespace',
    );
    const file = label(
      ownValue(item, 'file'),
      LOCALE_EMPTY_TRANSLATIONS_LIMITS.maxFilePathLength,
      'invalid file',
    );
    const tree = ownValue(item, 'tree');
    const complete = ownValue(item, 'complete');
    if (typeof complete !== 'boolean') throw new Error('invalid input');
    validateTree(tree);
    if (result.has(namespace)) throw new Error('duplicate namespace record');
    result.set(namespace, { namespace, file, tree, complete });
  }
  return result;
}

function lookup(root: Record<string, unknown>, path: readonly string[]): unknown {
  let value: unknown = root;
  for (const segment of path) {
    if (!plain(value) || !Object.hasOwn(value, segment)) return undefined;
    value = Object.getOwnPropertyDescriptor(value, segment)?.value;
  }
  return value;
}

function comparePaths(a: readonly string[], b: readonly string[]): number {
  const left = JSON.stringify(a);
  const right = JSON.stringify(b);
  return left < right ? -1 : left > right ? 1 : 0;
}

export function detectEmptyLocaleTranslations(
  input: LocaleEmptyTranslationsInput,
): LocaleEmptyTranslationsResult {
  if (!plain(input) || Object.getOwnPropertySymbols(input).length) throw new Error('invalid input');
  const rawNamespaces = ownValue(input, 'namespaces');
  const rawRequired = ownValue(input, 'requiredKeysByNamespace');
  const rawExemptions = ownValue(input, 'exemptions');
  if (!Array.isArray(rawNamespaces) || !plain(rawRequired) || !Array.isArray(rawExemptions))
    throw new Error('invalid input');
  if (rawNamespaces.length > LOCALE_EMPTY_TRANSLATIONS_LIMITS.maxNamespaces)
    throw new Error('resource limit');
  if (Object.getOwnPropertySymbols(rawRequired).length) throw new Error('invalid input');

  const namespaces: string[] = [];
  const namespaceSet = new Set<string>();
  for (let i = 0; i < rawNamespaces.length; i++) {
    if (!Object.hasOwn(rawNamespaces, i)) throw new Error('invalid input');
    const namespace = label(
      rawNamespaces[i],
      LOCALE_EMPTY_TRANSLATIONS_LIMITS.maxNamespaceLength,
      'invalid namespace',
    );
    if (namespaceSet.has(namespace)) throw new Error('duplicate namespace');
    namespaceSet.add(namespace);
    namespaces.push(namespace);
  }
  for (const namespace of Object.keys(rawRequired))
    if (!namespaceSet.has(namespace)) throw new Error('invalid input');

  const required = new Map<string, readonly (readonly string[])[]>();
  let keyCount = 0;
  for (const namespace of namespaces) {
    const paths = ownValue(rawRequired, namespace);
    if (!Array.isArray(paths)) throw new Error('invalid input');
    keyCount += paths.length;
    if (keyCount > LOCALE_EMPTY_TRANSLATIONS_LIMITS.maxRequiredKeys)
      throw new Error('resource limit');
    const unique = new Map<string, readonly string[]>();
    for (let i = 0; i < paths.length; i++) {
      const path = paths[i];
      if (
        !Object.hasOwn(paths, i) ||
        !Array.isArray(path) ||
        path.length < 1 ||
        path.length > LOCALE_EMPTY_TRANSLATIONS_LIMITS.maxPathSegments
      )
        throw new Error('invalid path');
      for (let j = 0; j < path.length; j++)
        if (
          !Object.hasOwn(path, j) ||
          typeof path[j] !== 'string' ||
          !path[j] ||
          path[j]!.length > LOCALE_EMPTY_TRANSLATIONS_LIMITS.maxSegmentLength
        )
          throw new Error('invalid path');
      unique.set(JSON.stringify(path), [...path]);
    }
    required.set(namespace, [...unique.values()].sort(comparePaths));
  }

  const exemptions = new Set<string>();
  if (rawExemptions.length > LOCALE_EMPTY_TRANSLATIONS_LIMITS.maxRequiredKeys)
    throw new Error('resource limit');
  for (let i = 0; i < rawExemptions.length; i++) {
    if (!Object.hasOwn(rawExemptions, i) || !plain(rawExemptions[i]))
      throw new Error('invalid input');
    const exemption = rawExemptions[i] as Record<string, unknown>;
    const namespace = ownValue(exemption, 'namespace');
    const path = ownValue(exemption, 'path');
    if (
      typeof namespace !== 'string' ||
      !namespaceSet.has(namespace) ||
      !Array.isArray(path) ||
      path.length < 1 ||
      path.length > LOCALE_EMPTY_TRANSLATIONS_LIMITS.maxPathSegments ||
      path.some(
        (part) =>
          typeof part !== 'string' ||
          !part ||
          part.length > LOCALE_EMPTY_TRANSLATIONS_LIMITS.maxSegmentLength,
      )
    )
      throw new Error('invalid input');
    exemptions.add(JSON.stringify([namespace, path]));
  }

  const sources = indexResources(ownValue(input, 'sourceResources'));
  const targets = indexResources(ownValue(input, 'targetResources'));
  const coverage: EmptyTranslationCoverage[] = [];
  const diagnostics: EmptyTranslationDiagnostic[] = [];
  for (const namespace of namespaces) {
    const source = sources.get(namespace);
    const target = targets.get(namespace);
    for (const path of required.get(namespace)!) {
      const identity = JSON.stringify([namespace, path]);
      if (exemptions.has(identity)) {
        coverage.push({ namespace, path, status: 'exempt' });
        continue;
      }
      if (!source || !target) {
        coverage.push({ namespace, path, status: 'unknown' });
        continue;
      }
      const from = lookup(source.tree as Record<string, unknown>, path);
      const to = lookup(target.tree as Record<string, unknown>, path);
      if (typeof from !== 'string' || typeof to !== 'string') {
        if (
          (from === undefined && !source.complete) ||
          (to === undefined && !target.complete) ||
          (from !== undefined && typeof from !== 'string') ||
          (to !== undefined && typeof to !== 'string')
        )
          coverage.push({ namespace, path, status: 'unknown' });
        continue;
      }
      coverage.push({ namespace, path, status: 'checked' });
      if (from.trim().length > 0 && to.trim().length === 0) {
        if (diagnostics.length >= LOCALE_EMPTY_TRANSLATIONS_LIMITS.maxDiagnostics)
          throw new Error('resource limit');
        diagnostics.push({
          code: 'empty-translation',
          namespace,
          sourceFile: source.file,
          targetFile: target.file,
          path,
        });
      }
    }
  }
  return {
    validatorVersion: LOCALE_EMPTY_TRANSLATIONS_VERSION,
    evidenceLevel: 'static_tool',
    diagnostics,
    coverage,
  };
}
