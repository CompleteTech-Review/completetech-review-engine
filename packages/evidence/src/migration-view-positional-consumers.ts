/**
 * Offline attribution of retained public view output changes to known
 * positional consumers using caller-supplied ordinal bindings.
 */
import type { MigrationSource } from './migration-column-delta.js';
import {
  compareMigrationViewOutputs,
  type MigrationViewInventory,
  type MigrationViewOutputDeltaDiagnostic,
  type MigrationViewOutputDeltaInput,
  type ViewIdentity,
  type ViewOutputColumn,
} from './migration-view-output-delta.js';
import {
  compareMigrationViewOutputOrder,
  type MigrationViewOutputOrderDiagnostic,
} from './migration-view-output-order.js';

export interface PositionalConsumerBinding {
  readonly ordinal: number;
  readonly expectedName: string;
  readonly expectedType: string;
}

export interface PositionalViewConsumer {
  readonly id: string;
  readonly view: ViewIdentity;
  readonly retained: boolean;
  readonly bindings: readonly PositionalConsumerBinding[];
}

export interface MigrationViewPositionalConsumersInput extends MigrationViewOutputDeltaInput {
  readonly consumers: readonly PositionalViewConsumer[];
}

export type PositionalFieldRegressionReason =
  'name-changed' | 'type-changed' | 'name-and-type-changed' | 'outside-projection';

export type PositionalConsumerFieldRegression =
  | {
      readonly ordinal: number;
      readonly expectedName: string;
      readonly expectedType: string;
      readonly reason: 'name-changed' | 'type-changed' | 'name-and-type-changed';
      readonly actualName: string;
      readonly actualType: string;
    }
  | {
      readonly ordinal: number;
      readonly expectedName: string;
      readonly expectedType: string;
      readonly reason: 'outside-projection';
      readonly actualName: null;
      readonly actualType: null;
    };

export type UnderlyingViewOutputChangeCode =
  MigrationViewOutputDeltaDiagnostic['code'] | MigrationViewOutputOrderDiagnostic['code'];

export interface PositionalConsumerRegressionDiagnostic {
  readonly code: 'positional-consumer-regression';
  readonly consumerId: string;
  readonly view: ViewIdentity;
  readonly affectedBindings: readonly PositionalConsumerFieldRegression[];
  readonly underlyingChanges: readonly UnderlyingViewOutputChangeCode[];
  readonly sources: readonly MigrationSource[];
}

export type StalePositionalBindingReason =
  'view-not-in-before' | 'ordinal-not-in-before' | 'projection-mismatch';

export type StalePositionalBinding =
  | {
      readonly consumerId: string;
      readonly view: ViewIdentity;
      readonly ordinal: number;
      readonly expectedName: string;
      readonly expectedType: string;
      readonly reason: 'view-not-in-before' | 'ordinal-not-in-before';
      readonly actualPrevious: null;
    }
  | {
      readonly consumerId: string;
      readonly view: ViewIdentity;
      readonly ordinal: number;
      readonly expectedName: string;
      readonly expectedType: string;
      readonly reason: 'projection-mismatch';
      readonly actualPrevious: ViewOutputColumn;
    };

export interface MigrationViewPositionalConsumersResult {
  readonly provenance: {
    readonly validatorVersion: typeof VERSION;
    readonly maxEvidenceLevel: 'static_tool';
  };
  readonly diagnostics: readonly PositionalConsumerRegressionDiagnostic[];
  readonly staleBindings: readonly StalePositionalBinding[];
}

const VERSION = '1.0.0';
const MAX_CONSUMERS = 1000;
const MAX_BINDINGS_PER_CONSUMER = 1000;
const MAX_TOTAL_BINDINGS = 100_000;
const MAX_IDENTIFIER_LENGTH = 256;

const UNDERLYING_CHANGE_ORDER: Record<UnderlyingViewOutputChangeCode, number> = {
  'removed-output': 0,
  'type-changed': 1,
  'reordered-outputs': 2,
  'shifted-outputs': 3,
};

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function assertText(value: unknown, errorMessage: string): string {
  if (
    typeof value !== 'string' ||
    !value.trim() ||
    value.length > MAX_IDENTIFIER_LENGTH ||
    [...value].some((character) => {
      const code = character.charCodeAt(0);
      return code < 32 || code === 127;
    })
  ) {
    throw new Error(errorMessage);
  }
  return value;
}

function compareStrings(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function compareViews(a: ViewIdentity, b: ViewIdentity): number {
  return compareStrings(a.schema, b.schema) || compareStrings(a.view, b.view);
}

function viewKey(value: ViewIdentity): string {
  return JSON.stringify([value.schema, value.view]);
}

function consumerKey(id: string, view: ViewIdentity): string {
  return JSON.stringify([id, view.schema, view.view]);
}

function validateViewIdentity(value: unknown): ViewIdentity {
  if (!isPlainRecord(value)) throw new Error('invalid view identity');
  return {
    schema: assertText(value.schema, 'invalid view identity'),
    view: assertText(value.view, 'invalid view identity'),
  };
}

function validateConsumers(value: unknown): readonly PositionalViewConsumer[] {
  if (!Array.isArray(value) || value.length > MAX_CONSUMERS) {
    throw new Error('invalid consumers');
  }

  const seenConsumers = new Set<string>();
  const normalized: PositionalViewConsumer[] = [];
  let totalBindings = 0;

  for (let i = 0; i < value.length; i++) {
    if (!(i in value)) throw new Error('invalid consumer');
    const entry: unknown = value[i];
    if (!isPlainRecord(entry)) throw new Error('invalid consumer');

    const id = assertText(entry.id, 'invalid consumer');
    const view = validateViewIdentity(entry.view);
    if (typeof entry.retained !== 'boolean') throw new Error('invalid consumer');
    if (
      !Array.isArray(entry.bindings) ||
      entry.bindings.length === 0 ||
      entry.bindings.length > MAX_BINDINGS_PER_CONSUMER
    ) {
      throw new Error('invalid consumer');
    }

    const key = consumerKey(id, view);
    if (seenConsumers.has(key)) throw new Error('duplicate consumer');
    seenConsumers.add(key);

    const seenOrdinals = new Set<number>();
    const bindings: PositionalConsumerBinding[] = [];

    for (let j = 0; j < entry.bindings.length; j++) {
      if (!(j in entry.bindings)) throw new Error('invalid binding');
      totalBindings++;
      if (totalBindings > MAX_TOTAL_BINDINGS) throw new Error('invalid consumers');

      const rawBinding: unknown = entry.bindings[j];
      if (!isPlainRecord(rawBinding)) throw new Error('invalid binding');
      const { ordinal } = rawBinding;
      if (typeof ordinal !== 'number' || !Number.isSafeInteger(ordinal) || ordinal < 1) {
        throw new Error('invalid ordinal');
      }
      if (seenOrdinals.has(ordinal)) throw new Error('duplicate ordinal');
      seenOrdinals.add(ordinal);

      const expectedName = assertText(rawBinding.expectedName, 'invalid binding');
      const expectedType = assertText(rawBinding.expectedType, 'invalid binding');
      bindings.push({ ordinal, expectedName, expectedType });
    }

    bindings.sort((a, b) => a.ordinal - b.ordinal);
    normalized.push({ id, view, retained: entry.retained, bindings });
  }

  return normalized;
}

function indexInventoryByOrdinal(
  inventory: MigrationViewInventory,
): Map<string, ReadonlyMap<number, ViewOutputColumn>> {
  const byView = new Map<string, ReadonlyMap<number, ViewOutputColumn>>();
  for (const projection of inventory.views) {
    const byOrdinal = new Map<number, ViewOutputColumn>();
    for (const column of projection.columns) {
      byOrdinal.set(column.ordinal, {
        name: column.name,
        ordinal: column.ordinal,
        type: column.type,
      });
    }
    byView.set(viewKey(projection), byOrdinal);
  }
  return byView;
}

interface ViewChangeEvidence {
  readonly codes: Set<UnderlyingViewOutputChangeCode>;
  readonly sources: readonly MigrationSource[];
}

function collectViewEvidence(
  deltaDiagnostics: readonly MigrationViewOutputDeltaDiagnostic[],
  orderDiagnostics: readonly MigrationViewOutputOrderDiagnostic[],
): Map<string, ViewChangeEvidence> {
  const evidence = new Map<string, ViewChangeEvidence>();

  const record = (
    view: ViewIdentity,
    code: UnderlyingViewOutputChangeCode,
    sources: readonly MigrationSource[],
  ): void => {
    const id = viewKey(view);
    const existing = evidence.get(id);
    if (existing) {
      existing.codes.add(code);
      return;
    }
    evidence.set(id, {
      codes: new Set([code]),
      sources,
    });
  };

  for (const diagnostic of deltaDiagnostics) {
    record(diagnostic.view, diagnostic.code, diagnostic.sources);
  }
  for (const diagnostic of orderDiagnostics) {
    record(diagnostic.view, diagnostic.code, diagnostic.sources);
  }

  return evidence;
}

/**
 * Attributes retained public view output changes to known retained positional
 * consumers. Reuses `compareMigrationViewOutputs` and
 * `compareMigrationViewOutputOrder` for projection/source validation and
 * underlying source evidence. Verifies each binding against `before` before
 * reporting a regression. Performs no SQL parsing, database access, or I/O.
 */
export function compareMigrationViewPositionalConsumers(
  input: MigrationViewPositionalConsumersInput,
): MigrationViewPositionalConsumersResult {
  if (!isPlainRecord(input)) throw new Error('invalid input');

  const projectionInput: MigrationViewOutputDeltaInput = {
    before: input.before,
    after: input.after,
    sources: input.sources,
  };
  const deltaResult = compareMigrationViewOutputs(projectionInput);
  const orderResult = compareMigrationViewOutputOrder(projectionInput);
  const consumers = validateConsumers(input.consumers);

  const beforeByView = indexInventoryByOrdinal(input.before);
  const afterByView = indexInventoryByOrdinal(input.after);
  const viewEvidence = collectViewEvidence(deltaResult.diagnostics, orderResult.diagnostics);

  const diagnostics: PositionalConsumerRegressionDiagnostic[] = [];
  const staleBindings: StalePositionalBinding[] = [];

  for (const consumer of consumers) {
    if (!consumer.retained) continue;

    const id = viewKey(consumer.view);
    const previousColumns = beforeByView.get(id);
    if (!previousColumns) {
      for (const binding of consumer.bindings) {
        staleBindings.push({
          consumerId: consumer.id,
          view: { schema: consumer.view.schema, view: consumer.view.view },
          ordinal: binding.ordinal,
          expectedName: binding.expectedName,
          expectedType: binding.expectedType,
          reason: 'view-not-in-before',
          actualPrevious: null,
        });
      }
      continue;
    }

    const nextColumns = afterByView.get(id);
    if (!nextColumns) continue;

    const affectedBindings: PositionalConsumerFieldRegression[] = [];

    for (const binding of consumer.bindings) {
      const previousColumn = previousColumns.get(binding.ordinal);
      if (!previousColumn) {
        staleBindings.push({
          consumerId: consumer.id,
          view: { schema: consumer.view.schema, view: consumer.view.view },
          ordinal: binding.ordinal,
          expectedName: binding.expectedName,
          expectedType: binding.expectedType,
          reason: 'ordinal-not-in-before',
          actualPrevious: null,
        });
        continue;
      }

      if (
        previousColumn.name !== binding.expectedName ||
        previousColumn.type !== binding.expectedType
      ) {
        staleBindings.push({
          consumerId: consumer.id,
          view: { schema: consumer.view.schema, view: consumer.view.view },
          ordinal: binding.ordinal,
          expectedName: binding.expectedName,
          expectedType: binding.expectedType,
          reason: 'projection-mismatch',
          actualPrevious: { ...previousColumn },
        });
        continue;
      }

      const nextColumn = nextColumns.get(binding.ordinal);
      if (!nextColumn) {
        affectedBindings.push({
          ordinal: binding.ordinal,
          expectedName: binding.expectedName,
          expectedType: binding.expectedType,
          reason: 'outside-projection',
          actualName: null,
          actualType: null,
        });
        continue;
      }

      const nameChanged = nextColumn.name !== binding.expectedName;
      const typeChanged = nextColumn.type !== binding.expectedType;

      if (nameChanged && typeChanged) {
        affectedBindings.push({
          ordinal: binding.ordinal,
          expectedName: binding.expectedName,
          expectedType: binding.expectedType,
          reason: 'name-and-type-changed',
          actualName: nextColumn.name,
          actualType: nextColumn.type,
        });
      } else if (nameChanged) {
        affectedBindings.push({
          ordinal: binding.ordinal,
          expectedName: binding.expectedName,
          expectedType: binding.expectedType,
          reason: 'name-changed',
          actualName: nextColumn.name,
          actualType: nextColumn.type,
        });
      } else if (typeChanged) {
        affectedBindings.push({
          ordinal: binding.ordinal,
          expectedName: binding.expectedName,
          expectedType: binding.expectedType,
          reason: 'type-changed',
          actualName: nextColumn.name,
          actualType: nextColumn.type,
        });
      }
    }

    if (affectedBindings.length > 0) {
      const evidence = viewEvidence.get(id);
      if (!evidence) {
        throw new Error('missing underlying view output evidence');
      }
      const underlyingChanges = [...evidence.codes].sort(
        (a, b) => UNDERLYING_CHANGE_ORDER[a] - UNDERLYING_CHANGE_ORDER[b],
      );
      diagnostics.push({
        code: 'positional-consumer-regression',
        consumerId: consumer.id,
        view: { schema: consumer.view.schema, view: consumer.view.view },
        affectedBindings,
        underlyingChanges,
        sources: evidence.sources.map((source) => ({ ...source })),
      });
    }
  }

  diagnostics.sort(
    (a, b) => compareViews(a.view, b.view) || compareStrings(a.consumerId, b.consumerId),
  );
  staleBindings.sort(
    (a, b) =>
      compareViews(a.view, b.view) ||
      compareStrings(a.consumerId, b.consumerId) ||
      a.ordinal - b.ordinal,
  );

  return {
    provenance: { validatorVersion: VERSION, maxEvidenceLevel: 'static_tool' },
    diagnostics,
    staleBindings,
  };
}
