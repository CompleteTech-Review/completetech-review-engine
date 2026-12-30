/** Offline comparison of caller-normalized named CHECK constraint inventories. */
import type { MigrationSource } from './migration-column-delta.js';

export interface CheckConstraintDefinition {
  readonly schema?: string;
  readonly table?: string;
  readonly name?: string;
  /** Opaque caller-computed fingerprint; raw expressions are never accepted. */
  readonly fingerprint?: string;
  readonly normalizationVersion?: string;
}

export interface CheckConstraintInventory {
  readonly complete: boolean;
  readonly constraints: readonly CheckConstraintDefinition[];
}

export interface MigrationCheckConstraintsInput {
  readonly before: CheckConstraintInventory;
  readonly after: CheckConstraintInventory;
  readonly sources: readonly MigrationSource[];
}

export type MigrationCheckConstraintDiagnostic =
  | {
      readonly code:
        | 'check-constraint-added'
        | 'check-constraint-removed'
        | 'check-constraint-expression-changed';
      readonly schema: string;
      readonly table: string;
      readonly name: string;
      readonly sources: readonly MigrationSource[];
    }
  | {
      readonly code: 'check-constraint-inventory-incomplete';
      readonly side: 'before' | 'after' | 'both';
      readonly sources: readonly MigrationSource[];
    }
  | {
      readonly code: 'check-constraint-insufficient-evidence';
      readonly side: 'before' | 'after' | 'both';
      readonly reason:
        | 'missing-fingerprint'
        | 'incompatible-fingerprint-version'
        | 'contradictory-duplicate'
        | 'unresolved-identity';
      readonly schema?: string;
      readonly table?: string;
      readonly name?: string;
      readonly sources: readonly MigrationSource[];
    };

const LIMIT = 10000;
const VERSION = '1.0.0';

function text(value: unknown, max = 256): value is string {
  return (
    typeof value === 'string' &&
    !!value.trim() &&
    value.length <= max &&
    ![...value].some((character) => {
      const code = character.charCodeAt(0);
      return code < 32 || code === 127;
    })
  );
}

function sourcesOf(value: readonly MigrationSource[]): readonly MigrationSource[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > 100)
    throw new Error('invalid sources');
  const sources = Array.from(value, (source) => {
    if (
      !source ||
      !text(source.path, 512) ||
      !/^[A-Za-z0-9_./-]+$/.test(source.path) ||
      source.path.split('/').some((part: string) => !part || part === '.' || part === '..') ||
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
  return sources;
}

type Identity = { schema: string; table: string; name: string };
type Fingerprinted = Identity & { fingerprint: string; normalizationVersion: string };
type Insufficient = Extract<
  MigrationCheckConstraintDiagnostic,
  { code: 'check-constraint-insufficient-evidence' }
>;

function key(value: Identity): string {
  return JSON.stringify([value.schema, value.table, value.name]);
}

function mayBeIdentity(diagnostic: Insufficient, identity: Identity): boolean {
  return (
    (!diagnostic.schema || diagnostic.schema === identity.schema) &&
    (!diagnostic.table || diagnostic.table === identity.table) &&
    (!diagnostic.name || diagnostic.name === identity.name)
  );
}

function inventory(
  value: CheckConstraintInventory,
  side: 'before' | 'after',
  sources: readonly MigrationSource[],
) {
  if (
    !value ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.constraints) ||
    value.constraints.length > LIMIT
  )
    throw new Error('invalid inventory');
  const entries = new Map<string, Fingerprinted>();
  const invalid: Insufficient[] = [];
  const grouped = new Map<string, CheckConstraintDefinition[]>();
  for (const entry of value.constraints) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry))
      throw new Error('invalid constraint');
    const schema = text(entry.schema) ? entry.schema : undefined;
    const table = text(entry.table) ? entry.table : undefined;
    const name = text(entry.name) ? entry.name : undefined;
    const identity = schema && table && name ? { schema, table, name } : undefined;
    const fingerprintValid = text(entry.fingerprint, 1024);
    const versionValid = text(entry.normalizationVersion, 128);
    if (!identity) {
      invalid.push({
        code: 'check-constraint-insufficient-evidence',
        side,
        reason: 'unresolved-identity',
        ...(schema ? { schema } : {}),
        ...(table ? { table } : {}),
        ...(name ? { name } : {}),
        sources,
      });
    } else {
      const id = key(identity);
      const group = grouped.get(id) ?? [];
      group.push(entry);
      grouped.set(id, group);
      if (!fingerprintValid || !versionValid) {
        invalid.push({
          code: 'check-constraint-insufficient-evidence',
          side,
          reason: 'missing-fingerprint',
          ...identity,
          sources,
        });
      } else {
        entries.set(id, {
          ...identity,
          fingerprint: entry.fingerprint!,
          normalizationVersion: entry.normalizationVersion!,
        });
      }
    }
  }
  for (const [id, group] of grouped) {
    const uniquePayloads = new Set(
      group.map((entry) =>
        JSON.stringify([entry.fingerprint ?? null, entry.normalizationVersion ?? null]),
      ),
    );
    if (uniquePayloads.size > 1) {
      entries.delete(id);
      const entry = group[0]!;
      invalid.push({
        code: 'check-constraint-insufficient-evidence',
        side,
        reason: 'contradictory-duplicate',
        schema: entry.schema!,
        table: entry.table!,
        name: entry.name!,
        sources,
      });
    }
  }
  return { entries, invalid };
}

/** Compares opaque caller fingerprints; it does not parse or execute SQL. */
export function compareMigrationCheckConstraints(input: MigrationCheckConstraintsInput): {
  readonly provenance: {
    readonly validatorVersion: typeof VERSION;
    readonly maxEvidenceLevel: 'static_tool';
  };
  readonly diagnostics: readonly MigrationCheckConstraintDiagnostic[];
} {
  if (!input || !Array.isArray(input.sources)) throw new Error('invalid input');
  const sources = sourcesOf(input.sources);
  const before = inventory(input.before, 'before', sources);
  const after = inventory(input.after, 'after', sources);
  const diagnostics: MigrationCheckConstraintDiagnostic[] = [];
  if (!input.before.complete || !input.after.complete) {
    const side =
      !input.before.complete && !input.after.complete
        ? 'both'
        : !input.before.complete
          ? 'before'
          : 'after';
    diagnostics.push({ code: 'check-constraint-inventory-incomplete', side, sources });
  }
  diagnostics.push(
    ...[...before.invalid, ...after.invalid].sort((a, b) => {
      const left = JSON.stringify([a.schema ?? '', a.table ?? '', a.name ?? '', a.side, a.reason]);
      const right = JSON.stringify([b.schema ?? '', b.table ?? '', b.name ?? '', b.side, b.reason]);
      return left < right ? -1 : left > right ? 1 : 0;
    }),
  );
  if (input.before.complete && input.after.complete) {
    const unresolved = [...before.invalid, ...after.invalid].filter(
      (diagnostic) => diagnostic.reason === 'unresolved-identity',
    );
    const ids = [...new Set([...before.entries.keys(), ...after.entries.keys()])].sort();
    for (const id of ids) {
      const prior = before.entries.get(id);
      const next = after.entries.get(id);
      const item = prior ?? next!;
      if (unresolved.some((diagnostic) => mayBeIdentity(diagnostic, item))) continue;
      if (
        before.invalid.some(
          (diagnostic) => diagnostic.schema && key(diagnostic as Identity) === id,
        ) ||
        after.invalid.some((diagnostic) => diagnostic.schema && key(diagnostic as Identity) === id)
      )
        continue;
      if (!prior || !next) {
        diagnostics.push({
          code: prior ? 'check-constraint-removed' : 'check-constraint-added',
          schema: item.schema,
          table: item.table,
          name: item.name,
          sources,
        });
      } else if (prior.normalizationVersion !== next.normalizationVersion) {
        diagnostics.push({
          code: 'check-constraint-insufficient-evidence',
          side: 'both',
          reason: 'incompatible-fingerprint-version',
          schema: prior.schema,
          table: prior.table,
          name: prior.name,
          sources,
        });
      } else if (prior.fingerprint !== next.fingerprint) {
        diagnostics.push({
          code: 'check-constraint-expression-changed',
          schema: prior.schema,
          table: prior.table,
          name: prior.name,
          sources,
        });
      }
    }
  }
  return {
    provenance: { validatorVersion: VERSION, maxEvidenceLevel: 'static_tool' },
    diagnostics,
  };
}
