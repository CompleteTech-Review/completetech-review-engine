/** Compare caller-normalized dbt source defaults and table overrides without running dbt. */
export const DBT_SOURCE_FRESHNESS_DISABLEMENT_VERSION = '1.0.0';
const SOURCE_LIMIT = 5000;
const TABLE_LIMIT = 5000;
const ID_LIMIT = 512;
const NAME = /^[A-Za-z0-9_][A-Za-z0-9_-]*$/;

/** Only 'omitted' permits inheritance. 'resolved' means a known active check at this scope. */
export type DbtFreshnessDeclaration = 'omitted' | 'disabled' | 'resolved' | 'unknown';

export interface DbtFreshnessSource {
  readonly package_name: string;
  readonly source_name: string;
  readonly freshness?: DbtFreshnessDeclaration;
  readonly tables: readonly {
    readonly unique_id: string;
    readonly freshness?: DbtFreshnessDeclaration;
  }[];
}

interface Inventory {
  readonly sources: readonly DbtFreshnessSource[];
}

interface Provenance {
  readonly source: DbtFreshnessDeclaration;
  readonly table: DbtFreshnessDeclaration;
  readonly scope: 'source' | 'table';
}

export interface DbtFreshnessDisablementFinding {
  readonly code: 'source-default-removed' | 'table-override-disabled' | 'table-check-removed';
  readonly source_id: string;
  readonly base: Provenance;
  readonly head: Provenance;
  readonly evidenceLevel: 'model_inferred';
}

export interface DbtFreshnessDisablementDiagnostic {
  readonly code: 'unavailable-effective-freshness';
  readonly source_id: string;
  readonly side: 'base' | 'head';
  readonly scope: 'source' | 'table';
  readonly evidenceLevel: 'model_inferred';
}

const invalid = () => new Error('invalid dbt source freshness disablement input');
const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const validName = (value: unknown): value is string =>
  typeof value === 'string' && value.length <= ID_LIMIT && NAME.test(value);

function declaration(value: unknown): DbtFreshnessDeclaration {
  if (value === undefined) return 'unknown';
  if (value === 'omitted' || value === 'disabled' || value === 'resolved' || value === 'unknown')
    return value;
  throw invalid();
}

function index(inventory: unknown): Map<string, Provenance> {
  if (
    !record(inventory) ||
    !Array.isArray(inventory.sources) ||
    inventory.sources.length > SOURCE_LIMIT
  )
    throw invalid();

  const groups = new Set<string>();
  const result = new Map<string, Provenance>();
  for (const group of inventory.sources) {
    if (!record(group)) throw invalid();
    const { package_name, source_name, tables } = group;
    if (
      !validName(package_name) ||
      !validName(source_name) ||
      !Array.isArray(tables) ||
      tables.length > TABLE_LIMIT - result.size
    )
      throw invalid();

    const prefix = `source.${package_name}.${source_name}.`;
    if (prefix.length >= ID_LIMIT || groups.has(prefix)) throw invalid();
    groups.add(prefix);
    const source = declaration(group.freshness);
    for (const row of tables) {
      if (!record(row)) throw invalid();
      const id = row.unique_id;
      if (
        typeof id !== 'string' ||
        id.length > ID_LIMIT ||
        !id.startsWith(prefix) ||
        !validName(id.slice(prefix.length)) ||
        result.has(id)
      )
        throw invalid();
      const table = declaration(row.freshness);
      result.set(id, { source, table, scope: table === 'omitted' ? 'source' : 'table' });
    }
  }
  return result;
}

/** Only a known active to known inactive transition on a retained table is reportable. */
export function compareDbtSourceFreshnessDisablement(input: {
  readonly base: Inventory;
  readonly head: Inventory;
}): {
  readonly validatorVersion: typeof DBT_SOURCE_FRESHNESS_DISABLEMENT_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly findings: readonly DbtFreshnessDisablementFinding[];
  readonly diagnostics: readonly DbtFreshnessDisablementDiagnostic[];
} {
  if (!record(input)) throw invalid();
  const base = index(input.base);
  const head = index(input.head);
  const findings: DbtFreshnessDisablementFinding[] = [];
  const diagnostics: DbtFreshnessDisablementDiagnostic[] = [];
  for (const source_id of [...base.keys()].sort()) {
    const after = head.get(source_id);
    if (!after) continue;
    const before = base.get(source_id)!;
    for (const [side, entry] of [
      ['base', before],
      ['head', after],
    ] as const) {
      if (entry[entry.scope] === 'unknown') {
        diagnostics.push({
          code: 'unavailable-effective-freshness',
          source_id,
          side,
          scope: entry.scope,
          evidenceLevel: 'model_inferred',
        });
      }
    }
    const current = after[after.scope];
    if (before[before.scope] !== 'resolved' || (current !== 'omitted' && current !== 'disabled'))
      continue;
    const code =
      after.table === 'disabled'
        ? 'table-override-disabled'
        : before.scope === 'source'
          ? 'source-default-removed'
          : 'table-check-removed';
    findings.push({ code, source_id, base: before, head: after, evidenceLevel: 'model_inferred' });
  }
  return {
    validatorVersion: DBT_SOURCE_FRESHNESS_DISABLEMENT_VERSION,
    evidenceLevel: 'model_inferred',
    findings,
    diagnostics,
  };
}
