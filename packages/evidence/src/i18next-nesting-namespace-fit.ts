/** Compares caller-resolved i18next nested targets with explicit translated namespace lookup. */
export const I18NEXT_NESTING_NAMESPACE_FIT_VERSION = '1.0.0';

export const I18NEXT_NESTING_NAMESPACE_FIT_LIMITS = {
  maxNamespaces: 512,
  maxKeys: 50_000,
  maxEdges: 50_000,
  maxLookupNamespaces: 64,
  maxLocaleLength: 128,
  maxNamespaceLength: 256,
  maxPathSegments: 32,
  maxPathSegmentLength: 1_024,
  maxTotalCharacters: 4_000_000,
} as const;

export interface I18nextNestingFitKey {
  readonly locale: string;
  readonly namespace: string;
  readonly keyPath: readonly string[];
}

export interface I18nextNamespaceInventory {
  readonly locale: string;
  readonly namespace: string;
  readonly keys: readonly (readonly string[])[];
  readonly complete: boolean;
}

export type I18nextNestingFitEdge =
  | {
      readonly from: I18nextNestingFitKey;
      readonly target: I18nextNestingFitKey;
      readonly namespaceLookupOrder: readonly string[];
      readonly kind?: 'static';
    }
  | { readonly from: I18nextNestingFitKey; readonly kind: 'dynamic' };

export interface I18nextNestingNamespaceFitInput {
  readonly sourceLocale: string;
  readonly translatedLocale: string;
  readonly sourceNamespaces: readonly I18nextNamespaceInventory[];
  readonly translatedNamespaces: readonly I18nextNamespaceInventory[];
  readonly sourceInventoryComplete: boolean;
  readonly translatedInventoryComplete: boolean;
  readonly edges: readonly I18nextNestingFitEdge[];
}

export type I18nextNestingNamespaceFitCheck =
  | {
      readonly from: I18nextNestingFitKey;
      readonly target: I18nextNestingFitKey;
      readonly status: 'unchanged' | 'missing-target';
    }
  | {
      readonly from: I18nextNestingFitKey;
      readonly target: I18nextNestingFitKey;
      readonly status: 'shadowed-target';
      readonly resolvedNamespace: string;
    }
  | {
      readonly from: I18nextNestingFitKey;
      readonly status: 'inconclusive';
      readonly reason:
        | 'dynamic-key'
        | 'incomplete-source-inventory'
        | 'incomplete-translated-inventory'
        | 'unresolved-source-target';
      readonly target?: I18nextNestingFitKey;
    };

export interface I18nextNestingNamespaceFitResult {
  readonly validatorVersion: typeof I18NEXT_NESTING_NAMESPACE_FIT_VERSION;
  readonly evidenceLevel: 'static_tool';
  readonly status: 'checked' | 'inconclusive';
  readonly checks: readonly I18nextNestingNamespaceFitCheck[];
}

type InventoryIndex = Map<string, { complete: boolean; keys: Set<string> }>;
const cmp = (left: string, right: string): number => (left < right ? -1 : left > right ? 1 : 0);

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
  for (let index = 0; index < value.length; index++)
    if (!Object.hasOwn(value, index)) throw new Error('invalid input');
}

function data(record: Record<string, unknown>, field: string): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(record, field);
  if (!descriptor || !('value' in descriptor)) throw new Error('invalid input');
  return descriptor.value;
}

function label(value: unknown, max: number): string {
  if (typeof value !== 'string' || !value.trim() || value.length > max)
    throw new Error('invalid input');
  return value;
}

function parseKey(
  raw: unknown,
  sourceLocale: string,
  budget: { chars: number },
): I18nextNestingFitKey {
  if (!plain(raw)) throw new Error('invalid input');
  const locale = label(data(raw, 'locale'), I18NEXT_NESTING_NAMESPACE_FIT_LIMITS.maxLocaleLength);
  const namespace = label(
    data(raw, 'namespace'),
    I18NEXT_NESTING_NAMESPACE_FIT_LIMITS.maxNamespaceLength,
  );
  const keyPath = data(raw, 'keyPath');
  dense(keyPath);
  if (
    locale !== sourceLocale ||
    keyPath.length === 0 ||
    keyPath.length > I18NEXT_NESTING_NAMESPACE_FIT_LIMITS.maxPathSegments
  )
    throw new Error('invalid input');
  const path: string[] = [];
  budget.chars += locale.length + namespace.length;
  for (const rawSegment of keyPath) {
    const segment = label(rawSegment, I18NEXT_NESTING_NAMESPACE_FIT_LIMITS.maxPathSegmentLength);
    budget.chars += segment.length;
    path.push(segment);
  }
  if (budget.chars > I18NEXT_NESTING_NAMESPACE_FIT_LIMITS.maxTotalCharacters)
    throw new Error('resource limit');
  return { locale, namespace, keyPath: path };
}

function keyId(namespace: string, path: readonly string[]): string {
  return JSON.stringify([namespace, path]);
}
function resourceId(key: I18nextNestingFitKey): string {
  return JSON.stringify([key.locale, key.namespace, key.keyPath]);
}

function indexNamespaces(raw: unknown, budget: { chars: number }): InventoryIndex {
  dense(raw);
  if (raw.length > I18NEXT_NESTING_NAMESPACE_FIT_LIMITS.maxNamespaces)
    throw new Error('resource limit');
  const index: InventoryIndex = new Map();
  let keyCount = 0;
  for (const rawEntry of raw) {
    if (!plain(rawEntry)) throw new Error('invalid input');
    const locale = label(
      data(rawEntry, 'locale'),
      I18NEXT_NESTING_NAMESPACE_FIT_LIMITS.maxLocaleLength,
    );
    const namespace = label(
      data(rawEntry, 'namespace'),
      I18NEXT_NESTING_NAMESPACE_FIT_LIMITS.maxNamespaceLength,
    );
    const complete = data(rawEntry, 'complete');
    const keys = data(rawEntry, 'keys');
    if (typeof complete !== 'boolean') throw new Error('invalid input');
    dense(keys);
    const id = JSON.stringify([locale, namespace]);
    if (index.has(id)) throw new Error('duplicate namespace declaration');
    const paths = new Set<string>();
    for (const rawPath of keys) {
      dense(rawPath);
      if (!rawPath.length || rawPath.length > I18NEXT_NESTING_NAMESPACE_FIT_LIMITS.maxPathSegments)
        throw new Error('invalid input');
      const path = rawPath.map((part) => {
        const segment = label(part, I18NEXT_NESTING_NAMESPACE_FIT_LIMITS.maxPathSegmentLength);
        budget.chars += segment.length + locale.length + namespace.length;
        if (budget.chars > I18NEXT_NESTING_NAMESPACE_FIT_LIMITS.maxTotalCharacters)
          throw new Error('resource limit');
        return segment;
      });
      const pathId = keyId(namespace, path);
      if (paths.has(pathId)) throw new Error('duplicate key declaration');
      paths.add(pathId);
      if (++keyCount > I18NEXT_NESTING_NAMESPACE_FIT_LIMITS.maxKeys)
        throw new Error('resource limit');
    }
    index.set(id, { complete, keys: paths });
  }
  return index;
}

export function compareI18nextNestingNamespaceFit(
  input: I18nextNestingNamespaceFitInput,
): I18nextNestingNamespaceFitResult {
  if (!plain(input)) throw new Error('invalid input');
  const sourceLocale = label(
    data(input, 'sourceLocale'),
    I18NEXT_NESTING_NAMESPACE_FIT_LIMITS.maxLocaleLength,
  );
  const translatedLocale = label(
    data(input, 'translatedLocale'),
    I18NEXT_NESTING_NAMESPACE_FIT_LIMITS.maxLocaleLength,
  );
  const sourceInventoryComplete = data(input, 'sourceInventoryComplete');
  const translatedInventoryComplete = data(input, 'translatedInventoryComplete');
  if (
    typeof sourceInventoryComplete !== 'boolean' ||
    typeof translatedInventoryComplete !== 'boolean'
  )
    throw new Error('invalid input');
  const budget = { chars: sourceLocale.length + translatedLocale.length };
  const source = indexNamespaces(data(input, 'sourceNamespaces'), budget);
  const translated = indexNamespaces(data(input, 'translatedNamespaces'), budget);
  const rawEdges = data(input, 'edges');
  dense(rawEdges);
  if (rawEdges.length > I18NEXT_NESTING_NAMESPACE_FIT_LIMITS.maxEdges)
    throw new Error('resource limit');

  const parsed: Array<{
    from: I18nextNestingFitKey;
    target?: I18nextNestingFitKey;
    order?: string[];
    dynamic: boolean;
    id: string;
  }> = [];
  const seenEdges = new Set<string>();
  for (const rawEdge of rawEdges) {
    if (!plain(rawEdge)) throw new Error('invalid input');
    const from = parseKey(data(rawEdge, 'from'), sourceLocale, budget);
    const kind = Object.hasOwn(rawEdge, 'kind') ? data(rawEdge, 'kind') : undefined;
    if (kind !== undefined && kind !== 'dynamic' && kind !== 'static')
      throw new Error('invalid input');
    const dynamic = kind === 'dynamic';
    let target: I18nextNestingFitKey | undefined;
    let order: string[] | undefined;
    if (dynamic) {
      if (Object.hasOwn(rawEdge, 'target') || Object.hasOwn(rawEdge, 'namespaceLookupOrder'))
        throw new Error('invalid input');
    } else {
      target = parseKey(data(rawEdge, 'target'), sourceLocale, budget);
      const rawOrder = data(rawEdge, 'namespaceLookupOrder');
      dense(rawOrder);
      if (
        !rawOrder.length ||
        rawOrder.length > I18NEXT_NESTING_NAMESPACE_FIT_LIMITS.maxLookupNamespaces
      )
        throw new Error('invalid input');
      order = rawOrder.map((item) =>
        label(item, I18NEXT_NESTING_NAMESPACE_FIT_LIMITS.maxNamespaceLength),
      );
      if (new Set(order).size !== order.length || order.at(-1) !== target.namespace)
        throw new Error('invalid input');
    }
    const id = dynamic
      ? JSON.stringify(['dynamic', resourceId(from)])
      : JSON.stringify(['static', resourceId(from), resourceId(target!)]);
    if (seenEdges.has(id)) throw new Error('duplicate edge declaration');
    seenEdges.add(id);
    parsed.push({ from, ...(target ? { target } : {}), ...(order ? { order } : {}), dynamic, id });
  }
  parsed.sort((a, b) => cmp(a.id, b.id));

  const checks: I18nextNestingNamespaceFitCheck[] = parsed.map((edge) => {
    if (edge.dynamic) return { from: edge.from, status: 'inconclusive', reason: 'dynamic-key' };
    const target = edge.target!;
    const fromNamespace = source.get(JSON.stringify([sourceLocale, edge.from.namespace]));
    const targetNamespace = source.get(JSON.stringify([sourceLocale, target.namespace]));
    if (!fromNamespace || !targetNamespace) {
      return sourceInventoryComplete
        ? { from: edge.from, target, status: 'inconclusive', reason: 'unresolved-source-target' }
        : {
            from: edge.from,
            target,
            status: 'inconclusive',
            reason: 'incomplete-source-inventory',
          };
    }
    const fromKnown = fromNamespace.keys.has(keyId(edge.from.namespace, edge.from.keyPath));
    const targetKnown = targetNamespace.keys.has(keyId(target.namespace, target.keyPath));
    if (!fromKnown || !targetKnown) {
      if (!fromNamespace.complete || !targetNamespace.complete || !sourceInventoryComplete)
        return {
          from: edge.from,
          target,
          status: 'inconclusive',
          reason: 'incomplete-source-inventory',
        };
      return {
        from: edge.from,
        target,
        status: 'inconclusive',
        reason: 'unresolved-source-target',
      };
    }

    const intendedIndex = edge.order!.length - 1;
    for (let index = 0; index < edge.order!.length; index++) {
      const namespace = edge.order![index]!;
      const inventory = translated.get(JSON.stringify([translatedLocale, namespace]));
      if (!inventory) {
        if (!translatedInventoryComplete)
          return {
            from: edge.from,
            target,
            status: 'inconclusive',
            reason: 'incomplete-translated-inventory',
          };
        continue;
      }
      if (inventory.keys.has(keyId(namespace, target.keyPath))) {
        if (index < intendedIndex)
          return {
            from: edge.from,
            target,
            status: 'shadowed-target',
            resolvedNamespace: namespace,
          };
        return { from: edge.from, target, status: 'unchanged' };
      }
      if (!inventory.complete)
        return {
          from: edge.from,
          target,
          status: 'inconclusive',
          reason: 'incomplete-translated-inventory',
        };
    }
    return { from: edge.from, target, status: 'missing-target' };
  });
  return {
    validatorVersion: I18NEXT_NESTING_NAMESPACE_FIT_VERSION,
    evidenceLevel: 'static_tool',
    status: checks.some((check) => check.status === 'inconclusive') ? 'inconclusive' : 'checked',
    checks,
  };
}
