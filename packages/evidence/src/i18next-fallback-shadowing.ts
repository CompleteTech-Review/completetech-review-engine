/**
 * Offline detection of incompatible local i18next translations that shadow an
 * otherwise usable fallback locale. Uses caller-supplied ordered locale chains,
 * parsed namespace inventories, and explicit resolution settings. Never chooses
 * application defaults, loads resources, runs i18next, or exposes translation bodies.
 */

export const I18NEXT_FALLBACK_SHADOWING_VERSION = '1.0.0';

export const I18NEXT_FALLBACK_SHADOWING_LIMITS = {
  maxLocales: 64,
  maxInventories: 64,
  maxNamespaces: 256,
  maxResourcesPerLocale: 512,
  maxLocaleLength: 128,
  maxNamespaceLength: 256,
  maxFilePathLength: 1_024,
  maxRequiredKeys: 5_000,
  maxPathDepth: 32,
  maxPathSegmentLength: 1_024,
  maxTotalPathCharacters: 1_000_000,
  maxTreeNodes: 20_000,
  maxTreeDepth: 32,
  maxValueLength: 100_000,
  maxKeyLength: 1_024,
  maxTotalCharacters: 1_000_000,
  maxVariableLength: 1_024,
  maxVariablesPerMessage: 5_000,
  maxDiagnostics: 20_000,
} as const;

export type EmptyValuePolicy = 'treat-as-present' | 'fall-through' | 'uncertain';

export interface FallbackShadowingNamespaceResource {
  readonly namespace: string;
  readonly file: string;
  readonly tree: unknown;
  readonly complete: boolean;
}

export interface LocaleNamespaceInventory {
  readonly locale: string;
  readonly namespacesComplete: boolean;
  readonly resources: readonly FallbackShadowingNamespaceResource[];
}

export interface FallbackResolutionSettings {
  readonly interpolation: { readonly prefix: string; readonly suffix: string };
  readonly emptyValuePolicy: EmptyValuePolicy;
}

export interface I18nextFallbackShadowingInput {
  readonly localeChain: readonly string[];
  readonly sourceLocale: string;
  readonly namespaces: readonly string[];
  readonly requiredKeysByNamespace: Readonly<Record<string, readonly (readonly string[])[]>>;
  readonly inventories: readonly LocaleNamespaceInventory[];
  readonly resolution: FallbackResolutionSettings;
}

export type EscapingMode = 'escaped' | 'unescaped';
export type FallbackKind = 'direct' | 'transitive';

export type FallbackShadowingUncertaintyReason =
  | 'missing-source-inventory'
  | 'incomplete-source-inventory'
  | 'missing-locale-inventory'
  | 'incomplete-locale-inventory'
  | 'empty-value-ambiguity'
  | 'missing-fallback-inventory'
  | 'incomplete-fallback-inventory'
  | 'unsupported-fallback-syntax'
  | 'empty-fallback-ambiguity';

export type FallbackShadowingDiagnosticCode =
  | 'fallback-shadowed'
  | 'missing-variable'
  | 'missing-key'
  | 'missing-source-key'
  | 'unsupported-syntax'
  | 'uncertain-resolution';

export interface FallbackShadowingDiagnostic {
  readonly code: FallbackShadowingDiagnosticCode;
  readonly namespace: string;
  readonly path: readonly string[];
  readonly locale?: string;
  readonly file?: string;
  readonly fallbackLocale?: string;
  readonly fallbackFile?: string;
  readonly variable?: string;
  readonly escaping?: EscapingMode;
  readonly fallbackKind?: FallbackKind;
  readonly fallbackDistance?: number;
  readonly reason?: FallbackShadowingUncertaintyReason;
}

export type FallbackShadowingKeyStatus =
  'compatible' | 'shadowed' | 'missing-variable' | 'missing' | 'unsupported' | 'uncertain';

export interface FallbackShadowingKeySummary {
  readonly namespace: string;
  readonly path: readonly string[];
  readonly status: FallbackShadowingKeyStatus;
  readonly resolvedLocale?: string;
  readonly fallbackLocale?: string;
}

export interface I18nextFallbackShadowingResult {
  readonly validatorVersion: string;
  readonly evidenceLevel: 'static_tool';
  readonly keys: readonly FallbackShadowingKeySummary[];
  readonly diagnostics: readonly FallbackShadowingDiagnostic[];
}

type Tree = { readonly [key: string]: string | Tree };

const VALID_EMPTY_VALUE_POLICIES = new Set<string>([
  'treat-as-present',
  'fall-through',
  'uncertain',
]);

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function comparePaths(a: readonly string[], b: readonly string[]): number {
  return compareStrings(JSON.stringify(a), JSON.stringify(b));
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function assertNoSymbols(obj: object): void {
  if (Object.getOwnPropertySymbols(obj).length > 0) throw new Error('invalid input');
}

function readDataProperty(obj: Record<string, unknown>, key: string): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(obj, key);
  if (!descriptor || !('value' in descriptor)) throw new Error('invalid input');
  return descriptor.value;
}

function validateLabel(value: unknown, maxLength: number, errorMessage: string): string {
  if (typeof value !== 'string' || !value.trim() || value.length > maxLength) {
    throw new Error(errorMessage);
  }
  return value;
}

function validateTree(root: unknown): asserts root is Tree {
  let nodes = 0;
  let characters = 0;
  const seen = new Set<object>();
  function visit(value: unknown, depth: number): void {
    if (
      ++nodes > I18NEXT_FALLBACK_SHADOWING_LIMITS.maxTreeNodes ||
      depth > I18NEXT_FALLBACK_SHADOWING_LIMITS.maxTreeDepth
    ) {
      throw new Error('resource limit');
    }
    if (typeof value === 'string') {
      characters += value.length;
      if (
        value.length > I18NEXT_FALLBACK_SHADOWING_LIMITS.maxValueLength ||
        characters > I18NEXT_FALLBACK_SHADOWING_LIMITS.maxTotalCharacters
      ) {
        throw new Error('resource limit');
      }
      return;
    }
    if (!isPlainObject(value) || seen.has(value)) throw new Error('invalid resource tree');
    seen.add(value);
    if (Object.getOwnPropertySymbols(value).length > 0) throw new Error('invalid resource tree');
    for (const [key, descriptor] of Object.entries(Object.getOwnPropertyDescriptors(value))) {
      if (
        !key ||
        key.length > I18NEXT_FALLBACK_SHADOWING_LIMITS.maxKeyLength ||
        !descriptor.enumerable ||
        !('value' in descriptor)
      ) {
        throw new Error('invalid resource tree');
      }
      characters += key.length;
      if (characters > I18NEXT_FALLBACK_SHADOWING_LIMITS.maxTotalCharacters) {
        throw new Error('resource limit');
      }
      visit(descriptor.value, depth + 1);
    }
  }
  if (!isPlainObject(root)) throw new Error('invalid resource tree');
  visit(root, 0);
}

function lookup(tree: Tree, path: readonly string[]): string | Tree | undefined {
  let current: string | Tree = tree;
  for (const segment of path) {
    if (typeof current === 'string' || !Object.hasOwn(current, segment)) return undefined;
    current = current[segment]!;
  }
  return current;
}

// Accepts only simple default {{...}} interpolation without formatters, nesting,
// or malformed braces. Unsupported constructs return undefined so callers never
// confuse unparseable syntax with missing variables.
function parseVariables(text: string): Map<string, EscapingMode> | undefined {
  if (text.includes('$t(')) return undefined;
  const result = new Map<string, EscapingMode>();
  let position = 0;
  while (position < text.length) {
    const start = text.indexOf('{{', position);
    const stray = text.indexOf('}}', position);
    if (stray !== -1 && (start === -1 || stray < start)) return undefined;
    const plain = text.slice(position, start === -1 ? text.length : start);
    if (/[{}]/.test(plain)) return undefined;
    if (start === -1) break;
    const end = text.indexOf('}}', start + 2);
    if (end === -1) return undefined;
    const contents = text.slice(start + 2, end);
    if (/[\n\r\u2028\u2029{}]/.test(contents)) return undefined;
    const unescaped = contents.startsWith('-');
    const name = (unescaped ? contents.slice(1) : contents).trim();
    if (
      !name ||
      name.length > I18NEXT_FALLBACK_SHADOWING_LIMITS.maxVariableLength ||
      !/^[\p{L}\p{M}\p{N}_.$]+$/u.test(name)
    ) {
      return undefined;
    }
    const escaping: EscapingMode = unescaped ? 'unescaped' : 'escaped';
    const identity = `${escaping}\0${name}`;
    if (
      !result.has(identity) &&
      result.size >= I18NEXT_FALLBACK_SHADOWING_LIMITS.maxVariablesPerMessage
    ) {
      return undefined;
    }
    result.set(identity, escaping);
    position = end + 2;
  }
  return result;
}

function compareVariableKeys(a: string, b: string): number {
  const nameA = a.slice(a.indexOf('\0') + 1);
  const nameB = b.slice(b.indexOf('\0') + 1);
  const byName = compareStrings(nameA, nameB);
  return byName !== 0 ? byName : compareStrings(a, b);
}

interface ParsedInventory {
  readonly locale: string;
  readonly namespacesComplete: boolean;
  readonly resources: Map<string, FallbackShadowingNamespaceResource>;
}

function indexInventories(raw: unknown): Map<string, ParsedInventory> {
  if (!Array.isArray(raw)) throw new Error('invalid input');
  if (raw.length > I18NEXT_FALLBACK_SHADOWING_LIMITS.maxInventories) {
    throw new Error('resource limit');
  }
  const byLocale = new Map<string, ParsedInventory>();
  for (let i = 0; i < raw.length; i++) {
    if (!Object.hasOwn(raw, i)) throw new Error('invalid input');
    const item = raw[i];
    if (!isPlainObject(item)) throw new Error('invalid input');
    assertNoSymbols(item);

    const locale = validateLabel(
      readDataProperty(item, 'locale'),
      I18NEXT_FALLBACK_SHADOWING_LIMITS.maxLocaleLength,
      'invalid locale',
    );
    const namespacesComplete = readDataProperty(item, 'namespacesComplete');
    const rawResources = readDataProperty(item, 'resources');
    if (typeof namespacesComplete !== 'boolean' || !Array.isArray(rawResources)) {
      throw new Error('invalid input');
    }
    if (rawResources.length > I18NEXT_FALLBACK_SHADOWING_LIMITS.maxResourcesPerLocale) {
      throw new Error('resource limit');
    }
    if (byLocale.has(locale)) throw new Error('duplicate locale inventory');

    const resources = new Map<string, FallbackShadowingNamespaceResource>();
    for (let j = 0; j < rawResources.length; j++) {
      if (!Object.hasOwn(rawResources, j)) throw new Error('invalid input');
      const resource = rawResources[j];
      if (!isPlainObject(resource)) throw new Error('invalid input');
      assertNoSymbols(resource);

      const namespace = validateLabel(
        readDataProperty(resource, 'namespace'),
        I18NEXT_FALLBACK_SHADOWING_LIMITS.maxNamespaceLength,
        'invalid namespace',
      );
      const file = validateLabel(
        readDataProperty(resource, 'file'),
        I18NEXT_FALLBACK_SHADOWING_LIMITS.maxFilePathLength,
        'invalid file',
      );
      const tree = readDataProperty(resource, 'tree');
      const complete = readDataProperty(resource, 'complete');
      if (typeof complete !== 'boolean') throw new Error('invalid input');
      validateTree(tree);
      if (resources.has(namespace)) throw new Error('duplicate namespace record');
      resources.set(namespace, { namespace, file, tree, complete });
    }
    byLocale.set(locale, { locale, namespacesComplete, resources });
  }
  return byLocale;
}

type LookupOutcome =
  | { readonly kind: 'absent' }
  | {
      readonly kind: 'found';
      readonly locale: string;
      readonly file: string;
      readonly value: string;
    }
  | {
      readonly kind: 'unsupported';
      readonly locale: string;
      readonly file: string;
    }
  | {
      readonly kind: 'uncertain';
      readonly locale: string;
      readonly file?: string;
      readonly reason: FallbackShadowingUncertaintyReason;
    };

function resolveInLocale(
  locale: string,
  inventory: ParsedInventory | undefined,
  namespace: string,
  path: readonly string[],
  emptyValuePolicy: EmptyValuePolicy,
  isFallbackLookahead: boolean,
): LookupOutcome {
  if (!inventory) {
    return {
      kind: 'uncertain',
      locale,
      reason: isFallbackLookahead ? 'missing-fallback-inventory' : 'missing-locale-inventory',
    };
  }
  const resource = inventory.resources.get(namespace);
  if (!resource) {
    if (!inventory.namespacesComplete) {
      return {
        kind: 'uncertain',
        locale,
        reason: isFallbackLookahead
          ? 'incomplete-fallback-inventory'
          : 'incomplete-locale-inventory',
      };
    }
    return { kind: 'absent' };
  }
  const leaf = lookup(resource.tree as Tree, path);
  if (leaf === undefined) {
    if (!resource.complete) {
      return {
        kind: 'uncertain',
        locale,
        file: resource.file,
        reason: isFallbackLookahead
          ? 'incomplete-fallback-inventory'
          : 'incomplete-locale-inventory',
      };
    }
    return { kind: 'absent' };
  }
  if (typeof leaf !== 'string') {
    return { kind: 'unsupported', locale, file: resource.file };
  }
  if (leaf.trim().length === 0) {
    if (emptyValuePolicy === 'fall-through') return { kind: 'absent' };
    if (emptyValuePolicy === 'uncertain') {
      return {
        kind: 'uncertain',
        locale,
        file: resource.file,
        reason: isFallbackLookahead ? 'empty-fallback-ambiguity' : 'empty-value-ambiguity',
      };
    }
  }
  return { kind: 'found', locale, file: resource.file, value: leaf };
}

export function detectI18nextFallbackShadowing(
  input: I18nextFallbackShadowingInput,
): I18nextFallbackShadowingResult {
  if (!isPlainObject(input)) throw new Error('invalid input');
  assertNoSymbols(input);

  const rawLocaleChain = readDataProperty(input, 'localeChain');
  const rawSourceLocale = readDataProperty(input, 'sourceLocale');
  const rawNamespaces = readDataProperty(input, 'namespaces');
  const rawRequiredKeys = readDataProperty(input, 'requiredKeysByNamespace');
  const rawInventories = readDataProperty(input, 'inventories');
  const rawResolution = readDataProperty(input, 'resolution');

  if (
    !Array.isArray(rawLocaleChain) ||
    !Array.isArray(rawNamespaces) ||
    !isPlainObject(rawRequiredKeys) ||
    !isPlainObject(rawResolution)
  ) {
    throw new Error('invalid input');
  }
  assertNoSymbols(rawRequiredKeys);
  assertNoSymbols(rawResolution);

  if (rawLocaleChain.length === 0) throw new Error('invalid locale chain');
  if (rawLocaleChain.length > I18NEXT_FALLBACK_SHADOWING_LIMITS.maxLocales) {
    throw new Error('resource limit');
  }
  const localeChain: string[] = [];
  const localeSet = new Set<string>();
  for (let i = 0; i < rawLocaleChain.length; i++) {
    if (!Object.hasOwn(rawLocaleChain, i)) throw new Error('invalid input');
    const locale = validateLabel(
      rawLocaleChain[i],
      I18NEXT_FALLBACK_SHADOWING_LIMITS.maxLocaleLength,
      'invalid locale',
    );
    if (localeSet.has(locale)) throw new Error('duplicate locale in chain');
    localeSet.add(locale);
    localeChain.push(locale);
  }

  const sourceLocale = validateLabel(
    rawSourceLocale,
    I18NEXT_FALLBACK_SHADOWING_LIMITS.maxLocaleLength,
    'invalid locale',
  );

  const rawInterpolation = readDataProperty(rawResolution, 'interpolation');
  const rawEmptyValuePolicy = readDataProperty(rawResolution, 'emptyValuePolicy');
  if (!isPlainObject(rawInterpolation)) throw new Error('invalid input');
  assertNoSymbols(rawInterpolation);
  const prefix = readDataProperty(rawInterpolation, 'prefix');
  const suffix = readDataProperty(rawInterpolation, 'suffix');
  if (typeof prefix !== 'string' || typeof suffix !== 'string') {
    throw new Error('invalid input');
  }
  if (
    typeof rawEmptyValuePolicy !== 'string' ||
    !VALID_EMPTY_VALUE_POLICIES.has(rawEmptyValuePolicy)
  ) {
    throw new Error('invalid empty value policy');
  }
  const emptyValuePolicy = rawEmptyValuePolicy as EmptyValuePolicy;
  const supportedDelimiters = prefix === '{{' && suffix === '}}';

  if (rawNamespaces.length > I18NEXT_FALLBACK_SHADOWING_LIMITS.maxNamespaces) {
    throw new Error('resource limit');
  }
  const namespaceSet = new Set<string>();
  for (let i = 0; i < rawNamespaces.length; i++) {
    if (!Object.hasOwn(rawNamespaces, i)) throw new Error('invalid input');
    const namespace = validateLabel(
      rawNamespaces[i],
      I18NEXT_FALLBACK_SHADOWING_LIMITS.maxNamespaceLength,
      'invalid namespace',
    );
    if (namespaceSet.has(namespace)) throw new Error('duplicate namespace');
    namespaceSet.add(namespace);
  }
  for (const key of Object.keys(rawRequiredKeys)) {
    if (!namespaceSet.has(key)) throw new Error('invalid input');
  }

  const orderedNamespaces = [...namespaceSet].sort(compareStrings);
  const requiredByNamespace = new Map<string, readonly (readonly string[])[]>();
  let totalKeys = 0;
  let totalPathCharacters = 0;
  for (const namespace of orderedNamespaces) {
    const rawPaths = readDataProperty(rawRequiredKeys, namespace);
    if (!Array.isArray(rawPaths)) throw new Error('invalid input');
    totalKeys += rawPaths.length;
    if (totalKeys > I18NEXT_FALLBACK_SHADOWING_LIMITS.maxRequiredKeys) {
      throw new Error('resource limit');
    }
    const unique = new Map<string, readonly string[]>();
    for (let i = 0; i < rawPaths.length; i++) {
      if (!Object.hasOwn(rawPaths, i)) throw new Error('invalid input');
      const path = rawPaths[i];
      if (
        !Array.isArray(path) ||
        path.length === 0 ||
        path.length > I18NEXT_FALLBACK_SHADOWING_LIMITS.maxPathDepth
      ) {
        throw new Error('invalid path');
      }
      const copy: string[] = [];
      for (let j = 0; j < path.length; j++) {
        if (!Object.hasOwn(path, j)) throw new Error('invalid path');
        const segment = path[j];
        if (
          typeof segment !== 'string' ||
          !segment ||
          segment.length > I18NEXT_FALLBACK_SHADOWING_LIMITS.maxPathSegmentLength
        ) {
          throw new Error('invalid path');
        }
        totalPathCharacters += segment.length;
        if (totalPathCharacters > I18NEXT_FALLBACK_SHADOWING_LIMITS.maxTotalPathCharacters) {
          throw new Error('resource limit');
        }
        copy.push(segment);
      }
      unique.set(JSON.stringify(copy), copy);
    }
    requiredByNamespace.set(namespace, [...unique.values()].sort(comparePaths));
  }

  const inventories = indexInventories(rawInventories);
  const sourceInventory = inventories.get(sourceLocale);
  const keys: FallbackShadowingKeySummary[] = [];
  const diagnostics: FallbackShadowingDiagnostic[] = [];

  function append(diagnostic: FallbackShadowingDiagnostic): void {
    if (diagnostics.length >= I18NEXT_FALLBACK_SHADOWING_LIMITS.maxDiagnostics) {
      throw new Error('resource limit');
    }
    diagnostics.push(diagnostic);
  }

  for (const namespace of orderedNamespaces) {
    for (const path of requiredByNamespace.get(namespace)!) {
      if (!sourceInventory) {
        keys.push({ namespace, path, status: 'uncertain' });
        append({
          code: 'uncertain-resolution',
          namespace,
          path,
          locale: sourceLocale,
          reason: 'missing-source-inventory',
        });
        continue;
      }

      const sourceResource = sourceInventory.resources.get(namespace);
      if (!sourceResource) {
        if (sourceInventory.namespacesComplete) {
          keys.push({ namespace, path, status: 'missing' });
          append({ code: 'missing-source-key', namespace, path, locale: sourceLocale });
        } else {
          keys.push({ namespace, path, status: 'uncertain' });
          append({
            code: 'uncertain-resolution',
            namespace,
            path,
            locale: sourceLocale,
            reason: 'incomplete-source-inventory',
          });
        }
        continue;
      }

      const sourceLeaf = lookup(sourceResource.tree as Tree, path);
      if (sourceLeaf === undefined) {
        if (sourceResource.complete) {
          keys.push({ namespace, path, status: 'missing' });
          append({
            code: 'missing-source-key',
            namespace,
            path,
            locale: sourceLocale,
            file: sourceResource.file,
          });
        } else {
          keys.push({ namespace, path, status: 'uncertain' });
          append({
            code: 'uncertain-resolution',
            namespace,
            path,
            locale: sourceLocale,
            file: sourceResource.file,
            reason: 'incomplete-source-inventory',
          });
        }
        continue;
      }

      if (typeof sourceLeaf !== 'string') {
        keys.push({ namespace, path, status: 'unsupported' });
        append({
          code: 'unsupported-syntax',
          namespace,
          path,
          locale: sourceLocale,
          file: sourceResource.file,
        });
        continue;
      }

      const sourceVars = supportedDelimiters ? parseVariables(sourceLeaf) : undefined;
      if (!sourceVars) {
        keys.push({ namespace, path, status: 'unsupported' });
        append({
          code: 'unsupported-syntax',
          namespace,
          path,
          locale: sourceLocale,
          file: sourceResource.file,
        });
        continue;
      }

      let resolved = false;
      for (let i = 0; i < localeChain.length; i++) {
        const locale = localeChain[i]!;
        const outcome = resolveInLocale(
          locale,
          inventories.get(locale),
          namespace,
          path,
          emptyValuePolicy,
          false,
        );
        if (outcome.kind === 'absent') continue;
        resolved = true;

        if (outcome.kind === 'uncertain') {
          keys.push({ namespace, path, status: 'uncertain' });
          append({
            code: 'uncertain-resolution',
            namespace,
            path,
            locale: outcome.locale,
            ...(outcome.file !== undefined ? { file: outcome.file } : {}),
            reason: outcome.reason,
          });
          break;
        }

        if (outcome.kind === 'unsupported') {
          keys.push({ namespace, path, status: 'unsupported' });
          append({
            code: 'unsupported-syntax',
            namespace,
            path,
            locale: outcome.locale,
            file: outcome.file,
          });
          break;
        }

        const candidateVars = parseVariables(outcome.value);
        if (!candidateVars) {
          keys.push({ namespace, path, status: 'unsupported' });
          append({
            code: 'unsupported-syntax',
            namespace,
            path,
            locale: outcome.locale,
            file: outcome.file,
          });
          break;
        }

        const missingFromCandidate = [...sourceVars.keys()]
          .filter((key) => !candidateVars.has(key))
          .sort(compareVariableKeys);

        if (missingFromCandidate.length === 0) {
          keys.push({
            namespace,
            path,
            status: 'compatible',
            resolvedLocale: outcome.locale,
          });
          break;
        }

        let fallbackIndex = -1;
        let fallbackOutcome: LookupOutcome | undefined;
        let fallbackVars: Map<string, EscapingMode> | undefined;

        for (let j = i + 1; j < localeChain.length; j++) {
          const fallbackLocale = localeChain[j]!;
          const candidateFallback = resolveInLocale(
            fallbackLocale,
            inventories.get(fallbackLocale),
            namespace,
            path,
            emptyValuePolicy,
            true,
          );
          if (candidateFallback.kind === 'absent') continue;
          fallbackIndex = j;
          fallbackOutcome = candidateFallback;
          if (candidateFallback.kind === 'found') {
            fallbackVars = parseVariables(candidateFallback.value);
          }
          break;
        }

        if (
          fallbackOutcome &&
          (fallbackOutcome.kind === 'uncertain' ||
            fallbackOutcome.kind === 'unsupported' ||
            (fallbackOutcome.kind === 'found' && !fallbackVars))
        ) {
          const reason: FallbackShadowingUncertaintyReason =
            fallbackOutcome.kind === 'uncertain'
              ? fallbackOutcome.reason
              : 'unsupported-fallback-syntax';
          keys.push({
            namespace,
            path,
            status: 'uncertain',
            resolvedLocale: outcome.locale,
          });
          append({
            code: 'uncertain-resolution',
            namespace,
            path,
            locale: outcome.locale,
            file: outcome.file,
            fallbackLocale: fallbackOutcome.locale,
            ...(fallbackOutcome.file !== undefined ? { fallbackFile: fallbackOutcome.file } : {}),
            reason,
          });
          break;
        }

        let shadowedAny = false;
        const fallbackDistance = fallbackIndex >= 0 ? fallbackIndex - i : undefined;

        for (const identity of missingFromCandidate) {
          const [escaping, variable] = identity.split('\0') as [EscapingMode, string];
          if (
            fallbackOutcome &&
            fallbackOutcome.kind === 'found' &&
            fallbackVars &&
            fallbackVars.has(identity) &&
            fallbackDistance !== undefined
          ) {
            shadowedAny = true;
            const fallbackKind: FallbackKind = fallbackDistance === 1 ? 'direct' : 'transitive';
            append({
              code: 'fallback-shadowed',
              namespace,
              path,
              locale: outcome.locale,
              file: outcome.file,
              fallbackLocale: fallbackOutcome.locale,
              fallbackFile: fallbackOutcome.file,
              variable,
              escaping,
              fallbackKind,
              fallbackDistance,
            });
          } else {
            append({
              code: 'missing-variable',
              namespace,
              path,
              locale: outcome.locale,
              file: outcome.file,
              variable,
              escaping,
            });
          }
        }

        keys.push({
          namespace,
          path,
          status: shadowedAny ? 'shadowed' : 'missing-variable',
          resolvedLocale: outcome.locale,
          ...(shadowedAny && fallbackOutcome?.kind === 'found'
            ? { fallbackLocale: fallbackOutcome.locale }
            : {}),
        });
        break;
      }

      if (!resolved) {
        keys.push({ namespace, path, status: 'missing' });
        append({ code: 'missing-key', namespace, path });
      }
    }
  }

  return {
    validatorVersion: I18NEXT_FALLBACK_SHADOWING_VERSION,
    evidenceLevel: 'static_tool',
    keys,
    diagnostics,
  };
}
