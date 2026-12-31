/** Finds key path collisions in normalized locale trees without loading i18next. */
export const TRANSLATION_NAMESPACE_KEY_SHAPE_VERSION = '1.0.0';

export const TRANSLATION_NAMESPACE_KEY_SHAPE_LIMITS = {
  maxResources: 512,
  maxNamespaces: 256,
  maxLocaleLength: 128,
  maxNamespaceLength: 256,
  maxTreeNodes: 20_000,
  maxTreeDepth: 32,
  maxTreeCharacters: 1_000_000,
  maxSegmentLength: 1_024,
  maxDiagnostics: 20_000,
} as const;

export interface TranslationNamespaceResource {
  readonly locale: string;
  readonly namespace: string;
  readonly tree: unknown;
}

export interface TranslationNamespaceKeyShapeInput {
  readonly resources: readonly TranslationNamespaceResource[];
  /** Effective i18next settings supplied by the caller; undefined means unknown. */
  readonly settings?: {
    readonly keySeparator?: string | false;
    readonly namespaces?: readonly string[];
  };
}

export interface TranslationNamespaceKeyShapeConflict {
  readonly locale: string;
  readonly namespace: string;
  readonly kind: 'duplicate-path' | 'leaf-object-prefix';
  readonly lookupPath: readonly string[];
  /** Raw property paths in the normalized tree, in deterministic order. */
  readonly locations: readonly (readonly string[])[];
}

export interface TranslationNamespaceKeyShapeUncertainty {
  readonly locale: string;
  readonly namespace: string;
  readonly reason:
    'missing-key-separator' | 'missing-namespace-settings' | 'namespace-not-configured';
}

export interface TranslationNamespaceKeyShapeResult {
  readonly validatorVersion: typeof TRANSLATION_NAMESPACE_KEY_SHAPE_VERSION;
  readonly conflicts: readonly TranslationNamespaceKeyShapeConflict[];
  readonly uncertain: readonly TranslationNamespaceKeyShapeUncertainty[];
}

type Declaration = { path: string[]; location: string[] };
const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const pathId = (path: readonly string[]): string => JSON.stringify(path);

function plain(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return (
    (prototype === Object.prototype || prototype === null) &&
    Object.getOwnPropertySymbols(value).length === 0
  );
}

function treeDeclarations(root: unknown, separator: string | false): Declaration[] {
  if (!plain(root)) throw new Error('invalid resource tree');
  const declarations: Declaration[] = [];
  const seen = new Set<object>();
  let nodes = 0;
  let characters = 0;
  function visit(value: unknown, location: string[], path: string[], depth: number): void {
    if (
      ++nodes > TRANSLATION_NAMESPACE_KEY_SHAPE_LIMITS.maxTreeNodes ||
      depth > TRANSLATION_NAMESPACE_KEY_SHAPE_LIMITS.maxTreeDepth
    )
      throw new Error('resource limit');
    if (typeof value === 'string') {
      characters += value.length;
      if (characters > TRANSLATION_NAMESPACE_KEY_SHAPE_LIMITS.maxTreeCharacters)
        throw new Error('resource limit');
      declarations.push({ path, location });
      return;
    }
    if (!plain(value) || seen.has(value)) throw new Error('invalid resource tree');
    seen.add(value);
    for (const [key, descriptor] of Object.entries(Object.getOwnPropertyDescriptors(value))) {
      if (
        !key ||
        key.length > TRANSLATION_NAMESPACE_KEY_SHAPE_LIMITS.maxSegmentLength ||
        !descriptor.enumerable ||
        !('value' in descriptor)
      )
        throw new Error('invalid resource tree');
      characters += key.length;
      if (characters > TRANSLATION_NAMESPACE_KEY_SHAPE_LIMITS.maxTreeCharacters)
        throw new Error('resource limit');
      const expanded = separator === false ? [key] : key.split(separator);
      if (expanded.some((part) => !part)) throw new Error('invalid resource tree');
      visit(descriptor.value, [...location, key], [...path, ...expanded], depth + 1);
    }
  }
  visit(root, [], [], 0);
  return declarations;
}

export function inspectTranslationNamespaceKeyShape(
  input: TranslationNamespaceKeyShapeInput,
): TranslationNamespaceKeyShapeResult {
  if (
    !plain(input) ||
    !Array.isArray(input.resources) ||
    input.resources.length > TRANSLATION_NAMESPACE_KEY_SHAPE_LIMITS.maxResources
  )
    throw new Error('invalid input');
  const settings = input.settings;
  if (settings !== undefined && !plain(settings)) throw new Error('invalid input');
  const separator = settings?.keySeparator;
  if (
    separator !== undefined &&
    separator !== false &&
    (typeof separator !== 'string' || !separator || separator.length > 32)
  )
    throw new Error('invalid input');
  const configuredNamespaces = settings?.namespaces;
  if (
    configuredNamespaces !== undefined &&
    (!Array.isArray(configuredNamespaces) ||
      configuredNamespaces.length > TRANSLATION_NAMESPACE_KEY_SHAPE_LIMITS.maxNamespaces)
  )
    throw new Error('invalid input');
  const namespaceSet = new Set<string>();
  for (const namespace of configuredNamespaces ?? []) {
    if (
      typeof namespace !== 'string' ||
      !namespace.trim() ||
      namespace.length > TRANSLATION_NAMESPACE_KEY_SHAPE_LIMITS.maxNamespaceLength ||
      namespaceSet.has(namespace)
    )
      throw new Error('invalid input');
    namespaceSet.add(namespace);
  }

  const conflicts: TranslationNamespaceKeyShapeConflict[] = [];
  const uncertain: TranslationNamespaceKeyShapeUncertainty[] = [];
  const resourceIds = new Set<string>();
  for (const resource of input.resources) {
    if (
      !plain(resource) ||
      typeof resource.locale !== 'string' ||
      !resource.locale.trim() ||
      resource.locale.length > TRANSLATION_NAMESPACE_KEY_SHAPE_LIMITS.maxLocaleLength ||
      typeof resource.namespace !== 'string' ||
      !resource.namespace.trim() ||
      resource.namespace.length > TRANSLATION_NAMESPACE_KEY_SHAPE_LIMITS.maxNamespaceLength
    )
      throw new Error('invalid input');
    const { locale, namespace, tree } = resource;
    const resourceId = JSON.stringify([locale, namespace]);
    if (resourceIds.has(resourceId)) throw new Error('duplicate resource');
    resourceIds.add(resourceId);
    const reasons: TranslationNamespaceKeyShapeUncertainty['reason'][] = [];
    if (separator === undefined) reasons.push('missing-key-separator');
    if (configuredNamespaces === undefined) reasons.push('missing-namespace-settings');
    else if (!namespaceSet.has(namespace)) reasons.push('namespace-not-configured');
    if (reasons.length) {
      for (const reason of reasons) uncertain.push({ locale, namespace, reason });
      continue;
    }
    const declarations = treeDeclarations(tree, separator!);
    const byPath = new Map<string, Declaration[]>();
    for (const declaration of declarations) {
      const id = pathId(declaration.path);
      const group = byPath.get(id) ?? [];
      group.push(declaration);
      byPath.set(id, group);
    }
    const emitted = new Set<string>();
    for (const [id, group] of byPath) {
      if (group.length > 1) {
        conflicts.push({
          locale,
          namespace,
          kind: 'duplicate-path',
          lookupPath: group[0]!.path,
          locations: group.map((item) => item.location).sort((a, b) => cmp(pathId(a), pathId(b))),
        });
        emitted.add(id);
      }
    }
    for (const leaf of declarations) {
      for (const descendant of declarations) {
        if (leaf.path.length >= descendant.path.length) continue;
        if (leaf.path.every((part, index) => part === descendant.path[index])) {
          const id = `${pathId(leaf.path)}|${pathId(descendant.path)}`;
          if (!emitted.has(id)) {
            conflicts.push({
              locale,
              namespace,
              kind: 'leaf-object-prefix',
              lookupPath: leaf.path,
              locations: [leaf.location, descendant.location].sort((a, b) =>
                cmp(pathId(a), pathId(b)),
              ),
            });
            emitted.add(id);
          }
        }
      }
    }
    if (conflicts.length > TRANSLATION_NAMESPACE_KEY_SHAPE_LIMITS.maxDiagnostics)
      throw new Error('resource limit');
  }
  conflicts.sort((a, b) =>
    cmp(
      JSON.stringify([a.locale, a.namespace, a.lookupPath, a.kind, a.locations]),
      JSON.stringify([b.locale, b.namespace, b.lookupPath, b.kind, b.locations]),
    ),
  );
  uncertain.sort((a, b) => cmp(JSON.stringify(a), JSON.stringify(b)));
  return { validatorVersion: TRANSLATION_NAMESPACE_KEY_SHAPE_VERSION, conflicts, uncertain };
}
