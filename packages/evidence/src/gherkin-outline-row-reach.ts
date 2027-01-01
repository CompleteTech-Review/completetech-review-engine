import type { RequirementTraceTargetKind } from './requirement-trace-links.js';

/** Static comparison of executable assertion bindings for normalized outline rows. */
export const GHERKIN_OUTLINE_ROW_REACH_VERSION = '1.0.0';

export interface GherkinOutlineRowReachReference {
  readonly kind: RequirementTraceTargetKind;
  readonly identifier: string;
}

export interface GherkinOutlineRowReachStep {
  /** Stable step identity within a normalized expanded row. */
  readonly id: string;
  readonly line: number;
  readonly resolvedKeyword: 'given' | 'when' | 'then' | 'unknown';
}

export interface GherkinOutlineRowReachRow {
  /** Stable expanded row identity, independent of source line and substituted values. */
  readonly id: string;
  readonly path: string;
  readonly line: number;
  readonly name: string;
  /** References directly attached to this expanded row. */
  readonly references: readonly GherkinOutlineRowReachReference[];
  /** Effective inherited outline/Examples references, already normalized by the caller. */
  readonly inheritedReferences?: readonly GherkinOutlineRowReachReference[];
  readonly steps: readonly GherkinOutlineRowReachStep[];
  /** False when extraction for this row is partial. */
  readonly extractionComplete?: boolean;
}

export interface GherkinOutlineRowReachBinding {
  readonly rowId: string;
  readonly stepId: string;
  readonly status: 'bound' | 'undefined' | 'ambiguous';
}

export interface GherkinOutlineRowReachRevision {
  readonly rows: readonly GherkinOutlineRowReachRow[];
  /** Caller-resolved binding result for each row and step; no step definition is invoked. */
  readonly bindings: readonly GherkinOutlineRowReachBinding[];
  readonly bindingsComplete: boolean;
  readonly extractionComplete: boolean;
}

type Finding = {
  readonly rowId: string;
  readonly kind: RequirementTraceTargetKind;
  readonly identifier: string;
  readonly path: string;
  readonly line: number;
  readonly name: string;
  readonly evidenceLevel: 'model_inferred';
};

export interface GherkinOutlineRowReachComparison {
  readonly version: typeof GHERKIN_OUTLINE_ROW_REACH_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly representsTestExecution: false;
  readonly retained: readonly Finding[];
  readonly lost: readonly (Finding & {
    readonly reason: 'undefined_then_binding' | 'ambiguous_then_binding';
  })[];
  readonly removedTrace: readonly Finding[];
  readonly inconclusive: readonly (Finding & {
    readonly reason: 'missing_binding_information' | 'partial_extraction';
  })[];
}

const LIMIT = 10000;
const INVALID = 'Invalid gherkin outline row reach input';
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const refKey = (ref: GherkinOutlineRowReachReference) => JSON.stringify([ref.kind, ref.identifier]);
const validText = (v: unknown, max: number): v is string =>
  typeof v === 'string' && v.length > 0 && v.length <= max;
const validPath = (v: unknown): v is string =>
  validText(v, 512) && /^(?!\/)(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9_./-]+$/.test(v);

function analyze(revision: GherkinOutlineRowReachRevision) {
  if (
    !revision ||
    typeof revision !== 'object' ||
    !Array.isArray(revision.rows) ||
    !Array.isArray(revision.bindings) ||
    revision.rows.length > LIMIT ||
    revision.bindings.length > LIMIT ||
    typeof revision.bindingsComplete !== 'boolean' ||
    typeof revision.extractionComplete !== 'boolean'
  )
    throw new Error(INVALID);
  const rows = new Map<string, GherkinOutlineRowReachRow>();
  const bindings = new Map<string, GherkinOutlineRowReachBinding['status']>();
  let stepCount = 0;
  for (const row of revision.rows) {
    if (
      !row ||
      typeof row !== 'object' ||
      !validText(row.id, 256) ||
      !validPath(row.path) ||
      !Number.isSafeInteger(row.line) ||
      row.line < 1 ||
      !validText(row.name, 256) ||
      !Array.isArray(row.references) ||
      !Array.isArray(row.steps) ||
      (row.inheritedReferences !== undefined && !Array.isArray(row.inheritedReferences)) ||
      (row.extractionComplete !== undefined && typeof row.extractionComplete !== 'boolean') ||
      rows.has(row.id)
    )
      throw new Error(INVALID);
    stepCount += row.steps.length;
    if (stepCount > LIMIT) throw new Error(INVALID);
    const stepIds = new Set<string>();
    for (const step of row.steps) {
      if (
        !step ||
        typeof step !== 'object' ||
        !validText(step.id, 256) ||
        stepIds.has(step.id) ||
        !Number.isSafeInteger(step.line) ||
        step.line < 1 ||
        !['given', 'when', 'then', 'unknown'].includes(step.resolvedKeyword)
      )
        throw new Error(INVALID);
      stepIds.add(step.id);
    }
    for (const ref of [...row.references, ...(row.inheritedReferences ?? [])]) {
      if (
        !ref ||
        typeof ref !== 'object' ||
        !['issue', 'project_requirement'].includes(ref.kind) ||
        !validText(ref.identifier, 256)
      )
        throw new Error(INVALID);
    }
    rows.set(row.id, row);
  }
  for (const binding of revision.bindings) {
    if (
      !binding ||
      typeof binding !== 'object' ||
      !validText(binding.rowId, 256) ||
      !validText(binding.stepId, 256) ||
      !['bound', 'undefined', 'ambiguous'].includes(binding.status)
    )
      throw new Error(INVALID);
    const row = rows.get(binding.rowId);
    if (!row?.steps.some((step) => step.id === binding.stepId)) throw new Error(INVALID);
    const key = JSON.stringify([binding.rowId, binding.stepId]);
    if (bindings.has(key)) throw new Error(INVALID);
    bindings.set(key, binding.status);
  }
  return { rows, bindings };
}

/** Compare stable requirement/row identities using explicit caller supplied binding results. */
export function compareGherkinOutlineRowReach(input: {
  readonly previous: GherkinOutlineRowReachRevision;
  readonly head: GherkinOutlineRowReachRevision;
}): GherkinOutlineRowReachComparison {
  if (!input || typeof input !== 'object') throw new Error(INVALID);
  const previous = analyze(input.previous);
  const head = analyze(input.head);
  const retained: Finding[] = [];
  const lost: GherkinOutlineRowReachComparison['lost'][number][] = [];
  const removedTrace: Finding[] = [];
  const inconclusive: GherkinOutlineRowReachComparison['inconclusive'][number][] = [];
  const finding = (
    row: GherkinOutlineRowReachRow,
    ref: GherkinOutlineRowReachReference,
  ): Finding => ({
    rowId: row.id,
    kind: ref.kind,
    identifier: ref.identifier,
    path: row.path,
    line: row.line,
    name: row.name,
    evidenceLevel: 'model_inferred',
  });
  for (const oldRow of previous.rows.values()) {
    const oldRefs = new Map(
      [...oldRow.references, ...(oldRow.inheritedReferences ?? [])].map((ref) => [
        refKey(ref),
        ref,
      ]),
    );
    const newRow = head.rows.get(oldRow.id);
    for (const [key, ref] of oldRefs) {
      const item = finding(newRow ?? oldRow, ref);
      if (
        !newRow ||
        ![...newRow.references, ...(newRow.inheritedReferences ?? [])].some(
          (next) => refKey(next) === key,
        )
      ) {
        removedTrace.push(item);
        continue;
      }
      if (
        !input.previous.extractionComplete ||
        !input.head.extractionComplete ||
        oldRow.extractionComplete === false ||
        newRow.extractionComplete === false
      ) {
        inconclusive.push({ ...item, reason: 'partial_extraction' });
        continue;
      }
      const oldThen = oldRow.steps.filter((step) => step.resolvedKeyword === 'then');
      const newThen = newRow.steps.filter((step) => step.resolvedKeyword === 'then');
      const oldStates = oldThen.map((step) =>
        previous.bindings.get(JSON.stringify([oldRow.id, step.id])),
      );
      const newStates = newThen.map((step) =>
        head.bindings.get(JSON.stringify([newRow.id, step.id])),
      );
      if (oldStates.includes('bound') === false) {
        inconclusive.push({ ...item, reason: 'missing_binding_information' });
      } else if (newStates.includes('bound')) retained.push(item);
      else if (newThen.length === 0 || newStates.some((state) => state === undefined)) {
        inconclusive.push({ ...item, reason: 'missing_binding_information' });
      } else if (newStates.includes('ambiguous'))
        lost.push({ ...item, reason: 'ambiguous_then_binding' });
      else if (newStates.includes('undefined'))
        lost.push({ ...item, reason: 'undefined_then_binding' });
      else inconclusive.push({ ...item, reason: 'missing_binding_information' });
    }
  }
  const sort = <T extends Finding>(items: T[]) =>
    items.sort(
      (a, b) =>
        compare(a.rowId, b.rowId) || compare(a.kind, b.kind) || compare(a.identifier, b.identifier),
    );
  return {
    version: GHERKIN_OUTLINE_ROW_REACH_VERSION,
    evidenceLevel: 'model_inferred',
    representsTestExecution: false,
    retained: sort(retained),
    lost: sort(lost),
    removedTrace: sort(removedTrace),
    inconclusive: sort(inconclusive),
  };
}
