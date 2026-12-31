import type {
  AuthorizedRequirementTraceTarget,
  RequirementTraceReference,
} from './requirement-trace-links.js';

/** Offline requirement coverage comparison for explicitly selected outline rows. */
export const GHERKIN_OUTLINE_FILTER_COVERAGE_VERSION = '1.0.0';
const LIMIT = 10_000;
const INVALID = 'Invalid Gherkin outline filter coverage input';
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const key = (kind: string, identifier: string) => JSON.stringify([kind, identifier]);
const pathValid = (v: unknown): v is string =>
  typeof v === 'string' &&
  v.length > 0 &&
  v.length <= 512 &&
  /^(?!\/)(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9_./-]+$/.test(v);
const lineValid = (v: unknown): v is number =>
  Number.isSafeInteger(v) && (v as number) > 0 && (v as number) <= 1_000_000;
const text = (v: unknown, max: number): v is string =>
  typeof v === 'string' && v.length > 0 && v.length <= max;

export interface GherkinFilterCoverageRow {
  /** Caller-trusted stable identity across snapshots, unique within a snapshot. */
  readonly id: string;
  readonly path: string;
  readonly outlineLine: number;
  readonly rowLine: number;
  readonly scenario: string;
  /** Null means the parser could not determine the effective tag set. */
  readonly effectiveTags: readonly string[] | null;
  readonly references: readonly RequirementTraceReference[];
}
export interface GherkinFilterCoverageSnapshot {
  readonly rows: readonly GherkinFilterCoverageRow[];
  readonly complete: boolean;
}
export interface GherkinTagMatcher {
  /** Exact normalized tag or a prefix ending in `*`. */
  readonly include: readonly string[];
  /** Exclusions take precedence over every inclusion. */
  readonly exclude: readonly string[];
}

function normalizeTag(value: unknown): string {
  if (!text(value, 128)) throw new Error(INVALID);
  const normalized = value.trim().toLowerCase().replace(/^@/, '');
  if (!/^[a-z0-9_][a-z0-9_.:-]*$/.test(normalized)) throw new Error(INVALID);
  return normalized;
}
function matcher(values: unknown): string[] {
  if (!Array.isArray(values) || values.length > LIMIT) throw new Error(INVALID);
  return [
    ...new Set(
      values.map((v) => {
        if (typeof v !== 'string') throw new Error(INVALID);
        const prefix = v.endsWith('*');
        const tag = normalizeTag(prefix ? v.slice(0, -1) : v);
        return `${tag}${prefix ? '*' : ''}`;
      }),
    ),
  ].sort(compare);
}
function matches(tag: string, patterns: readonly string[]): boolean {
  return patterns.some((pattern) =>
    pattern.endsWith('*') ? tag.startsWith(pattern.slice(0, -1)) : tag === pattern,
  );
}
function selected(
  tags: readonly string[],
  include: readonly string[],
  exclude: readonly string[],
): boolean {
  return (
    !tags.some((tag) => matches(tag, exclude)) &&
    (include.length === 0 || tags.some((tag) => matches(tag, include)))
  );
}
function validateSnapshot(
  snapshot: GherkinFilterCoverageSnapshot,
): Map<string, GherkinFilterCoverageRow> {
  if (
    !snapshot ||
    typeof snapshot !== 'object' ||
    !Array.isArray(snapshot.rows) ||
    snapshot.rows.length > LIMIT ||
    typeof snapshot.complete !== 'boolean'
  )
    throw new Error(INVALID);
  const rows = new Map<string, GherkinFilterCoverageRow>();
  let refs = 0;
  for (const row of snapshot.rows) {
    if (
      !row ||
      typeof row !== 'object' ||
      !text(row.id, 256) ||
      !pathValid(row.path) ||
      !lineValid(row.outlineLine) ||
      !lineValid(row.rowLine) ||
      !text(row.scenario, 256) ||
      rows.has(row.id) ||
      !Array.isArray(row.references) ||
      (row.effectiveTags !== null && !Array.isArray(row.effectiveTags))
    )
      throw new Error(INVALID);
    refs += row.references.length;
    if (refs > LIMIT) throw new Error(INVALID);
    const tags =
      row.effectiveTags === null
        ? null
        : [
            ...new Set(
              (row.effectiveTags as readonly unknown[]).map((tag: unknown) => normalizeTag(tag)),
            ),
          ].sort(compare);
    const seen = new Set<string>();
    const references = row.references
      .map((value: unknown) => {
        const ref = value as Partial<RequirementTraceReference> | null;
        if (
          !ref ||
          (ref.kind !== 'issue' && ref.kind !== 'project_requirement') ||
          !text(ref.identifier, 256) ||
          !/^[A-Za-z0-9][A-Za-z0-9_.:/#-]*$/.test(ref.identifier) ||
          !ref.identifier.includes('/')
        )
          throw new Error(INVALID);
        const k = key(ref.kind, ref.identifier);
        if (seen.has(k)) throw new Error(INVALID);
        seen.add(k);
        return { kind: ref.kind, identifier: ref.identifier };
      })
      .sort((a: RequirementTraceReference, b: RequirementTraceReference) =>
        compare(key(a.kind, a.identifier), key(b.kind, b.identifier)),
      );
    rows.set(row.id, { ...row, effectiveTags: tags, references });
  }
  return rows;
}

/** Compare requirement coverage among rows selected by fixed simple tag sets. */
export function compareGherkinOutlineFilterCoverage(input: {
  readonly before: GherkinFilterCoverageSnapshot;
  readonly after: GherkinFilterCoverageSnapshot;
  readonly matcher: GherkinTagMatcher;
  readonly authorizedTargets: readonly AuthorizedRequirementTraceTarget[];
  readonly inventoryComplete: boolean;
}) {
  if (
    !input ||
    !Array.isArray(input.authorizedTargets) ||
    input.authorizedTargets.length > LIMIT ||
    typeof input.inventoryComplete !== 'boolean' ||
    !input.matcher
  )
    throw new Error(INVALID);
  const include = matcher(input.matcher.include);
  const exclude = matcher(input.matcher.exclude);
  const before = validateSnapshot(input.before);
  const after = validateSnapshot(input.after);
  const targets = new Map<string, AuthorizedRequirementTraceTarget>();
  for (const target of input.authorizedTargets) {
    if (
      !target ||
      (target.kind !== 'issue' && target.kind !== 'project_requirement') ||
      !text(target.identifier, 256) ||
      (target.source !== undefined && !text(target.source, 64))
    )
      throw new Error(INVALID);
    const k = key(target.kind, target.identifier);
    if (targets.has(k)) throw new Error(INVALID);
    targets.set(k, {
      kind: target.kind,
      identifier: target.identifier,
      ...(target.source === undefined ? {} : { source: target.source }),
    });
  }
  const chosen = (rows: Map<string, GherkinFilterCoverageRow>) =>
    [...rows.values()].filter(
      (row) => row.effectiveTags !== null && selected(row.effectiveTags, include, exclude),
    );
  const beforeSelected = chosen(before);
  const afterSelected = chosen(after);
  const affected = new Map<string, GherkinFilterCoverageRow[]>();
  for (const row of beforeSelected)
    for (const ref of row.references) {
      const k = key(ref.kind, ref.identifier);
      const list = affected.get(k) ?? [];
      list.push(row);
      affected.set(k, list);
    }
  const losses = [...affected]
    .flatMap(([k, priorRows]) => {
      if (afterSelected.some((row) => row.references.some((r) => key(r.kind, r.identifier) === k)))
        return [];
      // Unknown effective tags could still make a surviving linked row selected.
      if (
        [...after.values()].some(
          (row) =>
            row.effectiveTags === null &&
            row.references.some((r) => key(r.kind, r.identifier) === k),
        )
      )
        return [];
      const [kind, identifier] = JSON.parse(k) as [
        AuthorizedRequirementTraceTarget['kind'],
        string,
      ];
      const target = targets.get(k);
      const survivingRows = [...after.values()].filter((row) =>
        row.references.some((r) => key(r.kind, r.identifier) === k),
      );
      const deleted = priorRows.filter((row) => !after.has(row.id));
      return [
        {
          kind,
          identifier,
          ...(target?.source === undefined ? {} : { source: target.source }),
          outcome: target
            ? survivingRows.length
              ? ('selection_lost' as const)
              : deleted.length
                ? ('rows_deleted' as const)
                : ('selection_lost' as const)
            : ('unknown_requirement' as const),
          beforeRows: priorRows.map(location).sort(rowOrder),
          afterRows: survivingRows.map(location).sort(rowOrder),
          deletedRows: deleted.map(location).sort(rowOrder),
          changedTags: priorRows
            .filter(
              (row) =>
                after.has(row.id) &&
                JSON.stringify(row.effectiveTags) !==
                  JSON.stringify(after.get(row.id)!.effectiveTags),
            )
            .map((row) => ({
              id: row.id,
              before: row.effectiveTags,
              after: after.get(row.id)!.effectiveTags,
            }))
            .sort((a, b) => compare(a.id, b.id)),
          evidenceLevel: 'model_inferred' as const,
        },
      ];
    })
    .sort((a, b) => compare(a.kind, b.kind) || compare(a.identifier, b.identifier));
  const unknownEffectiveTags = [...after.values()]
    .filter((row) => row.effectiveTags === null)
    .map(location)
    .sort(rowOrder);
  return {
    version: GHERKIN_OUTLINE_FILTER_COVERAGE_VERSION,
    status:
      input.before.complete && input.after.complete && input.inventoryComplete
        ? ('complete' as const)
        : ('inconclusive' as const),
    matcher: { include, exclude },
    selected: { before: beforeSelected.length, after: afterSelected.length },
    losses: input.before.complete && input.after.complete && input.inventoryComplete ? losses : [],
    unknownEffectiveTags,
    evidenceLevel: 'model_inferred' as const,
  };
}
function location(row: GherkinFilterCoverageRow) {
  return {
    id: row.id,
    path: row.path,
    outlineLine: row.outlineLine,
    rowLine: row.rowLine,
    scenario: row.scenario,
  };
}
function rowOrder(a: ReturnType<typeof location>, b: ReturnType<typeof location>) {
  return (
    compare(a.path, b.path) ||
    a.outlineLine - b.outlineLine ||
    a.rowLine - b.rowLine ||
    compare(a.id, b.id)
  );
}
