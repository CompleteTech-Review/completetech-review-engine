/** Offline comparison of caller-normalized complete enum inventories. */
export interface EnumIdentity {
  readonly schema: string;
  readonly type: string;
}
export interface EnumDefinition extends EnumIdentity {
  readonly labels: readonly string[];
}
export interface MigrationSource {
  readonly path: string;
  readonly line: number;
}
export interface MigrationEnumInput {
  readonly before: { readonly complete: boolean; readonly enums: readonly EnumDefinition[] };
  readonly after: { readonly complete: boolean; readonly enums: readonly EnumDefinition[] };
  readonly sources: readonly MigrationSource[];
}
export interface MigrationEnumDiagnostic {
  readonly code: 'removed-enum-label';
  readonly enum: EnumIdentity;
  readonly label: string;
  readonly sources: readonly MigrationSource[];
}

const LIMIT = 10000;
const VERSION = '1.0.0';

function part(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    !!value.trim() &&
    value.length <= 256 &&
    ![...value].some((character) => {
      const code = character.charCodeAt(0);
      return code < 32 || code === 127;
    })
  );
}

function identity(value: EnumIdentity): EnumIdentity {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    !part(value.schema) ||
    !part(value.type)
  )
    throw new Error('invalid identity');
  return { schema: value.schema, type: value.type };
}

function key(value: EnumIdentity): string {
  return JSON.stringify([value.schema, value.type]);
}

function inventory(
  value: MigrationEnumInput['before'],
): Map<string, { id: EnumIdentity; labels: Set<string> }> {
  if (
    !value ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.enums) ||
    value.enums.length > LIMIT
  )
    throw new Error('invalid inventory');
  if (!value.complete) throw new Error('incomplete inventory');
  const result = new Map<string, { id: EnumIdentity; labels: Set<string> }>();
  let labelCount = 0;
  for (const entry of value.enums) {
    const id = identity(entry);
    if (!Array.isArray(entry.labels) || (labelCount += entry.labels.length) > LIMIT)
      throw new Error('invalid inventory');
    const labels = new Set<string>();
    for (const label of entry.labels) {
      if (!part(label) || labels.has(label)) throw new Error('invalid inventory');
      labels.add(label);
    }
    const enumKey = key(id);
    if (result.has(enumKey)) throw new Error('invalid inventory');
    result.set(enumKey, { id, labels });
  }
  return result;
}

/** Source references and inventory completeness must be established by the caller. */
export function compareMigrationEnumLabels(input: MigrationEnumInput): {
  readonly provenance: {
    readonly validatorVersion: typeof VERSION;
    readonly maxEvidenceLevel: 'static_tool';
  };
  readonly diagnostics: readonly MigrationEnumDiagnostic[];
} {
  if (
    !input ||
    !Array.isArray(input.sources) ||
    input.sources.length === 0 ||
    input.sources.length > 100
  )
    throw new Error('invalid input');
  const sources = Array.from(input.sources, (source: MigrationSource) => {
    if (
      !source ||
      typeof source.path !== 'string' ||
      source.path.length > 512 ||
      !/^[A-Za-z0-9_./-]+$/.test(source.path) ||
      source.path.split('/').some((part) => !part || part === '.' || part === '..') ||
      !Number.isSafeInteger(source.line) ||
      source.line < 1
    )
      throw new Error('invalid source');
    return { path: source.path, line: source.line };
  }).sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : a.line - b.line));
  for (let i = 1; i < sources.length; i++) {
    if (sources[i]!.path === sources[i - 1]!.path && sources[i]!.line === sources[i - 1]!.line)
      throw new Error('invalid source');
  }
  const before = inventory(input.before);
  const after = inventory(input.after);
  const diagnostics: MigrationEnumDiagnostic[] = [];
  for (const [enumKey, previous] of [...before].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    const next = after.get(enumKey);
    if (!next) continue;
    for (const label of [...previous.labels].sort()) {
      if (!next.labels.has(label))
        diagnostics.push({ code: 'removed-enum-label', enum: previous.id, label, sources });
    }
  }
  return {
    provenance: { validatorVersion: VERSION, maxEvidenceLevel: 'static_tool' },
    diagnostics,
  };
}
