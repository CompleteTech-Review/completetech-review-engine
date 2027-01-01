import {
  analyzeGherkinExampleBindings,
  type GherkinExampleBindingOutline,
} from './gherkin-example-bindings.js';
import type {
  AuthorizedRequirementTraceTarget,
  RequirementTraceTargetKind,
} from './requirement-trace-links.js';

export const GHERKIN_OUTLINE_BOUNDARY_LOSS_VERSION = '1.0.0';
const LIMIT = 10_000;
const INVALID = 'Invalid gherkin outline boundary loss input';

export interface GherkinBoundaryCase {
  readonly requirement: { readonly kind: RequirementTraceTargetKind; readonly identifier: string };
  readonly outlineId: string;
  readonly placeholder: string;
  readonly value: number;
}

export interface GherkinBoundaryOutlineCorrespondence {
  readonly id: string;
  readonly before: { readonly path: string; readonly line: number };
  readonly after: { readonly path: string; readonly line: number };
}

export interface GherkinBoundaryBlockCorrespondence {
  readonly id: string;
  readonly outlineId: string;
  readonly beforeExamplesLine: number;
  readonly afterExamplesLine: number;
}

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const refKey = (kind: string, identifier: string) => JSON.stringify([kind, identifier]);
const cellMatches = (cell: string, value: number) =>
  /^-?(?:0|[1-9][0-9]*)$/.test(cell) && BigInt(cell) === BigInt(value);

/** Compares caller-selected integer boundaries against bound Examples cells. */
export function detectGherkinOutlineBoundaryLoss(input: {
  readonly before: readonly GherkinExampleBindingOutline[];
  readonly after: readonly GherkinExampleBindingOutline[];
  readonly authorizedTargets: readonly AuthorizedRequirementTraceTarget[];
  readonly inventoryComplete: boolean;
  readonly correspondenceComplete: boolean;
  readonly boundaryCases: readonly GherkinBoundaryCase[];
  readonly outlineCorrespondences: readonly GherkinBoundaryOutlineCorrespondence[];
  readonly blockCorrespondences: readonly GherkinBoundaryBlockCorrespondence[];
}) {
  if (
    !input ||
    !Array.isArray(input.before) ||
    !Array.isArray(input.after) ||
    !Array.isArray(input.authorizedTargets) ||
    !Array.isArray(input.boundaryCases) ||
    !Array.isArray(input.outlineCorrespondences) ||
    !Array.isArray(input.blockCorrespondences) ||
    input.before.length > LIMIT ||
    input.after.length > LIMIT ||
    input.boundaryCases.length > LIMIT ||
    input.outlineCorrespondences.length > LIMIT ||
    input.blockCorrespondences.length > LIMIT ||
    typeof input.inventoryComplete !== 'boolean' ||
    typeof input.correspondenceComplete !== 'boolean'
  )
    throw new Error(INVALID);
  const findOutline = (
    outlines: readonly GherkinExampleBindingOutline[],
    loc: { path: string; line: number },
  ) => outlines.find((o) => o.path === loc.path && o.line === loc.line);
  const outlineIds = new Set<string>();
  for (const c of input.outlineCorrespondences) {
    if (
      !c ||
      typeof c.id !== 'string' ||
      !c.id ||
      outlineIds.has(c.id) ||
      !findOutline(input.before, c.before) ||
      !findOutline(input.after, c.after)
    )
      throw new Error(INVALID);
    outlineIds.add(c.id);
  }
  const blockIds = new Set<string>();
  for (const c of input.blockCorrespondences) {
    const outline = input.outlineCorrespondences.find((entry) => entry.id === c?.outlineId);
    if (
      !c ||
      typeof c.id !== 'string' ||
      !c.id ||
      blockIds.has(c.id) ||
      !outline ||
      !Number.isSafeInteger(c.beforeExamplesLine) ||
      !Number.isSafeInteger(c.afterExamplesLine) ||
      !findOutline(input.before, outline.before)?.examples.some(
        (block) => block.line === c.beforeExamplesLine,
      ) ||
      !findOutline(input.after, outline.after)?.examples.some(
        (block) => block.line === c.afterExamplesLine,
      )
    )
      throw new Error(INVALID);
    blockIds.add(c.id);
  }
  for (const c of input.boundaryCases) {
    if (
      !c ||
      !c.requirement ||
      !['issue', 'project_requirement'].includes(c.requirement.kind) ||
      typeof c.requirement.identifier !== 'string' ||
      !c.requirement.identifier ||
      typeof c.outlineId !== 'string' ||
      !outlineIds.has(c.outlineId) ||
      typeof c.placeholder !== 'string' ||
      !c.placeholder ||
      !Number.isSafeInteger(c.value)
    )
      throw new Error(INVALID);
  }
  const targets = new Map<string, AuthorizedRequirementTraceTarget[]>();
  for (const t of input.authorizedTargets) {
    const k = refKey(t.kind, t.identifier);
    targets.set(k, [...(targets.get(k) ?? []), t]);
  }
  const blockLookup = (
    revision: readonly GherkinExampleBindingOutline[],
    loc: { path: string; line: number },
    line: number,
  ) => findOutline(revision, loc)?.examples.find((b) => b.line === line);
  const losses: object[] = [];
  const retained: object[] = [];
  const inconclusive: object[] = [];
  for (const item of input.boundaryCases) {
    const key = refKey(item.requirement.kind, item.requirement.identifier);
    const authorized = targets.get(key) ?? [];
    if (authorized.length !== 1) {
      inconclusive.push({
        outlineId: item.outlineId,
        requirement: item.requirement,
        reason: authorized.length
          ? 'ambiguous_link'
          : input.inventoryComplete
            ? 'unauthorized_requirement'
            : 'incomplete_inventory',
        evidenceLevel: 'model_inferred',
      });
      continue;
    }
    const oc = input.outlineCorrespondences.find((c) => c.id === item.outlineId)!;
    const blocks = input.blockCorrespondences.filter((c) => c.outlineId === item.outlineId);
    const occurrences = (
      revision: readonly GherkinExampleBindingOutline[],
      loc: typeof oc.before,
      side: 'before' | 'after',
    ) => {
      const found: { line: number; count: number; usable: boolean }[] = [];
      for (const bc of blocks) {
        const line = side === 'before' ? bc.beforeExamplesLine : bc.afterExamplesLine;
        const b = blockLookup(revision, loc, line);
        if (!b) continue;
        const analyzed = analyzeGherkinExampleBindings({
          outlines: [findOutline(revision, loc)!],
          authorizedTargets: [authorized[0]!],
          inventoryComplete: true,
        });
        const validRows = analyzed.usableRows.filter((r) => r.examplesLine === line);
        const resolvedLines = new Set(
          analyzed.correlation.resolved
            .filter((link) => refKey(link.kind, link.identifier) === key)
            .map((link) => link.line),
        );
        const rowsForRequirement = new Set(
          validRows.filter((r) => resolvedLines.has(r.rowLine)).map((r) => r.rowLine),
        );
        const index = b.headers.indexOf(item.placeholder);
        const count =
          index < 0
            ? 0
            : b.rows.filter(
                (r) =>
                  rowsForRequirement.has(r.line) &&
                  index < r.cells.length &&
                  cellMatches(r.cells[index]!, item.value),
              ).length;
        found.push({ line, count, usable: index >= 0 && validRows.length > 0 });
      }
      return found;
    };
    if (!input.correspondenceComplete || !input.inventoryComplete) {
      inconclusive.push({
        outlineId: item.outlineId,
        requirement: item.requirement,
        placeholder: item.placeholder,
        reason: !input.inventoryComplete ? 'incomplete_inventory' : 'incomplete_correspondence',
        evidenceLevel: 'model_inferred',
      });
      continue;
    }
    const prior = occurrences(input.before, oc.before, 'before');
    const current = occurrences(input.after, oc.after, 'after');
    if (prior.some((b) => !b.usable) || current.some((b) => !b.usable)) {
      inconclusive.push({
        outlineId: item.outlineId,
        requirement: item.requirement,
        placeholder: item.placeholder,
        reason: 'incomplete_binding',
        evidenceLevel: 'model_inferred',
      });
      continue;
    }
    const had = prior.some((b) => b.count > 0),
      has = current.some((b) => b.count > 0);
    const output = {
      outlineId: item.outlineId,
      requirement: item.requirement,
      placeholder: item.placeholder,
      value: item.value,
      beforeWitnessBlocks: prior.filter((b) => b.count > 0).length,
      afterWitnessBlocks: current.filter((b) => b.count > 0).length,
      evidenceLevel: 'model_inferred' as const,
    };
    if (had && !has) losses.push(output);
    else if (had && has) retained.push(output);
  }
  const sort = (a: object, b: object) => {
    const left = a as {
      outlineId: string;
      requirement: { kind: string; identifier: string };
      placeholder?: string;
      value?: number;
      reason?: string;
    };
    const right = b as typeof left;
    return (
      cmp(left.outlineId, right.outlineId) ||
      cmp(left.requirement.kind, right.requirement.kind) ||
      cmp(left.requirement.identifier, right.requirement.identifier) ||
      cmp(left.placeholder ?? '', right.placeholder ?? '') ||
      (left.value ?? 0) - (right.value ?? 0) ||
      cmp(left.reason ?? '', right.reason ?? '')
    );
  };
  losses.sort(sort);
  retained.sort(sort);
  inconclusive.sort(sort);
  return {
    version: GHERKIN_OUTLINE_BOUNDARY_LOSS_VERSION,
    evidenceLevel: 'model_inferred' as const,
    representsTestExecution: false,
    losses,
    retained,
    inconclusive,
  };
}
