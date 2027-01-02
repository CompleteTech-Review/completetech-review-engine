import {
  correlateRequirementTraceLinks,
  type AuthorizedRequirementTraceTarget,
  type RequirementTraceReference,
  type RequirementTraceScenario,
} from './requirement-trace-links.js';

/** Offline comparison of caller-normalized Gherkin tag conjunctions. */
export const GHERKIN_OUTLINE_TAG_INTERSECTION_VERSION = '1.0.0';
const LIMIT = 10_000;
const MAX_LINE = 1_000_000;
const INVALID = 'Invalid Gherkin outline tag intersection input';

export interface GherkinTagRow {
  readonly id: string;
  readonly line: number;
}
export interface GherkinTagBlock {
  readonly id: string;
  readonly line: number;
  readonly tags: readonly string[];
  readonly references: readonly RequirementTraceReference[];
  readonly rows: readonly GherkinTagRow[];
}
export interface GherkinTagSnapshotOutline {
  readonly id: string;
  readonly path: string;
  readonly line: number;
  readonly name: string;
  readonly featureTags: readonly string[];
  readonly rule?: { readonly id: string; readonly tags: readonly string[] };
  readonly tags: readonly string[];
  readonly references: readonly RequirementTraceReference[];
  readonly blocks: readonly GherkinTagBlock[];
}
export interface GherkinTagSnapshot {
  readonly outlines: readonly GherkinTagSnapshotOutline[];
  /** Caller assertion that parsing, tag scope, and row inventory are complete. */
  readonly complete: boolean;
}
export interface GherkinRequiredTagGroup {
  readonly requirement: RequirementTraceReference;
  /** Tags are a conjunction: every listed tag must be effective on the same row. */
  readonly requiredTags: readonly string[];
}

const text = (v: unknown, max: number): v is string =>
  typeof v === 'string' && v.length > 0 && v.length <= max;
const line = (v: unknown): v is number =>
  Number.isSafeInteger(v) && (v as number) > 0 && (v as number) <= MAX_LINE;
const path = (v: unknown): v is string =>
  text(v, 512) && /^(?!\/)(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9_./-]+$/.test(v);
const tag = (v: unknown): v is string => text(v, 128) && /^@[A-Za-z0-9_.:-]+$/.test(v);
const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const refKey = (r: RequirementTraceReference) => JSON.stringify([r.kind, r.identifier]);

function validateReference(value: unknown): RequirementTraceReference {
  if (!value || typeof value !== 'object') throw new Error(INVALID);
  const ref = value as Partial<RequirementTraceReference>;
  if (
    (ref.kind !== 'issue' && ref.kind !== 'project_requirement') ||
    !text(ref.identifier, 256) ||
    !/^[A-Za-z0-9][A-Za-z0-9_.:/#-]*$/.test(ref.identifier) ||
    !ref.identifier.includes('/')
  )
    throw new Error(INVALID);
  return { kind: ref.kind, identifier: ref.identifier };
}

function validateSnapshot(snapshot: GherkinTagSnapshot) {
  if (
    !snapshot ||
    !Array.isArray(snapshot.outlines) ||
    snapshot.outlines.length > LIMIT ||
    typeof snapshot.complete !== 'boolean'
  )
    throw new Error(INVALID);
  const outlines = new Map<
    string,
    {
      outline: GherkinTagSnapshotOutline;
      rows: Map<
        string,
        {
          block: GherkinTagBlock;
          row: GherkinTagRow;
          effective: Set<string>;
          refs: RequirementTraceReference[];
        }
      >;
    }
  >();
  const outlineIds = new Set<string>();
  let count = 0;
  for (const outline of snapshot.outlines) {
    if (
      !outline ||
      !text(outline.id, 128) ||
      outlineIds.has(outline.id) ||
      !path(outline.path) ||
      !line(outline.line) ||
      !text(outline.name, 256) ||
      (outline.rule !== undefined &&
        (!text(outline.rule.id, 128) || !Array.isArray(outline.rule.tags))) ||
      !Array.isArray(outline.blocks)
    )
      throw new Error(INVALID);
    outlineIds.add(outline.id);
    const validateTags = (tags: readonly string[]) => {
      if (!Array.isArray(tags) || tags.length > LIMIT || tags.some((t) => !tag(t)))
        throw new Error(INVALID);
      return new Set(tags);
    };
    const featureTags = validateTags(outline.featureTags);
    const ruleTags = outline.rule ? validateTags(outline.rule.tags) : new Set<string>();
    const outlineTags = validateTags(outline.tags);
    const outlineRefs = (refs: readonly RequirementTraceReference[]) => {
      if (!Array.isArray(refs)) throw new Error(INVALID);
      count += refs.length;
      if (count > LIMIT) throw new Error(INVALID);
      return refs.map(validateReference);
    };
    const baseTags = new Set([...featureTags, ...ruleTags, ...outlineTags]);
    const baseRefs = outlineRefs(outline.references);
    const blocks = new Map<string, GherkinTagBlock>();
    const rows = new Map<
      string,
      {
        block: GherkinTagBlock;
        row: GherkinTagRow;
        effective: Set<string>;
        refs: RequirementTraceReference[];
      }
    >();
    for (const block of outline.blocks) {
      if (
        !block ||
        !text(block.id, 128) ||
        blocks.has(block.id) ||
        !line(block.line) ||
        !Array.isArray(block.rows)
      )
        throw new Error(INVALID);
      const blockTags = validateTags(block.tags);
      const refs = [...baseRefs, ...outlineRefs(block.references)];
      blocks.set(block.id, block);
      count += block.rows.length;
      if (count > LIMIT) throw new Error(INVALID);
      for (const row of block.rows) {
        if (!row || !text(row.id, 128) || !line(row.line) || rows.has(row.id))
          throw new Error(INVALID);
        rows.set(row.id, { block, row, effective: new Set([...baseTags, ...blockTags]), refs });
      }
    }
    outlines.set(outline.id, { outline, rows });
  }
  return outlines;
}

/**
 * Reports only retained rows that lose a supplied tag conjunction while every
 * member tag remains somewhere in that outline's effective tag inventory.
 */
export function detectGherkinOutlineTagIntersectionLoss(input: {
  readonly before: GherkinTagSnapshot;
  readonly after: GherkinTagSnapshot;
  readonly tagGroups: readonly GherkinRequiredTagGroup[];
  readonly linkedTargets: readonly AuthorizedRequirementTraceTarget[];
  readonly inventoryComplete: boolean;
}) {
  if (
    !input ||
    !Array.isArray(input.tagGroups) ||
    input.tagGroups.length > LIMIT ||
    !Array.isArray(input.linkedTargets) ||
    input.linkedTargets.length > LIMIT ||
    typeof input.inventoryComplete !== 'boolean'
  )
    throw new Error(INVALID);
  const groups: { requirement: RequirementTraceReference; tags: string[] }[] = [];
  for (const group of input.tagGroups) {
    if (
      !group ||
      !Array.isArray(group.requiredTags) ||
      group.requiredTags.length < 2 ||
      group.requiredTags.length > 64
    )
      throw new Error(INVALID);
    const requirement = validateReference(group.requirement);
    if (
      group.requiredTags.some((t: unknown) => !tag(t)) ||
      new Set(group.requiredTags).size !== group.requiredTags.length
    )
      throw new Error(INVALID);
    groups.push({ requirement, tags: [...group.requiredTags].sort(cmp) });
  }
  const before = validateSnapshot(input.before);
  const after = validateSnapshot(input.after);
  const base = { version: GHERKIN_OUTLINE_TAG_INTERSECTION_VERSION };
  if (!input.before.complete || !input.after.complete)
    return {
      ...base,
      status: 'inconclusive' as const,
      reason: 'incomplete_parse' as const,
      losses: [],
      correlation: correlateRequirementTraceLinks({
        scenarios: [],
        linkedTargets: input.linkedTargets,
        inventoryComplete: false,
      }),
    };

  const traceRows: RequirementTraceScenario[] = [];
  for (const { outline, rows } of after.values())
    for (const { row, refs } of rows.values())
      traceRows.push({ path: outline.path, line: row.line, name: outline.name, references: refs });
  const correlation = correlateRequirementTraceLinks({
    scenarios: traceRows,
    linkedTargets: input.linkedTargets,
    inventoryComplete: input.inventoryComplete,
  });
  const resolved = new Set(correlation.resolved.map(refKey));
  const losses: {
    outlineId: string;
    path: string;
    rowId: string;
    requirement: RequirementTraceReference;
    requiredTags: string[];
    before: { blockId: string; line: number };
    after: { blockId: string; line: number };
    evidenceLevel: 'model_inferred';
  }[] = [];
  for (const [outlineId, prior] of before) {
    const current = after.get(outlineId);
    if (!current) continue;
    const extant = new Set<string>([
      ...current.outline.featureTags,
      ...(current.outline.rule?.tags ?? []),
      ...current.outline.tags,
    ]);
    for (const row of current.rows.values()) for (const t of row.effective) extant.add(t);
    for (const block of current.outline.blocks) for (const t of block.tags) extant.add(t);
    for (const [rowId, oldRow] of prior.rows) {
      const newRow = current.rows.get(rowId);
      if (!newRow) continue;
      for (const group of groups) {
        const key = refKey(group.requirement);
        if (
          !resolved.has(key) ||
          !oldRow.refs.some((r) => refKey(r) === key) ||
          !newRow.refs.some((r) => refKey(r) === key)
        )
          continue;
        if (
          !group.tags.every((t) => oldRow.effective.has(t)) ||
          group.tags.every((t) => newRow.effective.has(t)) ||
          group.tags.some((t) => !extant.has(t))
        )
          continue;
        losses.push({
          outlineId,
          path: current.outline.path,
          rowId,
          requirement: group.requirement,
          requiredTags: group.tags,
          before: { blockId: oldRow.block.id, line: oldRow.row.line },
          after: { blockId: newRow.block.id, line: newRow.row.line },
          evidenceLevel: 'model_inferred',
        });
      }
    }
  }
  losses.sort(
    (a, b) =>
      cmp(a.path, b.path) ||
      cmp(a.outlineId, b.outlineId) ||
      a.after.line - b.after.line ||
      cmp(a.rowId, b.rowId) ||
      cmp(refKey(a.requirement), refKey(b.requirement)),
  );
  return { ...base, status: 'complete' as const, losses, correlation };
}
