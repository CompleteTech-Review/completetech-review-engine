import { mapAriaRuleEvidence } from './aria-rule-evidence.js';
import {
  indexChangedLines,
  matchChange,
  repositoryRelativePath,
  type ChangedFile,
} from './changed-lines.js';
import type {
  AriaExecutionProvenance,
  AriaObservation,
  AriaRuleMapping,
} from './aria-rule-evidence.js';

export const ARIA_GRID_FOCUS_RETENTION_VERSION = '1.0.0';
const MAX_OBSERVATIONS = 1000;
const IDENTIFIER = /^[A-Za-z0-9_@][A-Za-z0-9_@./:-]{0,127}$/u;

export interface AriaGridActiveReference {
  readonly gridId: string | null;
  /** Caller-resolved active-descendant target ID; null means unresolved. */
  readonly cellId: string | null;
}

export interface AriaGridRetainedCell {
  readonly ownerId: string | null;
  readonly cellId: string;
  /** Includes caller-normalized ancestor visibility. */
  readonly exposed: boolean;
}

export interface AriaGridFocusRetentionObservation extends AriaObservation {
  readonly before: AriaGridActiveReference;
  readonly after: AriaGridActiveReference;
  readonly cells: readonly AriaGridRetainedCell[];
  /** False when virtualized rows may be absent from this inventory. */
  readonly rowsComplete: boolean;
}

/** Compares normalized active-descendant references; it does not inspect a DOM or run a checker. */
export function evaluateAriaGridFocusRetention(
  provenance: AriaExecutionProvenance,
  mappings: { readonly version: string; readonly rules: readonly AriaRuleMapping[] },
  observations: readonly AriaGridFocusRetentionObservation[],
  changedFiles: readonly ChangedFile[],
): {
  readonly validatorVersion: typeof ARIA_GRID_FOCUS_RETENTION_VERSION;
  readonly mappingVersion: string;
  readonly diagnostics: ReturnType<typeof mapAriaRuleEvidence>['diagnostics'];
  readonly uncertain: number;
  readonly unchanged: number;
} {
  if (
    !Array.isArray(observations) ||
    observations.length > MAX_OBSERVATIONS ||
    !Array.isArray(changedFiles)
  )
    throw new Error('invalid normalized input');
  mapAriaRuleEvidence(provenance, mappings, observations);
  const changed = indexChangedLines(changedFiles);
  const findings: AriaGridFocusRetentionObservation[] = [];
  let uncertain = 0;
  let unchanged = 0;

  for (let i = 0; i < observations.length; i++) {
    if (!Object.hasOwn(observations, i)) throw new Error('invalid normalized input');
    const item = observations[i];
    if (
      !item ||
      !item.before ||
      !item.after ||
      !(item.before.gridId === null || validId(item.before.gridId)) ||
      !(item.after.gridId === null || validId(item.after.gridId)) ||
      !(item.before.cellId === null || validId(item.before.cellId)) ||
      !(item.after.cellId === null || validId(item.after.cellId)) ||
      !Array.isArray(item.cells) ||
      item.cells.length > MAX_OBSERVATIONS ||
      typeof item.rowsComplete !== 'boolean'
    )
      throw new Error('invalid normalized input');

    const path = repositoryRelativePath(item.location.path, 'invalid_input');
    const cells = new Map<string, AriaGridRetainedCell[]>();
    for (let j = 0; j < item.cells.length; j++) {
      if (!Object.hasOwn(item.cells, j)) throw new Error('invalid normalized input');
      const cell = item.cells[j];
      if (
        !cell ||
        !(cell.ownerId === null || validId(cell.ownerId)) ||
        !validId(cell.cellId) ||
        typeof cell.exposed !== 'boolean'
      )
        throw new Error('invalid normalized input');
      const matches = cells.get(cell.cellId) ?? [];
      matches.push(cell);
      cells.set(cell.cellId, matches);
    }

    const before = item.before;
    const after = item.after;
    if (
      before.gridId === null ||
      before.cellId === null ||
      after.gridId === null ||
      after.cellId === null
    ) {
      uncertain++;
      continue;
    }
    const targets = cells.get(after.cellId) ?? [];
    const unresolvedTargets = targets.filter((cell) => cell.ownerId === null);
    const ownedTargets = targets.filter((cell) => cell.ownerId === after.gridId);
    if (unresolvedTargets.length > 0 || ownedTargets.length > 1) {
      uncertain++;
      continue;
    }
    // Cell IDs are local to their grid; an identical ID in another grid is irrelevant.
    const target = ownedTargets[0];
    if (before.gridId !== after.gridId) {
      if (!target || target.ownerId !== after.gridId || !target.exposed) {
        uncertain++;
        continue;
      }
      // The reference resolves, but focus has left the grid that owned it before the row change.
    }
    const invalid =
      before.gridId !== after.gridId ||
      !target ||
      target.ownerId !== before.gridId ||
      !target.exposed;
    if (!invalid) continue;
    if (!target && !item.rowsComplete) {
      uncertain++;
      continue;
    }
    const location = { ...item.location, path };
    if (matchChange(changed, path, item.location.line) === 'changed_line')
      findings.push({ ...item, location });
    else unchanged++;
  }

  findings.sort(
    (a, b) =>
      a.location.path.localeCompare(b.location.path) ||
      a.location.line - b.location.line ||
      (a.location.column ?? 0) - (b.location.column ?? 0) ||
      a.rule.localeCompare(b.rule),
  );
  const mapped = mapAriaRuleEvidence(provenance, mappings, findings);
  return { ...mapped, validatorVersion: ARIA_GRID_FOCUS_RETENTION_VERSION, uncertain, unchanged };
}

function validId(value: unknown): value is string {
  return typeof value === 'string' && IDENTIFIER.test(value);
}
