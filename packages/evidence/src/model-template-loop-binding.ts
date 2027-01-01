/** Bounded offline comparison of nested prompt template loop scopes and explicit placeholder bindings. */
export const MODEL_TEMPLATE_LOOP_BINDING_VERSION = '1.0.0';

export interface ModelTemplateLoopBindingSite {
  readonly loopId: string;
  readonly variable: string;
  readonly collectionId: string;
}

export interface ModelTemplateLoopScopeNode {
  readonly kind: 'loop';
  readonly loopId: string;
  readonly variable: string;
  readonly collectionId: string;
  readonly children: readonly ModelTemplateLoopNode[];
}

export interface ModelTemplateLoopPlaceholderNode {
  readonly kind: 'placeholder';
  readonly occurrenceId: string;
  readonly variable: string;
}

export type ModelTemplateLoopNode = ModelTemplateLoopScopeNode | ModelTemplateLoopPlaceholderNode;

export interface ModelTemplateLoopSnapshot {
  readonly templateId: string;
  readonly nodes: readonly ModelTemplateLoopNode[];
}

export type ModelTemplateLoopBindingDiagnostic =
  | { readonly code: 'inconclusive'; readonly evidenceLevel: 'model_inferred' }
  | {
      readonly code: 'loop-variable-shadowed';
      readonly templateId: string;
      readonly occurrenceId: string;
      readonly oldBinding: ModelTemplateLoopBindingSite;
      readonly newBinding: ModelTemplateLoopBindingSite;
      readonly evidenceLevel: 'model_inferred';
    };

export interface ModelTemplateLoopBindingResult {
  readonly validatorVersion: typeof MODEL_TEMPLATE_LOOP_BINDING_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly ModelTemplateLoopBindingDiagnostic[];
}

const MAX_NODES = 20_000;
const MAX_DEPTH = 12;
const MAX_WIDTH = 1_000;
const MAX_OCCURRENCES = 2_000;
const MAX_LOOPS = 2_000;
const MAX_STRING_LENGTH = 512;
const NAME = /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/;

type RecordValue = Record<string, unknown>;
function isRecord(value: unknown): value is RecordValue {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)
  );
}

function bounded(value: unknown): boolean {
  let count = 0;
  const active = new Set<object>();
  function visit(node: unknown, depth: number): boolean {
    if (++count > MAX_NODES || depth > MAX_DEPTH) return false;
    if (typeof node === 'string') return node.length <= MAX_STRING_LENGTH;
    if (node === null || typeof node === 'boolean') return true;
    if (typeof node === 'number') return Number.isFinite(node);
    if ((!isRecord(node) && !Array.isArray(node)) || active.has(node)) return false;
    active.add(node);
    const keys = Reflect.ownKeys(node);
    const array = Array.isArray(node);
    if (
      keys.length > MAX_WIDTH + (array ? 1 : 0) ||
      (array && (node.length > MAX_WIDTH || keys.length !== node.length + 1))
    )
      return false;
    for (const key of keys) {
      if (array && key === 'length') continue;
      if (typeof key !== 'string' || key.length > MAX_STRING_LENGTH) return false;
      const descriptor = Object.getOwnPropertyDescriptor(node, key);
      if (
        !descriptor ||
        !descriptor.enumerable ||
        !('value' in descriptor) ||
        (array && (!/^(0|[1-9]\d*)$/.test(key) || Number(key) >= node.length)) ||
        !visit(descriptor.value, depth + 1)
      )
        return false;
    }
    active.delete(node);
    return true;
  }
  try {
    return visit(value, 0);
  } catch {
    return false;
  }
}

function inconclusive(): ModelTemplateLoopBindingResult {
  return {
    validatorVersion: MODEL_TEMPLATE_LOOP_BINDING_VERSION,
    status: 'inconclusive',
    evidenceLevel: 'model_inferred',
    diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
  };
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

interface ResolvedOccurrence {
  readonly binding: ModelTemplateLoopBindingSite | null;
  readonly shadowedOuterCollections: ReadonlySet<string>;
}

function hasExactKeys(value: RecordValue, allowed: readonly string[]): boolean {
  const keys = Object.keys(value);
  return keys.length === allowed.length && allowed.every((key) => Object.hasOwn(value, key));
}

function resolveSnapshot(snapshot: unknown): {
  readonly templateId: string;
  readonly occurrences: Map<string, ResolvedOccurrence>;
} | null {
  if (!isRecord(snapshot) || !hasExactKeys(snapshot, ['templateId', 'nodes'])) return null;
  if (typeof snapshot.templateId !== 'string' || !NAME.test(snapshot.templateId)) return null;
  if (!Array.isArray(snapshot.nodes)) return null;

  const seenLoops = new Set<string>();
  const occurrences = new Map<string, ResolvedOccurrence>();
  const scopes: ModelTemplateLoopBindingSite[] = [];
  let nodeCount = 0;

  function visitNodes(nodes: readonly unknown[]): boolean {
    if (nodes.length > MAX_WIDTH) return false;
    for (const node of nodes) {
      if (++nodeCount > MAX_NODES || !isRecord(node)) return false;
      if (node.kind === 'loop') {
        if (!hasExactKeys(node, ['kind', 'loopId', 'variable', 'collectionId', 'children']))
          return false;
        if (
          typeof node.loopId !== 'string' ||
          !NAME.test(node.loopId) ||
          typeof node.variable !== 'string' ||
          !NAME.test(node.variable) ||
          typeof node.collectionId !== 'string' ||
          !NAME.test(node.collectionId) ||
          !Array.isArray(node.children)
        )
          return false;
        if (seenLoops.has(node.loopId) || seenLoops.size >= MAX_LOOPS) return false;
        seenLoops.add(node.loopId);
        scopes.push({
          loopId: node.loopId,
          variable: node.variable,
          collectionId: node.collectionId,
        });
        if (!visitNodes(node.children)) return false;
        scopes.pop();
        continue;
      }
      if (node.kind === 'placeholder') {
        if (!hasExactKeys(node, ['kind', 'occurrenceId', 'variable'])) return false;
        if (
          typeof node.occurrenceId !== 'string' ||
          !NAME.test(node.occurrenceId) ||
          typeof node.variable !== 'string' ||
          !NAME.test(node.variable)
        )
          return false;
        if (occurrences.has(node.occurrenceId) || occurrences.size >= MAX_OCCURRENCES) return false;
        let binding: ModelTemplateLoopBindingSite | null = null;
        const shadowedOuterCollections = new Set<string>();
        for (let i = scopes.length - 1; i >= 0; i--) {
          const scope = scopes[i]!;
          if (scope.variable !== node.variable) continue;
          if (binding === null) {
            binding = scope;
          } else if (scope.collectionId !== binding.collectionId) {
            shadowedOuterCollections.add(scope.collectionId);
          }
        }
        occurrences.set(node.occurrenceId, { binding, shadowedOuterCollections });
        continue;
      }
      return false;
    }
    return true;
  }

  if (!visitNodes(snapshot.nodes)) return null;
  return { templateId: snapshot.templateId, occurrences };
}

/**
 * Detects retained explicit placeholder references that now select a different
 * collection's item because an inner loop reuses the outer loop variable name.
 * Templates are never evaluated, prompt values are never inspected, and no
 * models are invoked.
 */
export function compareModelTemplateLoopBindings(
  before: ModelTemplateLoopSnapshot,
  after: ModelTemplateLoopSnapshot,
): ModelTemplateLoopBindingResult {
  if (!bounded(before) || !bounded(after)) return inconclusive();
  const oldResolved = resolveSnapshot(before);
  const newResolved = resolveSnapshot(after);
  if (!oldResolved || !newResolved || oldResolved.templateId !== newResolved.templateId)
    return inconclusive();

  if (oldResolved.occurrences.size !== newResolved.occurrences.size) return inconclusive();

  const diagnostics: ModelTemplateLoopBindingDiagnostic[] = [];
  for (const [occurrenceId, oldEntry] of oldResolved.occurrences) {
    const newEntry = newResolved.occurrences.get(occurrenceId);
    if (!newEntry) return inconclusive();
    if (oldEntry.binding === null && newEntry.binding === null) continue;
    if (oldEntry.binding === null || newEntry.binding === null) return inconclusive();
    if (
      oldEntry.binding.collectionId !== newEntry.binding.collectionId &&
      newEntry.shadowedOuterCollections.has(oldEntry.binding.collectionId)
    ) {
      diagnostics.push({
        code: 'loop-variable-shadowed',
        templateId: oldResolved.templateId,
        occurrenceId,
        oldBinding: oldEntry.binding,
        newBinding: newEntry.binding,
        evidenceLevel: 'model_inferred',
      });
    }
  }

  diagnostics.sort(
    (a, b) =>
      compareText('templateId' in a ? a.templateId : '', 'templateId' in b ? b.templateId : '') ||
      compareText(
        'occurrenceId' in a ? a.occurrenceId : '',
        'occurrenceId' in b ? b.occurrenceId : '',
      ),
  );

  return {
    validatorVersion: MODEL_TEMPLATE_LOOP_BINDING_VERSION,
    status: 'complete',
    evidenceLevel: 'model_inferred',
    diagnostics,
  };
}
