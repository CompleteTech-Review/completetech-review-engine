/** Compare caller-resolved view output names without parsing SQL. */

export interface ViewOutputProjection {
  readonly schema: string;
  readonly view: string;
  /** Stable identity supplied by the projection resolver. */
  readonly position: number;
  /** Final caller-resolved exposed name. Names are compared exactly. */
  readonly outputName: string;
  /** Caller-resolved originating relation and column. */
  readonly source: { readonly schema: string; readonly relation: string; readonly column: string };
}

export interface ViewOutputInventory {
  readonly complete: boolean;
  readonly projections: readonly ViewOutputProjection[];
}

export interface MigrationViewOutputCollisionsInput {
  readonly before: ViewOutputInventory;
  readonly after: ViewOutputInventory;
}

export interface MigrationViewOutputCollisionDiagnostic {
  readonly code: 'duplicated-view-output-name';
  readonly view: { readonly schema: string; readonly view: string };
  readonly outputName: string;
  readonly position: number;
  readonly source: ViewOutputProjection['source'];
  readonly collidingPositions: readonly number[];
  readonly evidenceLevel: 'static_tool';
}

export interface MigrationViewOutputCollisionsResult {
  readonly provenance: {
    readonly validatorVersion: '1.0.0';
    readonly maxEvidenceLevel?: 'static_tool';
  };
  readonly diagnostics: readonly MigrationViewOutputCollisionDiagnostic[];
  readonly uncertainties: readonly {
    readonly code: 'incomplete-inventory';
    readonly side: 'before' | 'after' | 'both';
  }[];
}

const LIMIT = 10000;
const VERSION = '1.0.0' as const;

function validText(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    !!value.trim() &&
    value.length <= 256 &&
    ![...value].some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127)
  );
}
function key(...parts: readonly (string | number)[]): string {
  return JSON.stringify(parts);
}
function sourceKey(p: ViewOutputProjection): string {
  return key(p.source.schema, p.source.relation, p.source.column);
}
function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function readInventory(value: ViewOutputInventory): ViewOutputProjection[] {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.projections) ||
    value.projections.length > LIMIT
  )
    throw new Error('invalid projection inventory');
  const seen = new Set<string>();
  return value.projections.map((item) => {
    if (
      !item ||
      typeof item !== 'object' ||
      Array.isArray(item) ||
      !validText(item.schema) ||
      !validText(item.view) ||
      !Number.isSafeInteger(item.position) ||
      item.position < 0 ||
      !validText(item.outputName) ||
      !item.source ||
      typeof item.source !== 'object' ||
      Array.isArray(item.source) ||
      !validText(item.source.schema) ||
      !validText(item.source.relation) ||
      !validText(item.source.column)
    ) {
      throw new Error('invalid projection');
    }
    const normalized = {
      schema: item.schema,
      view: item.view,
      position: item.position,
      outputName: item.outputName,
      source: {
        schema: item.source.schema,
        relation: item.source.relation,
        column: item.source.column,
      },
    };
    const positionKey = key(normalized.schema, normalized.view, normalized.position);
    if (seen.has(positionKey)) throw new Error('duplicate projection position');
    seen.add(positionKey);
    return normalized;
  });
}

/** Reports positions newly involved in duplicate final output names. */
export function compareMigrationViewOutputCollisions(
  input: MigrationViewOutputCollisionsInput,
): MigrationViewOutputCollisionsResult {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('invalid input');
  const before = readInventory(input.before);
  const after = readInventory(input.after);
  const beforeGroups = new Map<string, Set<string>>();
  for (const p of before) {
    const group = key(p.schema, p.view, p.outputName);
    const members = beforeGroups.get(group) ?? new Set<string>();
    members.add(sourceKey(p));
    beforeGroups.set(group, members);
  }
  const afterGroups = new Map<string, ViewOutputProjection[]>();
  for (const p of after) {
    const group = key(p.schema, p.view, p.outputName);
    const members = afterGroups.get(group) ?? [];
    members.push(p);
    afterGroups.set(group, members);
  }
  const diagnostics: MigrationViewOutputCollisionDiagnostic[] = [];
  for (const members of afterGroups.values()) {
    if (members.length < 2) continue;
    const first = members[0]!;
    const old =
      beforeGroups.get(key(first.schema, first.view, first.outputName)) ?? new Set<string>();
    const newlyInvolved = members.filter((p) => !old.has(sourceKey(p)));
    if (!newlyInvolved.length) continue;
    const positions = members.map((p) => p.position).sort((a, b) => a - b);
    for (const p of newlyInvolved)
      diagnostics.push({
        code: 'duplicated-view-output-name',
        view: { schema: p.schema, view: p.view },
        outputName: p.outputName,
        position: p.position,
        source: { ...p.source },
        collidingPositions: positions,
        evidenceLevel: 'static_tool',
      });
  }
  diagnostics.sort(
    (a, b) =>
      compareText(a.view.schema, b.view.schema) ||
      compareText(a.view.view, b.view.view) ||
      compareText(a.outputName, b.outputName) ||
      a.position - b.position,
  );
  const incompleteBefore = !input.before.complete;
  const incompleteAfter = !input.after.complete;
  const side: 'before' | 'after' | 'both' =
    incompleteBefore && incompleteAfter ? 'both' : incompleteBefore ? 'before' : 'after';
  const uncertainties =
    incompleteBefore || incompleteAfter ? [{ code: 'incomplete-inventory' as const, side }] : [];
  return {
    provenance: {
      validatorVersion: VERSION,
      ...(!uncertainties.length ? { maxEvidenceLevel: 'static_tool' as const } : {}),
    },
    diagnostics,
    uncertainties,
  };
}
