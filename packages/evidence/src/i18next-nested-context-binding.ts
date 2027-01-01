/** Offline comparison of explicit context bindings on normalized i18next nesting calls. */
import type {
  I18nextContextNamespaceInventory,
  I18nextContextRequirement,
} from './i18next-context-coverage.js';

export type { I18nextContextNamespaceInventory, I18nextContextRequirement };

export const I18NEXT_NESTED_CONTEXT_BINDING_VERSION = '1.0.0';

export const I18NEXT_NESTED_CONTEXT_BINDING_LIMITS = {
  maxOccurrences: 20_000,
  maxContexts: 256,
  maxRequirements: 5_000,
  maxNamespaces: 500,
  maxKeysPerNamespace: 20_000,
  maxStringLength: 1_024,
  maxTotalCharacters: 2_000_000,
  maxDiagnostics: 20_000,
} as const;

export type I18nextContextBinding =
  | { readonly kind: 'forwarded'; readonly variable: string }
  | { readonly kind: 'literal'; readonly value: string }
  | { readonly kind: 'none' }
  | { readonly kind: 'dynamic' };

export interface I18nextNestedContextOccurrence {
  readonly callId: string;
  readonly namespace: string;
  readonly key: string;
  readonly targetNamespace: string;
  readonly targetKey: string;
  readonly binding: I18nextContextBinding;
}

export interface I18nextNestedContextBindingInput {
  readonly file: string;
  /** Finite caller-supplied context inputs used to compare resolved targets. */
  readonly contexts: readonly string[];
  readonly sourceOccurrences: readonly I18nextNestedContextOccurrence[];
  readonly targetOccurrences: readonly I18nextNestedContextOccurrence[];
  readonly requirements: readonly I18nextContextRequirement[];
  readonly sourceInventory: readonly I18nextContextNamespaceInventory[];
  readonly targetInventory: readonly I18nextContextNamespaceInventory[];
}

export type I18nextNestedContextDiagnosticCode =
  | 'ambiguous-context-resolution'
  | 'changed-nesting-target'
  | 'collapsed-context-variants'
  | 'context-binding-changed'
  | 'dynamic-context-binding'
  | 'missing-context-variant'
  | 'missing-target-occurrence'
  | 'unexpected-target-occurrence'
  | 'unknown-context-variant';

export type I18nextNestedContextReason =
  | 'absent-namespace'
  | 'duplicate-requirement-mapping'
  | 'incomplete-inventory'
  | 'missing-requirement'
  | 'shared-resource-key'
  | 'source-inventory-incomplete';

export interface I18nextNestedContextDiagnostic {
  readonly code: I18nextNestedContextDiagnosticCode;
  readonly namespace: string;
  readonly key: string;
  readonly callId: string;
  readonly targetNamespace: string;
  readonly targetKey: string;
  readonly sourceBinding?: I18nextContextBinding;
  readonly targetBinding?: I18nextContextBinding;
  readonly context?: string;
  readonly contexts?: readonly string[];
  readonly sourceResourceKey?: string;
  readonly targetResourceKey?: string;
  readonly resourceKey?: string;
  readonly reason?: I18nextNestedContextReason;
}

export interface I18nextNestedContextBindingResult {
  readonly file: string;
  readonly validatorVersion: typeof I18NEXT_NESTED_CONTEXT_BINDING_VERSION;
  readonly evidenceLevel: 'static_tool';
  readonly status: 'checked' | 'inconclusive';
  readonly diagnostics: readonly I18nextNestedContextDiagnostic[];
}

interface Budget {
  chars: number;
}

interface RequirementIndex {
  readonly byTuple: Map<string, Set<string>>;
  readonly ambiguousResourceKeys: Set<string>;
}

type InventoryIndex = Map<string, { complete: boolean; keys: Set<string> }>;

type ResolutionOutcome =
  | { readonly kind: 'resolved'; readonly resourceKey: string }
  | {
      readonly kind: 'ambiguous';
      readonly reason: 'duplicate-requirement-mapping' | 'shared-resource-key';
      readonly resourceKey?: string;
    }
  | { readonly kind: 'missing-requirement' };

const compare = (left: string, right: string): number => (left < right ? -1 : left > right ? 1 : 0);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return (
    (proto === Object.prototype || proto === null) &&
    Object.getOwnPropertySymbols(value).length === 0
  );
}

function denseArray(value: unknown): asserts value is readonly unknown[] {
  if (!Array.isArray(value)) throw new Error('invalid input');
  for (let i = 0; i < value.length; i++)
    if (!Object.hasOwn(value, i)) throw new Error('invalid input');
}

function ownValue(record: Record<string, unknown>, field: string): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(record, field);
  if (!descriptor || !('value' in descriptor)) throw new Error('invalid input');
  return descriptor.value;
}

function boundedString(value: unknown, budget: Budget, allowEmpty = false): string {
  if (typeof value !== 'string') throw new Error('invalid input');
  if (value.length > I18NEXT_NESTED_CONTEXT_BINDING_LIMITS.maxStringLength)
    throw new Error('resource limit');
  if (!allowEmpty && !value.trim()) throw new Error('invalid input');
  budget.chars += value.length;
  if (budget.chars > I18NEXT_NESTED_CONTEXT_BINDING_LIMITS.maxTotalCharacters)
    throw new Error('resource limit');
  return value;
}

function tupleId(namespace: string, baseKey: string, context: string | undefined): string {
  return JSON.stringify([namespace, baseKey, context ?? null]);
}

function callIdentity(namespace: string, key: string, callId: string): string {
  return JSON.stringify([namespace, key, callId]);
}

function normalizeContexts(raw: unknown, budget: Budget): string[] {
  denseArray(raw);
  if (raw.length > I18NEXT_NESTED_CONTEXT_BINDING_LIMITS.maxContexts)
    throw new Error('resource limit');
  const unique = new Set<string>();
  for (const item of raw) unique.add(boundedString(item, budget, true));
  return [...unique].sort(compare);
}

function normalizeBinding(raw: unknown, budget: Budget): I18nextContextBinding {
  if (!isPlainObject(raw)) throw new Error('invalid input');
  const kind = ownValue(raw, 'kind');
  if (kind === 'forwarded') {
    const variable = boundedString(ownValue(raw, 'variable'), budget);
    return { kind: 'forwarded', variable };
  }
  if (kind === 'literal') {
    const value = boundedString(ownValue(raw, 'value'), budget, true);
    return { kind: 'literal', value };
  }
  if (kind === 'none') return { kind: 'none' };
  if (kind === 'dynamic') return { kind: 'dynamic' };
  throw new Error('invalid input');
}

function normalizeOccurrences(
  raw: unknown,
  budget: Budget,
): Map<string, I18nextNestedContextOccurrence> {
  denseArray(raw);
  if (raw.length > I18NEXT_NESTED_CONTEXT_BINDING_LIMITS.maxOccurrences)
    throw new Error('resource limit');
  const map = new Map<string, I18nextNestedContextOccurrence>();
  for (const item of raw) {
    if (!isPlainObject(item)) throw new Error('invalid input');
    const callId = boundedString(ownValue(item, 'callId'), budget);
    const namespace = boundedString(ownValue(item, 'namespace'), budget);
    const key = boundedString(ownValue(item, 'key'), budget, true);
    const targetNamespace = boundedString(ownValue(item, 'targetNamespace'), budget);
    const targetKey = boundedString(ownValue(item, 'targetKey'), budget, true);
    const binding = normalizeBinding(ownValue(item, 'binding'), budget);
    const id = callIdentity(namespace, key, callId);
    if (map.has(id)) throw new Error('duplicate call occurrence');
    map.set(id, { callId, namespace, key, targetNamespace, targetKey, binding });
  }
  return map;
}

function normalizeRequirements(raw: unknown, budget: Budget): RequirementIndex {
  denseArray(raw);
  if (raw.length > I18NEXT_NESTED_CONTEXT_BINDING_LIMITS.maxRequirements)
    throw new Error('resource limit');
  const byTuple = new Map<string, Set<string>>();
  const identitiesByResourceKey = new Map<string, Set<string>>();
  const seen = new Set<string>();
  for (const item of raw) {
    if (!isPlainObject(item)) throw new Error('invalid input');
    const namespace = boundedString(ownValue(item, 'namespace'), budget);
    const baseKey = boundedString(ownValue(item, 'baseKey'), budget, true);
    const resourceKey = boundedString(ownValue(item, 'resourceKey'), budget, true);
    const rawContext = Object.hasOwn(item, 'context') ? ownValue(item, 'context') : undefined;
    const context = rawContext === undefined ? undefined : boundedString(rawContext, budget, true);
    const exactId = JSON.stringify([namespace, baseKey, context ?? null, resourceKey]);
    if (seen.has(exactId)) continue;
    seen.add(exactId);

    const tId = tupleId(namespace, baseKey, context);
    const targets = byTuple.get(tId) ?? new Set<string>();
    targets.add(resourceKey);
    byTuple.set(tId, targets);

    const rkId = JSON.stringify([namespace, resourceKey]);
    const identities = identitiesByResourceKey.get(rkId) ?? new Set<string>();
    identities.add(JSON.stringify([baseKey, context ?? null]));
    identitiesByResourceKey.set(rkId, identities);
  }

  const ambiguousResourceKeys = new Set(
    [...identitiesByResourceKey]
      .filter(([, identities]) => identities.size > 1)
      .map(([rkId]) => rkId),
  );

  return { byTuple, ambiguousResourceKeys };
}

function normalizeInventory(raw: unknown, budget: Budget): InventoryIndex {
  denseArray(raw);
  if (raw.length > I18NEXT_NESTED_CONTEXT_BINDING_LIMITS.maxNamespaces)
    throw new Error('resource limit');
  const result: InventoryIndex = new Map();
  for (const item of raw) {
    if (!isPlainObject(item)) throw new Error('invalid input');
    const namespace = boundedString(ownValue(item, 'namespace'), budget);
    const complete = ownValue(item, 'complete');
    if (typeof complete !== 'boolean') throw new Error('invalid input');
    const rawKeys = ownValue(item, 'keys');
    denseArray(rawKeys);
    if (rawKeys.length > I18NEXT_NESTED_CONTEXT_BINDING_LIMITS.maxKeysPerNamespace)
      throw new Error('resource limit');
    if (result.has(namespace)) throw new Error('duplicate namespace');
    const keys = new Set<string>();
    for (const rawKey of rawKeys) keys.add(boundedString(rawKey, budget, true));
    result.set(namespace, { complete, keys });
  }
  return result;
}

function effectiveContext(
  binding: I18nextContextBinding,
  inputContext: string,
): string | undefined {
  if (binding.kind === 'forwarded') return inputContext;
  if (binding.kind === 'literal') return binding.value;
  return undefined;
}

function bindingsEqual(a: I18nextContextBinding, b: I18nextContextBinding): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === 'forwarded' && b.kind === 'forwarded') return a.variable === b.variable;
  if (a.kind === 'literal' && b.kind === 'literal') return a.value === b.value;
  return true;
}

function resolveRequirement(
  index: RequirementIndex,
  namespace: string,
  baseKey: string,
  context: string | undefined,
): ResolutionOutcome {
  const candidates = index.byTuple.get(tupleId(namespace, baseKey, context));
  if (!candidates || candidates.size === 0) return { kind: 'missing-requirement' };
  if (candidates.size > 1) return { kind: 'ambiguous', reason: 'duplicate-requirement-mapping' };
  const resourceKey = candidates.values().next().value!;
  if (index.ambiguousResourceKeys.has(JSON.stringify([namespace, resourceKey]))) {
    return { kind: 'ambiguous', reason: 'shared-resource-key', resourceKey };
  }
  return { kind: 'resolved', resourceKey };
}

function compareDiagnostics(
  a: I18nextNestedContextDiagnostic,
  b: I18nextNestedContextDiagnostic,
): number {
  return (
    compare(a.namespace, b.namespace) ||
    compare(a.key, b.key) ||
    compare(a.callId, b.callId) ||
    compare(a.code, b.code) ||
    compare(a.targetNamespace, b.targetNamespace) ||
    compare(a.targetKey, b.targetKey) ||
    compare(a.context ?? '', b.context ?? '') ||
    compare(a.resourceKey ?? '', b.resourceKey ?? '') ||
    compare(a.targetResourceKey ?? '', b.targetResourceKey ?? '')
  );
}

/**
 * Compares explicit context bindings on normalized i18next nesting occurrences across
 * source and target locales using caller-supplied requirements and namespace inventories.
 */
export function checkI18nextNestedContextBinding(
  input: I18nextNestedContextBindingInput,
): I18nextNestedContextBindingResult {
  if (!isPlainObject(input)) throw new Error('invalid input');
  const budget: Budget = { chars: 0 };
  const file = boundedString(ownValue(input, 'file'), budget);
  const contexts = normalizeContexts(ownValue(input, 'contexts'), budget);
  const sourceOccurrences = normalizeOccurrences(ownValue(input, 'sourceOccurrences'), budget);
  const targetOccurrences = normalizeOccurrences(ownValue(input, 'targetOccurrences'), budget);
  const requirements = normalizeRequirements(ownValue(input, 'requirements'), budget);
  const sourceInventory = normalizeInventory(ownValue(input, 'sourceInventory'), budget);
  const targetInventory = normalizeInventory(ownValue(input, 'targetInventory'), budget);

  const diagnostics: I18nextNestedContextDiagnostic[] = [];
  let inconclusive = false;
  const append = (diagnostic: I18nextNestedContextDiagnostic): void => {
    if (diagnostics.length >= I18NEXT_NESTED_CONTEXT_BINDING_LIMITS.maxDiagnostics)
      throw new Error('resource limit');
    diagnostics.push(diagnostic);
  };

  const allIds = [...new Set([...sourceOccurrences.keys(), ...targetOccurrences.keys()])].sort(
    compare,
  );

  for (const id of allIds) {
    const source = sourceOccurrences.get(id);
    const target = targetOccurrences.get(id);
    if (source && !target) {
      append({
        code: 'missing-target-occurrence',
        namespace: source.namespace,
        key: source.key,
        callId: source.callId,
        targetNamespace: source.targetNamespace,
        targetKey: source.targetKey,
        sourceBinding: source.binding,
      });
      continue;
    }
    if (!source && target) {
      append({
        code: 'unexpected-target-occurrence',
        namespace: target.namespace,
        key: target.key,
        callId: target.callId,
        targetNamespace: target.targetNamespace,
        targetKey: target.targetKey,
        targetBinding: target.binding,
      });
      continue;
    }

    const src = source!;
    const tgt = target!;
    const base = {
      namespace: src.namespace,
      key: src.key,
      callId: src.callId,
      targetNamespace: tgt.targetNamespace,
      targetKey: tgt.targetKey,
    };

    if (src.targetNamespace !== tgt.targetNamespace || src.targetKey !== tgt.targetKey) {
      append({
        code: 'changed-nesting-target',
        ...base,
        sourceBinding: src.binding,
        targetBinding: tgt.binding,
      });
      continue;
    }

    if (src.binding.kind === 'dynamic' || tgt.binding.kind === 'dynamic') {
      inconclusive = true;
      append({
        code: 'dynamic-context-binding',
        ...base,
        sourceBinding: src.binding,
        targetBinding: tgt.binding,
      });
      continue;
    }

    if (!bindingsEqual(src.binding, tgt.binding)) {
      append({
        code: 'context-binding-changed',
        ...base,
        sourceBinding: src.binding,
        targetBinding: tgt.binding,
      });
    }

    const sourceResolved = new Map<string, string>();
    const targetResolved = new Map<string, string>();
    const reportedSharedKeys = new Set<string>();
    const reportedDuplicateContexts = new Set<string>();
    const reportedMissingTargetKeys = new Set<string>();
    const reportedUnknownKeys = new Set<string>();
    let callHasAmbiguity = false;

    for (const ctx of contexts) {
      const srcCtx = effectiveContext(src.binding, ctx);
      const tgtCtx = effectiveContext(tgt.binding, ctx);
      const srcOutcome = resolveRequirement(
        requirements,
        src.targetNamespace,
        src.targetKey,
        srcCtx,
      );
      const tgtOutcome = resolveRequirement(
        requirements,
        tgt.targetNamespace,
        tgt.targetKey,
        tgtCtx,
      );

      if (srcOutcome.kind === 'ambiguous') {
        callHasAmbiguity = true;
        inconclusive = true;
        if (srcOutcome.reason === 'shared-resource-key' && srcOutcome.resourceKey !== undefined) {
          if (!reportedSharedKeys.has(srcOutcome.resourceKey)) {
            reportedSharedKeys.add(srcOutcome.resourceKey);
            append({
              code: 'ambiguous-context-resolution',
              ...base,
              resourceKey: srcOutcome.resourceKey,
              reason: 'shared-resource-key',
            });
          }
        } else {
          const dupKey = srcCtx ?? '';
          if (!reportedDuplicateContexts.has(dupKey)) {
            reportedDuplicateContexts.add(dupKey);
            append({
              code: 'ambiguous-context-resolution',
              ...base,
              ...(srcCtx !== undefined ? { context: srcCtx } : {}),
              reason: 'duplicate-requirement-mapping',
            });
          }
        }
        continue;
      }

      if (tgtOutcome.kind === 'ambiguous') {
        callHasAmbiguity = true;
        inconclusive = true;
        if (tgtOutcome.reason === 'shared-resource-key' && tgtOutcome.resourceKey !== undefined) {
          if (!reportedSharedKeys.has(tgtOutcome.resourceKey)) {
            reportedSharedKeys.add(tgtOutcome.resourceKey);
            append({
              code: 'ambiguous-context-resolution',
              ...base,
              resourceKey: tgtOutcome.resourceKey,
              reason: 'shared-resource-key',
            });
          }
        } else {
          const dupKey = tgtCtx ?? '';
          if (!reportedDuplicateContexts.has(dupKey)) {
            reportedDuplicateContexts.add(dupKey);
            append({
              code: 'ambiguous-context-resolution',
              ...base,
              ...(tgtCtx !== undefined ? { context: tgtCtx } : {}),
              reason: 'duplicate-requirement-mapping',
            });
          }
        }
        continue;
      }

      if (srcOutcome.kind === 'missing-requirement' || tgtOutcome.kind === 'missing-requirement') {
        inconclusive = true;
        append({
          code: 'unknown-context-variant',
          ...base,
          context: ctx,
          reason: 'missing-requirement',
        });
        continue;
      }

      const srcNamespace = sourceInventory.get(src.targetNamespace);
      if (
        !srcNamespace ||
        (!srcNamespace.keys.has(srcOutcome.resourceKey) && !srcNamespace.complete)
      ) {
        inconclusive = true;
        const unknownKey = `src:${srcOutcome.resourceKey}`;
        if (!reportedUnknownKeys.has(unknownKey)) {
          reportedUnknownKeys.add(unknownKey);
          append({
            code: 'unknown-context-variant',
            ...base,
            context: ctx,
            resourceKey: srcOutcome.resourceKey,
            reason: srcNamespace ? 'source-inventory-incomplete' : 'absent-namespace',
          });
        }
        continue;
      }

      const tgtNamespace = targetInventory.get(tgt.targetNamespace);
      if (!tgtNamespace) {
        inconclusive = true;
        if (!reportedUnknownKeys.has(tgtOutcome.resourceKey)) {
          reportedUnknownKeys.add(tgtOutcome.resourceKey);
          append({
            code: 'unknown-context-variant',
            ...base,
            context: ctx,
            resourceKey: tgtOutcome.resourceKey,
            reason: 'absent-namespace',
          });
        }
        continue;
      }
      if (!tgtNamespace.keys.has(tgtOutcome.resourceKey)) {
        if (tgtNamespace.complete) {
          if (!reportedMissingTargetKeys.has(tgtOutcome.resourceKey)) {
            reportedMissingTargetKeys.add(tgtOutcome.resourceKey);
            append({
              code: 'missing-context-variant',
              ...base,
              context: ctx,
              resourceKey: tgtOutcome.resourceKey,
            });
          }
        } else {
          inconclusive = true;
          if (!reportedUnknownKeys.has(tgtOutcome.resourceKey)) {
            reportedUnknownKeys.add(tgtOutcome.resourceKey);
            append({
              code: 'unknown-context-variant',
              ...base,
              context: ctx,
              resourceKey: tgtOutcome.resourceKey,
              reason: 'incomplete-inventory',
            });
          }
        }
        continue;
      }

      sourceResolved.set(ctx, srcOutcome.resourceKey);
      targetResolved.set(ctx, tgtOutcome.resourceKey);
    }

    if (callHasAmbiguity) continue;

    // Identify newly collapsed variants: distinct source targets mapped to the same target key.
    const inputsByTargetKey = new Map<string, string[]>();
    for (const [ctx, tgtKey] of targetResolved) {
      const group = inputsByTargetKey.get(tgtKey) ?? [];
      group.push(ctx);
      inputsByTargetKey.set(tgtKey, group);
    }
    for (const [tgtKey, groupedContexts] of inputsByTargetKey) {
      if (groupedContexts.length < 2) continue;
      const distinctSourceKeys = new Set(groupedContexts.map((ctx) => sourceResolved.get(ctx)));
      if (distinctSourceKeys.size > 1) {
        append({
          code: 'collapsed-context-variants',
          ...base,
          contexts: [...groupedContexts].sort(compare),
          targetResourceKey: tgtKey,
        });
      }
    }
  }

  diagnostics.sort(compareDiagnostics);

  return {
    file,
    validatorVersion: I18NEXT_NESTED_CONTEXT_BINDING_VERSION,
    evidenceLevel: 'static_tool',
    status: inconclusive ? 'inconclusive' : 'checked',
    diagnostics,
  };
}
