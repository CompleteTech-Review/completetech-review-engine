/** Offline relative-order comparison of caller-normalized ordered enum inventories. */
export type EnumOrderingSemantics = 'ordered' | 'unknown';

export interface EnumOrderIdentity {
  readonly schema: string;
  readonly type: string;
}

export interface EnumOrderDefinition extends EnumOrderIdentity {
  readonly ordering: EnumOrderingSemantics;
  readonly labels: readonly string[];
}

export interface MigrationEnumOrderSource {
  readonly path: string;
  readonly line: number;
}

export interface MigrationEnumOrderInventory {
  readonly complete: boolean;
  readonly enums: readonly EnumOrderDefinition[];
}

export interface MigrationEnumOrderInput {
  readonly before: MigrationEnumOrderInventory;
  readonly after: MigrationEnumOrderInventory;
  readonly sources: readonly MigrationEnumOrderSource[];
}

export interface EnumOrderWitnessPair {
  /** Label that appeared earlier in `before` and later in `after`. */
  readonly first: string;
  /** Label that appeared later in `before` and earlier in `after`. */
  readonly second: string;
}

export interface MigrationEnumOrderDiagnostic {
  readonly code: 'reordered-enum-labels';
  readonly enum: EnumOrderIdentity;
  readonly witness: EnumOrderWitnessPair;
  readonly sources: readonly MigrationEnumOrderSource[];
}

export interface MigrationEnumOrderResult {
  readonly provenance: {
    readonly validatorVersion: typeof VERSION;
    readonly maxEvidenceLevel: 'static_tool';
  };
  readonly diagnostics: readonly MigrationEnumOrderDiagnostic[];
}

const LIMIT = 10000;
const MAX_PART_LENGTH = 256;
const MAX_SOURCES = 100;
const MAX_SOURCE_PATH_LENGTH = 512;
const VERSION = '1.0.0';

function part(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    !!value.trim() &&
    value.length <= MAX_PART_LENGTH &&
    ![...value].some((character) => {
      const code = character.charCodeAt(0);
      return code < 32 || code === 127;
    })
  );
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function identity(value: EnumOrderIdentity): EnumOrderIdentity {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    !part(value.schema) ||
    !part(value.type)
  ) {
    throw new Error('invalid identity');
  }
  return { schema: value.schema, type: value.type };
}

function key(value: EnumOrderIdentity): string {
  return JSON.stringify([value.schema, value.type]);
}

function normalizeSources(
  inputSources: MigrationEnumOrderInput['sources'],
): readonly MigrationEnumOrderSource[] {
  if (
    !Array.isArray(inputSources) ||
    inputSources.length === 0 ||
    inputSources.length > MAX_SOURCES
  ) {
    throw new Error('invalid input');
  }
  const sources = Array.from(inputSources, (source: MigrationEnumOrderSource) => {
    if (
      !source ||
      typeof source.path !== 'string' ||
      source.path.length > MAX_SOURCE_PATH_LENGTH ||
      !/^[A-Za-z0-9_./-]+$/.test(source.path) ||
      source.path.split('/').some((segment) => !segment || segment === '.' || segment === '..') ||
      !Number.isSafeInteger(source.line) ||
      source.line < 1
    ) {
      throw new Error('invalid source');
    }
    return { path: source.path, line: source.line };
  }).sort((a, b) => compareText(a.path, b.path) || a.line - b.line);

  for (let i = 1; i < sources.length; i++) {
    if (sources[i]!.path === sources[i - 1]!.path && sources[i]!.line === sources[i - 1]!.line) {
      throw new Error('invalid source');
    }
  }
  return sources;
}

interface IndexedEnum {
  readonly id: EnumOrderIdentity;
  readonly labels: readonly string[];
  readonly positions: ReadonlyMap<string, number>;
}

function inventory(value: MigrationEnumOrderInventory): Map<string, IndexedEnum> {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.enums) ||
    value.enums.length > LIMIT
  ) {
    throw new Error('invalid inventory');
  }
  if (!value.complete) throw new Error('incomplete inventory');

  const result = new Map<string, IndexedEnum>();
  let labelCount = 0;

  for (const entry of value.enums) {
    const id = identity(entry);
    if (entry.ordering === 'unknown') {
      throw new Error('unknown ordering semantics');
    }
    if (entry.ordering !== 'ordered') {
      throw new Error('invalid inventory');
    }
    if (!Array.isArray(entry.labels) || (labelCount += entry.labels.length) > LIMIT) {
      throw new Error('invalid inventory');
    }

    const positions = new Map<string, number>();
    const labels: string[] = [];
    for (let index = 0; index < entry.labels.length; index++) {
      const label = entry.labels[index];
      if (!part(label) || positions.has(label)) {
        throw new Error('invalid inventory');
      }
      positions.set(label, index);
      labels.push(label);
    }

    const enumKey = key(id);
    if (result.has(enumKey)) {
      throw new Error('invalid inventory');
    }
    result.set(enumKey, { id, labels, positions });
  }

  return result;
}

function findOrderWitness(
  beforePositions: ReadonlyMap<string, number>,
  afterLabels: readonly string[],
): EnumOrderWitnessPair | undefined {
  let maxBeforeIndex = -1;
  let maxLabel: string | undefined;

  for (const label of afterLabels) {
    const beforeIndex = beforePositions.get(label);
    if (beforeIndex === undefined) continue;

    if (beforeIndex < maxBeforeIndex && maxLabel !== undefined) {
      return { first: label, second: maxLabel };
    }
    maxBeforeIndex = beforeIndex;
    maxLabel = label;
  }

  return undefined;
}

/**
 * Compares the explicit relative order of surviving labels on retained enum types.
 *
 * Source references, inventory completeness, normalization, and ordering semantics
 * must be established by the caller.
 */
export function compareMigrationEnumOrder(
  input: MigrationEnumOrderInput,
): MigrationEnumOrderResult {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('invalid input');
  }
  const sources = normalizeSources(input.sources);
  const before = inventory(input.before);
  const after = inventory(input.after);

  const diagnostics: MigrationEnumOrderDiagnostic[] = [];
  const entries = [...before.values()].sort(
    (a, b) => compareText(a.id.schema, b.id.schema) || compareText(a.id.type, b.id.type),
  );

  for (const previous of entries) {
    const next = after.get(key(previous.id));
    if (!next) continue;

    const witness = findOrderWitness(previous.positions, next.labels);
    if (witness) {
      diagnostics.push({
        code: 'reordered-enum-labels',
        enum: previous.id,
        witness,
        sources,
      });
    }
  }

  return {
    provenance: { validatorVersion: VERSION, maxEvidenceLevel: 'static_tool' },
    diagnostics,
  };
}
