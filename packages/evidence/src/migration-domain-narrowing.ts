/** Offline comparison of caller-normalized schema-qualified domain inventories and bindings. */
import type { MigrationSource } from './migration-column-delta.js';

export interface MigrationDomainIdentity {
  readonly schema: string;
  readonly name: string;
}
export interface MigrationDomainColumnIdentity {
  readonly schema: string;
  readonly table: string;
  readonly column: string;
}
export type SupportedDomainShape =
  | {
      readonly kind: 'character';
      readonly family: string;
      readonly length: number;
      readonly unit: string;
    }
  | { readonly kind: 'decimal'; readonly precision: number; readonly scale: number };
export interface MigrationDomainDefinition extends MigrationDomainIdentity {
  readonly shape: SupportedDomainShape;
  readonly source: MigrationSource;
}
export interface MigrationDomainBinding extends MigrationDomainColumnIdentity {
  readonly domainSchema: string;
  readonly domainName: string;
  readonly source: MigrationSource;
}
export interface MigrationDomainSnapshot {
  readonly complete: boolean;
  readonly domains: readonly MigrationDomainDefinition[];
  readonly bindings: readonly MigrationDomainBinding[];
}
export interface MigrationDomainNarrowingInput {
  readonly before: MigrationDomainSnapshot;
  readonly after: MigrationDomainSnapshot;
}
export type MigrationDomainNarrowingDiagnostic =
  | {
      readonly code: 'reduced-domain-character-capacity';
      readonly domain: MigrationDomainIdentity;
      readonly column: MigrationDomainColumnIdentity;
      readonly before: { readonly length: number; readonly unit: string };
      readonly after: { readonly length: number; readonly unit: string };
      readonly domainSources: readonly [MigrationSource, MigrationSource];
      readonly columnSources: readonly [MigrationSource, MigrationSource];
    }
  | {
      readonly code: 'reduced-domain-decimal-integral-capacity' | 'reduced-domain-decimal-scale';
      readonly domain: MigrationDomainIdentity;
      readonly column: MigrationDomainColumnIdentity;
      readonly before: {
        readonly precision: number;
        readonly scale: number;
        readonly integralDigits: number;
      };
      readonly after: {
        readonly precision: number;
        readonly scale: number;
        readonly integralDigits: number;
      };
      readonly domainSources: readonly [MigrationSource, MigrationSource];
      readonly columnSources: readonly [MigrationSource, MigrationSource];
    }
  | {
      readonly code: 'domain-reference-unresolved';
      readonly domain: MigrationDomainIdentity;
      readonly column: MigrationDomainColumnIdentity;
      readonly side: 'before' | 'after' | 'both';
      readonly columnSources: readonly MigrationSource[];
    };

const LIMIT = 10000;
const VERSION = '1.0.0';
function text(value: unknown, max = 256): value is string {
  return (
    typeof value === 'string' &&
    !!value.trim() &&
    value.length <= max &&
    ![...value].some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127)
  );
}
function source(value: MigrationSource): MigrationSource {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    !text(value.path, 512) ||
    !/^[A-Za-z0-9_./-]+$/.test(value.path) ||
    value.path.split('/').some((part) => !part || part === '.' || part === '..') ||
    !Number.isSafeInteger(value.line) ||
    value.line < 1
  )
    throw new Error('invalid source');
  return { path: value.path, line: value.line };
}
function domainKey(value: MigrationDomainIdentity): string {
  return JSON.stringify([value.schema, value.name]);
}
function columnKey(value: MigrationDomainColumnIdentity): string {
  return JSON.stringify([value.schema, value.table, value.column]);
}
function domainIdentity(value: MigrationDomainIdentity): MigrationDomainIdentity {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    !text(value.schema) ||
    !text(value.name)
  )
    throw new Error('invalid domain identity');
  return { schema: value.schema, name: value.name };
}
function columnIdentity(value: MigrationDomainColumnIdentity): MigrationDomainColumnIdentity {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    ![value.schema, value.table, value.column].every((part) => text(part))
  )
    throw new Error('invalid column identity');
  return { schema: value.schema, table: value.table, column: value.column };
}
function snapshot(value: MigrationDomainSnapshot) {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.domains) ||
    !Array.isArray(value.bindings) ||
    value.domains.length > LIMIT ||
    value.bindings.length > LIMIT
  )
    throw new Error('invalid inventory');
  if (!value.complete) throw new Error('incomplete inventory');
  const domains = new Map<string, MigrationDomainDefinition>();
  for (const item of value.domains) {
    const id = domainIdentity(item);
    if (
      !item.shape ||
      typeof item.shape !== 'object' ||
      Array.isArray(item.shape) ||
      domains.has(domainKey(id))
    )
      throw new Error('invalid domain inventory');
    let shape: SupportedDomainShape;
    if (
      item.shape.kind === 'character' &&
      text(item.shape.family) &&
      text(item.shape.unit) &&
      Number.isSafeInteger(item.shape.length) &&
      item.shape.length >= 0
    )
      shape = {
        kind: 'character',
        family: item.shape.family,
        length: item.shape.length,
        unit: item.shape.unit,
      };
    else if (
      item.shape.kind === 'decimal' &&
      Number.isSafeInteger(item.shape.precision) &&
      item.shape.precision > 0 &&
      Number.isSafeInteger(item.shape.scale) &&
      item.shape.scale >= 0 &&
      item.shape.scale <= item.shape.precision
    )
      shape = { kind: 'decimal', precision: item.shape.precision, scale: item.shape.scale };
    else
      throw new Error(
        item.shape.kind === 'nested-domain' ? 'unsupported nested domain' : 'invalid domain shape',
      );
    domains.set(domainKey(id), { ...id, shape, source: source(item.source) });
  }
  const bindings = new Map<string, MigrationDomainBinding>();
  for (const item of value.bindings) {
    const id = columnIdentity(item);
    const binding = {
      ...id,
      domainSchema: item.domainSchema,
      domainName: item.domainName,
      source: source(item.source),
    };
    if (!text(binding.domainSchema) || !text(binding.domainName) || bindings.has(columnKey(id)))
      throw new Error('invalid binding');
    bindings.set(columnKey(id), binding);
  }
  return { domains, bindings };
}
function decimalShape(shape: Extract<SupportedDomainShape, { kind: 'decimal' }>) {
  return {
    precision: shape.precision,
    scale: shape.scale,
    integralDigits: shape.precision - shape.scale,
  };
}

/** Reports capacity losses through retained, explicitly bound columns; performs no SQL parsing or I/O. */
export function compareMigrationDomainNarrowing(input: MigrationDomainNarrowingInput) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('invalid input');
  const before = snapshot(input.before);
  const after = snapshot(input.after);
  const diagnostics: MigrationDomainNarrowingDiagnostic[] = [];
  for (const [id, oldBinding] of [...before.bindings].sort(([a], [b]) =>
    a < b ? -1 : a > b ? 1 : 0,
  )) {
    const newBinding = after.bindings.get(id);
    if (
      !newBinding ||
      oldBinding.domainSchema !== newBinding.domainSchema ||
      oldBinding.domainName !== newBinding.domainName
    )
      continue;
    const domain = { schema: oldBinding.domainSchema, name: oldBinding.domainName };
    const domainId = domainKey(domain);
    const oldDef = before.domains.get(domainId);
    const newDef = after.domains.get(domainId);
    const column = columnIdentity(oldBinding);
    if (!oldDef || !newDef) {
      diagnostics.push({
        code: 'domain-reference-unresolved',
        domain,
        column,
        side: !oldDef && !newDef ? 'both' : !oldDef ? 'before' : 'after',
        columnSources: [oldBinding.source, newBinding.source],
      });
      continue;
    }
    if (oldDef.shape.kind !== newDef.shape.kind) continue;
    const domainSources = [oldDef.source, newDef.source] as const;
    const columnSources = [oldBinding.source, newBinding.source] as const;
    if (oldDef.shape.kind === 'character' && newDef.shape.kind === 'character') {
      if (
        oldDef.shape.family === newDef.shape.family &&
        oldDef.shape.unit === newDef.shape.unit &&
        newDef.shape.length < oldDef.shape.length
      )
        diagnostics.push({
          code: 'reduced-domain-character-capacity',
          domain,
          column,
          before: { length: oldDef.shape.length, unit: oldDef.shape.unit },
          after: { length: newDef.shape.length, unit: newDef.shape.unit },
          domainSources,
          columnSources,
        });
    } else if (oldDef.shape.kind === 'decimal' && newDef.shape.kind === 'decimal') {
      const a = decimalShape(oldDef.shape);
      const b = decimalShape(newDef.shape);
      if (b.integralDigits < a.integralDigits)
        diagnostics.push({
          code: 'reduced-domain-decimal-integral-capacity',
          domain,
          column,
          before: a,
          after: b,
          domainSources,
          columnSources,
        });
      if (b.scale < a.scale)
        diagnostics.push({
          code: 'reduced-domain-decimal-scale',
          domain,
          column,
          before: a,
          after: b,
          domainSources,
          columnSources,
        });
    }
  }
  return {
    provenance: { validatorVersion: VERSION, maxEvidenceLevel: 'static_tool' as const },
    diagnostics,
  };
}
