/** Detects retained i18next nested calls masked by an explicit literal default after a resource edit. */
export const I18NEXT_NESTING_DEFAULT_MASK_VERSION = '1.0.0';

export const I18NEXT_NESTING_DEFAULT_MASK_LIMITS = {
  maxNamespaces: 512,
  maxKeys: 50_000,
  maxEdges: 50_000,
  maxCandidates: 64,
  maxLocaleLength: 128,
  maxNamespaceLength: 256,
  maxCallIdLength: 256,
  maxPathSegments: 32,
  maxPathSegmentLength: 1_024,
  maxTotalCharacters: 4_000_000,
} as const;

export type I18nextNestingDefaultKind = 'none' | 'empty' | 'literal';

export interface I18nextNestingDefaultMaskKey {
  readonly locale: string;
  readonly namespace: string;
  readonly keyPath: readonly string[];
}

export interface I18nextNestingDefaultMaskCandidate {
  readonly locale: string;
  readonly namespace: string;
}

export interface I18nextNestingDefaultMaskNamespace {
  readonly locale: string;
  readonly namespace: string;
  readonly keys: readonly (readonly string[])[];
  readonly complete: boolean;
}

export type I18nextNestingDefaultMaskEdge =
  | {
      readonly kind?: 'static';
      readonly callId?: string;
      readonly from: I18nextNestingDefaultMaskKey;
      readonly target: I18nextNestingDefaultMaskKey;
      readonly fallbackCandidates: readonly I18nextNestingDefaultMaskCandidate[];
      readonly defaultValue: I18nextNestingDefaultKind;
    }
  | {
      readonly kind: 'dynamic';
      readonly callId?: string;
      readonly from: I18nextNestingDefaultMaskKey;
      readonly defaultValue: I18nextNestingDefaultKind;
    };

export interface I18nextNestingDefaultMaskSnapshot {
  readonly inventoryComplete: boolean;
  readonly namespaces: readonly I18nextNestingDefaultMaskNamespace[];
  readonly edges: readonly I18nextNestingDefaultMaskEdge[];
}

export interface I18nextNestingDefaultMaskInput {
  readonly before: I18nextNestingDefaultMaskSnapshot;
  readonly after: I18nextNestingDefaultMaskSnapshot;
}

export type I18nextNestingDefaultMaskFinding =
  | {
      readonly callId?: string;
      readonly from: I18nextNestingDefaultMaskKey;
      readonly target: I18nextNestingDefaultMaskKey;
      readonly status: 'masked-by-default';
      readonly defaultValue: 'literal';
      readonly beforeResolvedCandidate: I18nextNestingDefaultMaskCandidate;
    }
  | {
      readonly callId?: string;
      readonly from: I18nextNestingDefaultMaskKey;
      readonly target: I18nextNestingDefaultMaskKey;
      readonly status: 'empty-default-fallback';
      readonly defaultValue: 'empty';
      readonly beforeResolvedCandidate: I18nextNestingDefaultMaskCandidate;
    }
  | {
      readonly callId?: string;
      readonly from: I18nextNestingDefaultMaskKey;
      readonly target: I18nextNestingDefaultMaskKey;
      readonly status: 'missing-no-default';
      readonly defaultValue: 'none';
      readonly beforeResolvedCandidate: I18nextNestingDefaultMaskCandidate;
    }
  | {
      readonly callId?: string;
      readonly from: I18nextNestingDefaultMaskKey;
      readonly target: I18nextNestingDefaultMaskKey;
      readonly status: 'resolved-resource';
      readonly beforeResolvedCandidate?: I18nextNestingDefaultMaskCandidate;
      readonly afterResolvedCandidate: I18nextNestingDefaultMaskCandidate;
      readonly afterCandidateIndex: number;
    }
  | {
      readonly callId?: string;
      readonly from: I18nextNestingDefaultMaskKey;
      readonly target: I18nextNestingDefaultMaskKey;
      readonly status: 'already-default';
      readonly defaultValue: I18nextNestingDefaultKind;
    }
  | {
      readonly callId?: string;
      readonly from: I18nextNestingDefaultMaskKey;
      readonly target: I18nextNestingDefaultMaskKey;
      readonly status: 'unresolved-before';
      readonly defaultValue: I18nextNestingDefaultKind;
    }
  | {
      readonly callId?: string;
      readonly from: I18nextNestingDefaultMaskKey;
      readonly target?: I18nextNestingDefaultMaskKey;
      readonly status: 'inconclusive';
      readonly reason: 'dynamic-key' | 'incomplete-inventory';
    };

export interface I18nextNestingDefaultMaskResult {
  readonly validatorVersion: typeof I18NEXT_NESTING_DEFAULT_MASK_VERSION;
  readonly evidenceLevel: 'static_tool';
  readonly status: 'checked' | 'inconclusive';
  readonly findings: readonly I18nextNestingDefaultMaskFinding[];
}

interface Budget {
  chars: number;
}

type InventoryIndex = Map<string, { complete: boolean; keys: Set<string> }>;

interface ParsedEdge {
  readonly id: string;
  readonly callId?: string;
  readonly from: I18nextNestingDefaultMaskKey;
  readonly target?: I18nextNestingDefaultMaskKey;
  readonly fallbackCandidates?: readonly I18nextNestingDefaultMaskCandidate[];
  readonly defaultValue: I18nextNestingDefaultKind;
  readonly dynamic: boolean;
}

interface ParsedSnapshot {
  readonly inventoryComplete: boolean;
  readonly index: InventoryIndex;
  readonly edges: Map<string, ParsedEdge>;
}

type EdgeResolution =
  | {
      readonly outcome: 'resolved';
      readonly candidate: I18nextNestingDefaultMaskCandidate;
      readonly candidateIndex: number;
    }
  | { readonly outcome: 'default-literal' }
  | { readonly outcome: 'default-empty' }
  | { readonly outcome: 'missing-no-default' }
  | { readonly outcome: 'inconclusive'; readonly reason: 'dynamic-key' | 'incomplete-inventory' };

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
  for (let index = 0; index < value.length; index++) {
    if (!Object.hasOwn(value, index)) throw new Error('invalid input');
  }
}

function data(record: Record<string, unknown>, field: string): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(record, field);
  if (!descriptor || !('value' in descriptor)) throw new Error('invalid input');
  return descriptor.value;
}

function label(value: unknown, max: number, budget: Budget): string {
  if (typeof value !== 'string' || !value.trim() || value.length > max) {
    throw new Error('invalid input');
  }
  budget.chars += value.length;
  if (budget.chars > I18NEXT_NESTING_DEFAULT_MASK_LIMITS.maxTotalCharacters) {
    throw new Error('resource limit');
  }
  return value;
}

function parseDefaultKind(value: unknown): I18nextNestingDefaultKind {
  if (value !== 'none' && value !== 'empty' && value !== 'literal') {
    throw new Error('invalid input');
  }
  return value;
}

function parseKey(raw: unknown, budget: Budget): I18nextNestingDefaultMaskKey {
  if (!plain(raw)) throw new Error('invalid input');
  const locale = label(
    data(raw, 'locale'),
    I18NEXT_NESTING_DEFAULT_MASK_LIMITS.maxLocaleLength,
    budget,
  );
  const namespace = label(
    data(raw, 'namespace'),
    I18NEXT_NESTING_DEFAULT_MASK_LIMITS.maxNamespaceLength,
    budget,
  );
  const rawPath = data(raw, 'keyPath');
  dense(rawPath);
  if (
    rawPath.length === 0 ||
    rawPath.length > I18NEXT_NESTING_DEFAULT_MASK_LIMITS.maxPathSegments
  ) {
    throw new Error('invalid input');
  }
  const keyPath = rawPath.map((segment) =>
    label(segment, I18NEXT_NESTING_DEFAULT_MASK_LIMITS.maxPathSegmentLength, budget),
  );
  return { locale, namespace, keyPath };
}

function parseCandidate(raw: unknown, budget: Budget): I18nextNestingDefaultMaskCandidate {
  if (!plain(raw)) throw new Error('invalid input');
  const locale = label(
    data(raw, 'locale'),
    I18NEXT_NESTING_DEFAULT_MASK_LIMITS.maxLocaleLength,
    budget,
  );
  const namespace = label(
    data(raw, 'namespace'),
    I18NEXT_NESTING_DEFAULT_MASK_LIMITS.maxNamespaceLength,
    budget,
  );
  return { locale, namespace };
}

function namespaceId(locale: string, namespace: string): string {
  return JSON.stringify([locale, namespace]);
}

function keyId(namespace: string, keyPath: readonly string[]): string {
  return JSON.stringify([namespace, keyPath]);
}

function resourceId(key: I18nextNestingDefaultMaskKey): string {
  return JSON.stringify([key.locale, key.namespace, key.keyPath]);
}

function indexNamespaces(raw: unknown, budget: Budget): InventoryIndex {
  dense(raw);
  if (raw.length > I18NEXT_NESTING_DEFAULT_MASK_LIMITS.maxNamespaces) {
    throw new Error('resource limit');
  }
  const index: InventoryIndex = new Map();
  let keyCount = 0;
  for (const rawEntry of raw) {
    if (!plain(rawEntry)) throw new Error('invalid input');
    const locale = label(
      data(rawEntry, 'locale'),
      I18NEXT_NESTING_DEFAULT_MASK_LIMITS.maxLocaleLength,
      budget,
    );
    const namespace = label(
      data(rawEntry, 'namespace'),
      I18NEXT_NESTING_DEFAULT_MASK_LIMITS.maxNamespaceLength,
      budget,
    );
    const complete = data(rawEntry, 'complete');
    if (typeof complete !== 'boolean') throw new Error('invalid input');
    const rawKeys = data(rawEntry, 'keys');
    dense(rawKeys);
    const id = namespaceId(locale, namespace);
    if (index.has(id)) throw new Error('duplicate namespace declaration');
    const paths = new Set<string>();
    for (const rawPath of rawKeys) {
      dense(rawPath);
      if (
        rawPath.length === 0 ||
        rawPath.length > I18NEXT_NESTING_DEFAULT_MASK_LIMITS.maxPathSegments
      ) {
        throw new Error('invalid input');
      }
      const keyPath = rawPath.map((segment) =>
        label(segment, I18NEXT_NESTING_DEFAULT_MASK_LIMITS.maxPathSegmentLength, budget),
      );
      const pathId = keyId(namespace, keyPath);
      if (paths.has(pathId)) throw new Error('duplicate key declaration');
      paths.add(pathId);
      if (++keyCount > I18NEXT_NESTING_DEFAULT_MASK_LIMITS.maxKeys) {
        throw new Error('resource limit');
      }
    }
    index.set(id, { complete, keys: paths });
  }
  return index;
}

function parseSnapshot(raw: unknown, budget: Budget): ParsedSnapshot {
  if (!plain(raw)) throw new Error('invalid input');
  const inventoryComplete = data(raw, 'inventoryComplete');
  if (typeof inventoryComplete !== 'boolean') throw new Error('invalid input');
  const index = indexNamespaces(data(raw, 'namespaces'), budget);
  const rawEdges = data(raw, 'edges');
  dense(rawEdges);
  if (rawEdges.length > I18NEXT_NESTING_DEFAULT_MASK_LIMITS.maxEdges) {
    throw new Error('resource limit');
  }

  const edges = new Map<string, ParsedEdge>();
  for (const rawEdge of rawEdges) {
    if (!plain(rawEdge)) throw new Error('invalid input');
    const kind = Object.hasOwn(rawEdge, 'kind') ? data(rawEdge, 'kind') : undefined;
    if (kind !== undefined && kind !== 'static' && kind !== 'dynamic') {
      throw new Error('invalid input');
    }
    const callId = Object.hasOwn(rawEdge, 'callId')
      ? label(data(rawEdge, 'callId'), I18NEXT_NESTING_DEFAULT_MASK_LIMITS.maxCallIdLength, budget)
      : undefined;
    const from = parseKey(data(rawEdge, 'from'), budget);
    const defaultValue = parseDefaultKind(data(rawEdge, 'defaultValue'));
    const dynamic = kind === 'dynamic';

    let target: I18nextNestingDefaultMaskKey | undefined;
    let fallbackCandidates: I18nextNestingDefaultMaskCandidate[] | undefined;
    if (dynamic) {
      if (Object.hasOwn(rawEdge, 'target') || Object.hasOwn(rawEdge, 'fallbackCandidates')) {
        throw new Error('invalid input');
      }
    } else {
      target = parseKey(data(rawEdge, 'target'), budget);
      const rawCandidates = data(rawEdge, 'fallbackCandidates');
      dense(rawCandidates);
      if (
        rawCandidates.length === 0 ||
        rawCandidates.length > I18NEXT_NESTING_DEFAULT_MASK_LIMITS.maxCandidates
      ) {
        throw new Error('invalid input');
      }
      const seenCandidates = new Set<string>();
      fallbackCandidates = rawCandidates.map((rawCandidate) => {
        const candidate = parseCandidate(rawCandidate, budget);
        const candidateKey = namespaceId(candidate.locale, candidate.namespace);
        if (seenCandidates.has(candidateKey)) {
          throw new Error('duplicate fallback candidate declaration');
        }
        seenCandidates.add(candidateKey);
        return candidate;
      });
    }

    const id = dynamic
      ? JSON.stringify(['dynamic', callId ?? null, resourceId(from)])
      : JSON.stringify(['static', callId ?? null, resourceId(from), resourceId(target!)]);
    if (edges.has(id)) throw new Error('duplicate edge declaration');
    edges.set(id, {
      id,
      ...(callId !== undefined ? { callId } : {}),
      from,
      ...(target !== undefined ? { target } : {}),
      ...(fallbackCandidates !== undefined ? { fallbackCandidates } : {}),
      defaultValue,
      dynamic,
    });
  }

  return { inventoryComplete, index, edges };
}

function resolveEdge(edge: ParsedEdge, snapshot: ParsedSnapshot): EdgeResolution {
  if (edge.dynamic) return { outcome: 'inconclusive', reason: 'dynamic-key' };
  const target = edge.target!;
  const candidates = edge.fallbackCandidates!;

  for (let candidateIndex = 0; candidateIndex < candidates.length; candidateIndex++) {
    const candidate = candidates[candidateIndex]!;
    const inventory = snapshot.index.get(namespaceId(candidate.locale, candidate.namespace));
    if (!inventory) {
      if (!snapshot.inventoryComplete) {
        return { outcome: 'inconclusive', reason: 'incomplete-inventory' };
      }
      continue;
    }
    if (inventory.keys.has(keyId(candidate.namespace, target.keyPath))) {
      return { outcome: 'resolved', candidate, candidateIndex };
    }
    if (!inventory.complete) {
      return { outcome: 'inconclusive', reason: 'incomplete-inventory' };
    }
  }

  if (edge.defaultValue === 'literal') return { outcome: 'default-literal' };
  if (edge.defaultValue === 'empty') return { outcome: 'default-empty' };
  return { outcome: 'missing-no-default' };
}

/**
 * Compares retained normalized i18next nesting edges across before/after snapshots
 * to detect calls that previously resolved to a resource and now exhaust a complete
 * candidate list before falling back to an explicit non-empty literal default.
 *
 * Output is deterministic, marked as `static_tool`, and never contains translation
 * or default text values.
 */
export function detectI18nextNestingDefaultMask(
  input: I18nextNestingDefaultMaskInput,
): I18nextNestingDefaultMaskResult {
  if (!plain(input)) throw new Error('invalid input');
  const budget: Budget = { chars: 0 };
  const before = parseSnapshot(data(input, 'before'), budget);
  const after = parseSnapshot(data(input, 'after'), budget);

  const retainedIds = [...before.edges.keys()].filter((id) => after.edges.has(id)).sort(cmp);
  const findings: I18nextNestingDefaultMaskFinding[] = retainedIds.map((id) => {
    const beforeEdge = before.edges.get(id)!;
    const afterEdge = after.edges.get(id)!;
    const base = {
      ...(afterEdge.callId !== undefined ? { callId: afterEdge.callId } : {}),
      from: afterEdge.from,
      ...(afterEdge.target !== undefined ? { target: afterEdge.target } : {}),
    };

    if (beforeEdge.dynamic || afterEdge.dynamic) {
      return { ...base, status: 'inconclusive', reason: 'dynamic-key' };
    }

    const target = afterEdge.target!;
    const beforeRes = resolveEdge(beforeEdge, before);
    const afterRes = resolveEdge(afterEdge, after);

    if (beforeRes.outcome === 'inconclusive' || afterRes.outcome === 'inconclusive') {
      return { ...base, target, status: 'inconclusive', reason: 'incomplete-inventory' };
    }

    if (afterRes.outcome === 'resolved') {
      return {
        ...base,
        target,
        status: 'resolved-resource',
        ...(beforeRes.outcome === 'resolved'
          ? { beforeResolvedCandidate: beforeRes.candidate }
          : {}),
        afterResolvedCandidate: afterRes.candidate,
        afterCandidateIndex: afterRes.candidateIndex,
      };
    }

    if (beforeRes.outcome === 'resolved') {
      if (afterRes.outcome === 'default-literal') {
        return {
          ...base,
          target,
          status: 'masked-by-default',
          defaultValue: 'literal',
          beforeResolvedCandidate: beforeRes.candidate,
        };
      }
      if (afterRes.outcome === 'default-empty') {
        return {
          ...base,
          target,
          status: 'empty-default-fallback',
          defaultValue: 'empty',
          beforeResolvedCandidate: beforeRes.candidate,
        };
      }
      return {
        ...base,
        target,
        status: 'missing-no-default',
        defaultValue: 'none',
        beforeResolvedCandidate: beforeRes.candidate,
      };
    }

    if (beforeRes.outcome === 'default-literal' || beforeRes.outcome === 'default-empty') {
      return {
        ...base,
        target,
        status: 'already-default',
        defaultValue: afterEdge.defaultValue,
      };
    }

    return {
      ...base,
      target,
      status: 'unresolved-before',
      defaultValue: afterEdge.defaultValue,
    };
  });

  return {
    validatorVersion: I18NEXT_NESTING_DEFAULT_MASK_VERSION,
    evidenceLevel: 'static_tool',
    status: findings.some((finding) => finding.status === 'inconclusive')
      ? 'inconclusive'
      : 'checked',
    findings,
  };
}
