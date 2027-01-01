import type { DbtRelationModel } from './dbt-model-alias-collisions.js';

/**
 * Detects physical relations that retain their exact normalized tuple while
 * changing logical dbt producer for an explicitly bound consumer.
 * Performs no database reads, SQL evaluation, Jinja parsing, or identifier folding.
 */
export const DBT_MODEL_ALIAS_CONSUMER_SWAP_VERSION = '1.0.0';

const MODEL_LIMIT = 5000;
const CONSUMER_LIMIT = 5000;
const OUTPUT_SWAP_LIMIT = 5000;
const OUTPUT_DIAGNOSTIC_LIMIT = 5000;
const MAX_ID_LENGTH = 512;
const MAX_COMPONENT_LENGTH = 512;
const MAX_MATERIALIZATION_LENGTH = 128;

export type DbtConsumerBindingKind = 'logical_model' | 'physical_relation';

export type DbtConsumerBindingTarget =
  | {
      readonly kind: 'logical_model';
      readonly unique_id: string;
    }
  | {
      readonly kind: 'physical_relation';
      readonly database: string | null;
      readonly schema: string | null;
      readonly identifier: string | null;
    };

export interface DbtRelationConsumerBinding {
  readonly consumer_id: string;
  readonly target: DbtConsumerBindingTarget;
}

export interface DbtModelAliasConsumerSwapSide {
  readonly models: readonly DbtRelationModel[];
  readonly consumers: readonly DbtRelationConsumerBinding[];
  /** Set to false when the caller knows the side's inventory is partial. Defaults to true. */
  readonly complete?: boolean;
}

export interface DbtModelAliasConsumerSwap {
  readonly consumer_id: string;
  readonly binding_kind: DbtConsumerBindingKind;
  readonly database: string;
  readonly schema: string;
  readonly identifier: string;
  readonly before_producer_id: string;
  readonly after_producer_id: string;
  readonly evidenceLevel: 'model_inferred';
}

export type DbtModelAliasConsumerSwapDiagnosticCode =
  | 'partial-inventory'
  | 'missing-model'
  | 'disabled-model'
  | 'ephemeral-model'
  | 'unresolved-relation'
  | 'missing-relation-owner'
  | 'colliding-relation'
  | 'ambiguous-case'
  | 'binding-kind-changed';

export interface DbtModelAliasConsumerSwapDiagnostic {
  readonly code: DbtModelAliasConsumerSwapDiagnosticCode;
  readonly side: 'before' | 'after' | 'both';
  readonly consumer_id?: string;
  readonly binding_kind?: DbtConsumerBindingKind;
  readonly reason: string;
  readonly evidenceLevel: 'model_inferred';
}

export interface DbtModelAliasConsumerSwapResult {
  readonly validatorVersion: typeof DBT_MODEL_ALIAS_CONSUMER_SWAP_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly status: 'complete' | 'inconclusive';
  readonly swaps: readonly DbtModelAliasConsumerSwap[];
  /** Consumers explicitly pinned to logical model IDs on either side. */
  readonly logical_model_consumers: readonly string[];
  /** Consumers explicitly pinned to physical relation tuples on either side. */
  readonly physical_relation_consumers: readonly string[];
  readonly diagnostics: readonly DbtModelAliasConsumerSwapDiagnostic[];
  readonly omitted_swap_count: number;
  readonly omitted_diagnostic_count: number;
}

interface PhysicalRelation {
  readonly database: string;
  readonly schema: string;
  readonly identifier: string;
}

interface IndexedSide {
  readonly complete: boolean;
  readonly modelsById: Map<string, DbtRelationModel>;
  readonly consumersById: Map<string, DbtRelationConsumerBinding>;
  readonly exactOwners: Map<
    string,
    { readonly relation: PhysicalRelation; readonly ids: string[] }
  >;
  readonly foldedExactKeys: Map<string, Set<string>>;
}

type ConsumerResolution =
  | {
      readonly ok: true;
      readonly binding_kind: DbtConsumerBindingKind;
      readonly producer_id: string;
      readonly relation: PhysicalRelation;
      readonly exactKey: string;
    }
  | {
      readonly ok: false;
      readonly binding_kind: DbtConsumerBindingKind;
      readonly diagnostic: DbtModelAliasConsumerSwapDiagnostic;
    };

const invalid = (detail?: string) =>
  new Error(
    detail
      ? `invalid dbt model alias consumer swap input: ${detail}`
      : 'invalid dbt model alias consumer swap input',
  );

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function idOk(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= MAX_ID_LENGTH &&
    /^[A-Za-z0-9_@][A-Za-z0-9_@./-]*$/.test(value) &&
    value.split('/').every((part) => part && part !== '.' && part !== '..')
  );
}

function componentOk(value: unknown): value is string | null {
  return (
    value === null ||
    (typeof value === 'string' && value.length > 0 && value.length <= MAX_COMPONENT_LENGTH)
  );
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function exactRelationKey(relation: PhysicalRelation): string {
  return JSON.stringify([relation.database, relation.schema, relation.identifier]);
}

function foldedRelationKey(relation: PhysicalRelation): string {
  return JSON.stringify([
    relation.database.toLowerCase(),
    relation.schema.toLowerCase(),
    relation.identifier.toLowerCase(),
  ]);
}

function isActiveModel(model: DbtRelationModel): model is DbtRelationModel & {
  readonly database: string;
  readonly schema: string;
  readonly identifier: string;
} {
  return (
    model.enabled &&
    model.materialization !== 'ephemeral' &&
    model.database !== null &&
    model.schema !== null &&
    model.identifier !== null
  );
}

function indexSide(side: unknown, label: 'before' | 'after'): IndexedSide {
  if (!isPlainObject(side)) throw invalid(`${label} must be an object`);
  const { models, consumers, complete } = side;
  if (!Array.isArray(models) || models.length > MODEL_LIMIT) {
    throw invalid(`${label}.models exceeds limit or is not an array`);
  }
  if (!Array.isArray(consumers) || consumers.length > CONSUMER_LIMIT) {
    throw invalid(`${label}.consumers exceeds limit or is not an array`);
  }
  if (complete !== undefined && typeof complete !== 'boolean') {
    throw invalid(`${label}.complete must be a boolean`);
  }

  const modelsById = new Map<string, DbtRelationModel>();
  const exactOwners = new Map<
    string,
    { readonly relation: PhysicalRelation; readonly ids: string[] }
  >();
  const foldedExactKeys = new Map<string, Set<string>>();

  for (const raw of models) {
    if (!isPlainObject(raw)) throw invalid(`${label} model must be an object`);
    const model = raw as unknown as DbtRelationModel;
    if (
      !idOk(model.unique_id) ||
      modelsById.has(model.unique_id) ||
      typeof model.enabled !== 'boolean' ||
      typeof model.materialization !== 'string' ||
      model.materialization.length === 0 ||
      model.materialization.length > MAX_MATERIALIZATION_LENGTH ||
      !componentOk(model.database) ||
      !componentOk(model.schema) ||
      !componentOk(model.identifier)
    ) {
      throw invalid(`${label} contains an invalid or duplicate model`);
    }
    modelsById.set(model.unique_id, model);

    if (!isActiveModel(model)) continue;
    const relation: PhysicalRelation = {
      database: model.database,
      schema: model.schema,
      identifier: model.identifier,
    };
    const exactKey = exactRelationKey(relation);
    let group = exactOwners.get(exactKey);
    if (!group) {
      group = { relation, ids: [] };
      exactOwners.set(exactKey, group);
    }
    group.ids.push(model.unique_id);

    const foldedKey = foldedRelationKey(relation);
    const variants = foldedExactKeys.get(foldedKey) ?? new Set<string>();
    variants.add(exactKey);
    foldedExactKeys.set(foldedKey, variants);
  }

  for (const group of exactOwners.values()) {
    group.ids.sort(compareText);
  }

  const consumersById = new Map<string, DbtRelationConsumerBinding>();
  for (const raw of consumers) {
    if (!isPlainObject(raw)) throw invalid(`${label} consumer must be an object`);
    const consumer = raw as unknown as DbtRelationConsumerBinding;
    if (!idOk(consumer.consumer_id) || consumersById.has(consumer.consumer_id)) {
      throw invalid(`${label} contains an invalid or duplicate consumer_id`);
    }
    if (!isPlainObject(consumer.target)) {
      throw invalid(`${label} consumer target must be an object`);
    }
    const target = consumer.target as DbtConsumerBindingTarget;
    if (target.kind === 'logical_model') {
      if (!idOk(target.unique_id)) {
        throw invalid(`${label} logical_model target requires a valid unique_id`);
      }
    } else if (target.kind === 'physical_relation') {
      if (
        !componentOk(target.database) ||
        !componentOk(target.schema) ||
        !componentOk(target.identifier)
      ) {
        throw invalid(`${label} physical_relation target has invalid relation components`);
      }
    } else {
      throw invalid(`${label} consumer target kind must be logical_model or physical_relation`);
    }
    consumersById.set(consumer.consumer_id, consumer);
  }

  return {
    complete: complete !== false,
    modelsById,
    consumersById,
    exactOwners,
    foldedExactKeys,
  };
}

function diagnostic(
  code: DbtModelAliasConsumerSwapDiagnosticCode,
  side: 'before' | 'after' | 'both',
  reason: string,
  extra?: {
    readonly consumer_id?: string;
    readonly binding_kind?: DbtConsumerBindingKind;
  },
): DbtModelAliasConsumerSwapDiagnostic {
  return {
    code,
    side,
    ...(extra?.consumer_id !== undefined ? { consumer_id: extra.consumer_id } : {}),
    ...(extra?.binding_kind !== undefined ? { binding_kind: extra.binding_kind } : {}),
    reason,
    evidenceLevel: 'model_inferred',
  };
}

function resolveConsumer(
  indexed: IndexedSide,
  binding: DbtRelationConsumerBinding,
  side: 'before' | 'after',
): ConsumerResolution {
  const { consumer_id, target } = binding;

  if (target.kind === 'logical_model') {
    const model = indexed.modelsById.get(target.unique_id);
    if (!model) {
      return {
        ok: false,
        binding_kind: 'logical_model',
        diagnostic: diagnostic('missing-model', side, 'bound logical model is absent', {
          consumer_id,
          binding_kind: 'logical_model',
        }),
      };
    }
    if (!model.enabled) {
      return {
        ok: false,
        binding_kind: 'logical_model',
        diagnostic: diagnostic('disabled-model', side, 'bound logical model is disabled', {
          consumer_id,
          binding_kind: 'logical_model',
        }),
      };
    }
    if (model.materialization === 'ephemeral') {
      return {
        ok: false,
        binding_kind: 'logical_model',
        diagnostic: diagnostic('ephemeral-model', side, 'bound logical model is ephemeral', {
          consumer_id,
          binding_kind: 'logical_model',
        }),
      };
    }
    if (model.database === null || model.schema === null || model.identifier === null) {
      return {
        ok: false,
        binding_kind: 'logical_model',
        diagnostic: diagnostic(
          'unresolved-relation',
          side,
          'bound logical model has an unresolved relation component',
          { consumer_id, binding_kind: 'logical_model' },
        ),
      };
    }

    const relation: PhysicalRelation = {
      database: model.database,
      schema: model.schema,
      identifier: model.identifier,
    };
    const exactKey = exactRelationKey(relation);
    const owners = indexed.exactOwners.get(exactKey);
    if (owners && owners.ids.length > 1) {
      return {
        ok: false,
        binding_kind: 'logical_model',
        diagnostic: diagnostic(
          'colliding-relation',
          side,
          'multiple active models share the exact target relation',
          { consumer_id, binding_kind: 'logical_model' },
        ),
      };
    }
    const variants = indexed.foldedExactKeys.get(foldedRelationKey(relation));
    if (variants && variants.size > 1) {
      return {
        ok: false,
        binding_kind: 'logical_model',
        diagnostic: diagnostic(
          'ambiguous-case',
          side,
          'active models differ only by letter case for this relation tuple',
          { consumer_id, binding_kind: 'logical_model' },
        ),
      };
    }
    return {
      ok: true,
      binding_kind: 'logical_model',
      producer_id: model.unique_id,
      relation,
      exactKey,
    };
  }

  if (target.database === null || target.schema === null || target.identifier === null) {
    return {
      ok: false,
      binding_kind: 'physical_relation',
      diagnostic: diagnostic(
        'unresolved-relation',
        side,
        'bound physical relation has an unresolved component',
        { consumer_id, binding_kind: 'physical_relation' },
      ),
    };
  }

  const relation: PhysicalRelation = {
    database: target.database,
    schema: target.schema,
    identifier: target.identifier,
  };
  const exactKey = exactRelationKey(relation);
  const foldedKey = foldedRelationKey(relation);
  const owners = indexed.exactOwners.get(exactKey);
  const variants = indexed.foldedExactKeys.get(foldedKey);

  if (!owners || owners.ids.length === 0) {
    if (variants && variants.size > 0) {
      return {
        ok: false,
        binding_kind: 'physical_relation',
        diagnostic: diagnostic(
          'ambiguous-case',
          side,
          'no exact match found; active model differs only by letter case',
          { consumer_id, binding_kind: 'physical_relation' },
        ),
      };
    }
    return {
      ok: false,
      binding_kind: 'physical_relation',
      diagnostic: diagnostic(
        'missing-relation-owner',
        side,
        'no active model produces the bound physical relation',
        { consumer_id, binding_kind: 'physical_relation' },
      ),
    };
  }

  if (owners.ids.length > 1) {
    return {
      ok: false,
      binding_kind: 'physical_relation',
      diagnostic: diagnostic(
        'colliding-relation',
        side,
        'multiple active models share the exact bound physical relation',
        { consumer_id, binding_kind: 'physical_relation' },
      ),
    };
  }

  if (variants && variants.size > 1) {
    return {
      ok: false,
      binding_kind: 'physical_relation',
      diagnostic: diagnostic(
        'ambiguous-case',
        side,
        'active models differ only by letter case for this relation tuple',
        { consumer_id, binding_kind: 'physical_relation' },
      ),
    };
  }

  return {
    ok: true,
    binding_kind: 'physical_relation',
    producer_id: owners.ids[0]!,
    relation: owners.relation,
    exactKey,
  };
}

function compareDiagnostic(
  a: DbtModelAliasConsumerSwapDiagnostic,
  b: DbtModelAliasConsumerSwapDiagnostic,
): number {
  return (
    compareText(a.consumer_id ?? '', b.consumer_id ?? '') ||
    compareText(a.side, b.side) ||
    compareText(a.code, b.code) ||
    compareText(a.binding_kind ?? '', b.binding_kind ?? '') ||
    compareText(a.reason, b.reason)
  );
}

/**
 * Compares before and after dbt model inventories and explicit consumer bindings.
 * Resolves both sides independently, keeps logical-model and physical-relation
 * consumer bindings separate, and reports deterministic model_inferred findings.
 */
export function detectDbtModelAliasConsumerSwaps(input: {
  readonly before: DbtModelAliasConsumerSwapSide;
  readonly after: DbtModelAliasConsumerSwapSide;
}): DbtModelAliasConsumerSwapResult {
  if (!isPlainObject(input)) throw invalid();
  const before = indexSide(input.before, 'before');
  const after = indexSide(input.after, 'after');

  const logicalSet = new Set<string>();
  const physicalSet = new Set<string>();
  const allConsumerIds = new Set<string>();

  for (const [id, binding] of before.consumersById) {
    allConsumerIds.add(id);
    if (binding.target.kind === 'logical_model') logicalSet.add(id);
    else physicalSet.add(id);
  }
  for (const [id, binding] of after.consumersById) {
    allConsumerIds.add(id);
    if (binding.target.kind === 'logical_model') logicalSet.add(id);
    else physicalSet.add(id);
  }

  const logical_model_consumers = [...logicalSet].sort(compareText);
  const physical_relation_consumers = [...physicalSet].sort(compareText);

  const allDiagnostics: DbtModelAliasConsumerSwapDiagnostic[] = [];
  if (!before.complete) {
    allDiagnostics.push(
      diagnostic('partial-inventory', 'before', 'before inventory is marked incomplete'),
    );
  }
  if (!after.complete) {
    allDiagnostics.push(
      diagnostic('partial-inventory', 'after', 'after inventory is marked incomplete'),
    );
  }

  const allSwaps: DbtModelAliasConsumerSwap[] = [];
  const orderedConsumerIds = [...allConsumerIds].sort(compareText);

  for (const consumerId of orderedConsumerIds) {
    const beforeBinding = before.consumersById.get(consumerId);
    const afterBinding = after.consumersById.get(consumerId);
    if (!beforeBinding || !afterBinding) continue;

    if (beforeBinding.target.kind !== afterBinding.target.kind) {
      allDiagnostics.push(
        diagnostic(
          'binding-kind-changed',
          'both',
          `consumer binding kind changed from ${beforeBinding.target.kind} to ${afterBinding.target.kind}`,
          { consumer_id: consumerId, binding_kind: afterBinding.target.kind },
        ),
      );
      continue;
    }

    const beforeRes = resolveConsumer(before, beforeBinding, 'before');
    const afterRes = resolveConsumer(after, afterBinding, 'after');

    if (!beforeRes.ok) allDiagnostics.push(beforeRes.diagnostic);
    if (!afterRes.ok) allDiagnostics.push(afterRes.diagnostic);
    if (!beforeRes.ok || !afterRes.ok) continue;

    // A swap occurs only when the physical relation retains its exact normalized
    // name while the logical dbt model producing it changes.
    if (
      beforeRes.exactKey === afterRes.exactKey &&
      beforeRes.producer_id !== afterRes.producer_id
    ) {
      allSwaps.push({
        consumer_id: consumerId,
        binding_kind: beforeRes.binding_kind,
        database: afterRes.relation.database,
        schema: afterRes.relation.schema,
        identifier: afterRes.relation.identifier,
        before_producer_id: beforeRes.producer_id,
        after_producer_id: afterRes.producer_id,
        evidenceLevel: 'model_inferred',
      });
    }
  }

  allSwaps.sort(
    (a, b) =>
      compareText(a.consumer_id, b.consumer_id) ||
      compareText(a.database, b.database) ||
      compareText(a.schema, b.schema) ||
      compareText(a.identifier, b.identifier),
  );
  allDiagnostics.sort(compareDiagnostic);

  const swaps = allSwaps.slice(0, OUTPUT_SWAP_LIMIT);
  const diagnostics = allDiagnostics.slice(0, OUTPUT_DIAGNOSTIC_LIMIT);
  const omitted_swap_count = allSwaps.length - swaps.length;
  const omitted_diagnostic_count = allDiagnostics.length - diagnostics.length;

  return {
    validatorVersion: DBT_MODEL_ALIAS_CONSUMER_SWAP_VERSION,
    evidenceLevel: 'model_inferred',
    status: allDiagnostics.length > 0 ? 'inconclusive' : 'complete',
    swaps,
    logical_model_consumers,
    physical_relation_consumers,
    diagnostics,
    omitted_swap_count,
    omitted_diagnostic_count,
  };
}
