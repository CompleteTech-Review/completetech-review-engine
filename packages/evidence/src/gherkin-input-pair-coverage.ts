import {
  analyzeGherkinExampleBindings,
  type GherkinExampleBindingBlock,
  type GherkinExampleBindingDiagnosticCode,
  type GherkinExampleBindingOutline,
} from './gherkin-example-bindings.js';
import type {
  AuthorizedRequirementTraceTarget,
  RequirementTraceReference,
  RequirementTraceTargetKind,
} from './requirement-trace-links.js';

/** Offline detection of lost two-column input combinations in Scenario Outlines. */
export const GHERKIN_INPUT_PAIR_COVERAGE_VERSION = '1.0.0';

/** Maximum number of outlines, authorized targets, or outline matches per call. */
export const MAX_ITEMS = 10000;
/** Maximum number of caller-selected column pairs per call. */
export const MAX_COLUMN_PAIRS = 64;
/** Maximum total `(row × columnPair)` inspections across both revisions per call. */
export const MAX_PAIR_TUPLES = 50000;

export interface GherkinInputPairOutlineLocation {
  readonly path: string;
  readonly line: number;
}

export interface GherkinInputPairOutlineMatch {
  readonly id: string;
  readonly before: GherkinInputPairOutlineLocation;
  readonly after: GherkinInputPairOutlineLocation;
}

export type GherkinInputColumnPair = readonly [string, string];

export interface GherkinInputPairCoverageInput {
  readonly before: readonly GherkinExampleBindingOutline[];
  readonly after: readonly GherkinExampleBindingOutline[];
  readonly authorizedTargets: readonly AuthorizedRequirementTraceTarget[];
  readonly inventoryComplete: boolean;
  readonly outlineMatches: readonly GherkinInputPairOutlineMatch[];
  /** Caller-selected ordered column pairs `[firstColumn, secondColumn]` to compare. */
  readonly columnPairs: readonly GherkinInputColumnPair[];
}

export interface GherkinInputPairRowLocation {
  readonly path: string;
  readonly outlineLine: number;
  readonly examplesLine: number;
  readonly rowLine: number;
  readonly examplesName?: string;
  readonly firstColumnIndex: number;
  readonly secondColumnIndex: number;
}

export type GherkinInputPairCoverageDiagnosticCode =
  | 'lost_input_pair'
  | 'malformed_rows'
  | 'binding_blocked'
  | 'incomplete_trace'
  | 'missing_pair_column';

export type GherkinIncompleteTraceReason =
  'inventory_incomplete' | 'missing_outline' | 'unmatched_outline' | 'ambiguous_requirement';

export interface GherkinLostInputPair {
  readonly code: 'lost_input_pair';
  readonly outlineMatchId: string;
  readonly requirement: AuthorizedRequirementTraceTarget;
  readonly columns: readonly [string, string];
  readonly beforeLocations: readonly GherkinInputPairRowLocation[];
  readonly bothMarginalsRetained: boolean;
  readonly firstMarginalRetained: boolean;
  readonly secondMarginalRetained: boolean;
  readonly message: string;
  readonly evidenceLevel: 'model_inferred';
}

export interface GherkinInputPairCoverageDiagnostic {
  readonly code: GherkinInputPairCoverageDiagnosticCode;
  readonly outlineMatchId?: string;
  readonly revision?: 'before' | 'after';
  readonly path?: string;
  readonly outlineLine?: number;
  readonly examplesLine?: number | null;
  readonly rowLine?: number | null;
  readonly requirement?: AuthorizedRequirementTraceTarget;
  readonly columns?: readonly [string, string];
  readonly bindingCodes?: readonly GherkinExampleBindingDiagnosticCode[];
  readonly reason?: GherkinIncompleteTraceReason;
  readonly beforeLocations?: readonly GherkinInputPairRowLocation[];
  readonly bothMarginalsRetained?: boolean;
  readonly firstMarginalRetained?: boolean;
  readonly secondMarginalRetained?: boolean;
  readonly message: string;
  readonly evidenceLevel: 'model_inferred';
}

export interface GherkinInputPairCoverageResult {
  readonly version: typeof GHERKIN_INPUT_PAIR_COVERAGE_VERSION;
  readonly lostPairs: readonly GherkinLostInputPair[];
  readonly diagnostics: readonly GherkinInputPairCoverageDiagnostic[];
  readonly affectedRequirements: readonly AuthorizedRequirementTraceTarget[];
  readonly summary: {
    readonly matchedOutlineCount: number;
    readonly comparedPairScopeCount: number;
    readonly lostCombinationCount: number;
    readonly marginalRetainedLossCount: number;
    readonly malformedRowCount: number;
    readonly bindingBlockedCount: number;
    readonly incompleteTraceCount: number;
    readonly missingPairColumnCount: number;
    readonly evidenceLevel: 'model_inferred';
  };
}

const INVALID_INPUT = 'Invalid gherkin input pair coverage input';

const text = (value: unknown, max: number): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= max;
const pathValid = (value: unknown): value is string =>
  text(value, 512) && /^(?!\/)(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9_./-]+$/.test(value);
const validLine = (value: unknown): value is number =>
  Number.isSafeInteger(value) && (value as number) >= 1;
const validKind = (value: unknown): value is RequirementTraceTargetKind =>
  value === 'issue' || value === 'project_requirement';
const validIdentifier = (value: unknown): value is string =>
  text(value, 256) && /^[A-Za-z0-9][A-Za-z0-9_.:/#-]*$/.test(value) && value.includes('/');
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const outlineKey = (path: string, line: number) => JSON.stringify([path, line]);
const refKey = (ref: RequirementTraceReference) => JSON.stringify([ref.kind, ref.identifier]);
const pairKey = (pair: readonly [string, string]) => JSON.stringify([pair[0], pair[1]]);

const CODE_ORDER: Record<GherkinInputPairCoverageDiagnosticCode, number> = {
  lost_input_pair: 0,
  malformed_rows: 1,
  binding_blocked: 2,
  incomplete_trace: 3,
  missing_pair_column: 4,
};

function compareTargets(a: AuthorizedRequirementTraceTarget, b: AuthorizedRequirementTraceTarget) {
  return (
    compare(a.kind, b.kind) ||
    compare(a.identifier, b.identifier) ||
    compare(a.source ?? '', b.source ?? '')
  );
}

function compareRowLocations(a: GherkinInputPairRowLocation, b: GherkinInputPairRowLocation) {
  return (
    compare(a.path, b.path) ||
    a.outlineLine - b.outlineLine ||
    a.examplesLine - b.examplesLine ||
    a.rowLine - b.rowLine ||
    compare(a.examplesName ?? '', b.examplesName ?? '') ||
    a.firstColumnIndex - b.firstColumnIndex ||
    a.secondColumnIndex - b.secondColumnIndex
  );
}

function projectAuthorizedTarget(value: unknown): AuthorizedRequirementTraceTarget {
  if (!value || typeof value !== 'object') throw new Error(INVALID_INPUT);
  const candidate = value as Partial<AuthorizedRequirementTraceTarget>;
  if (
    !validKind(candidate.kind) ||
    !validIdentifier(candidate.identifier) ||
    (candidate.source !== undefined && !text(candidate.source, 64))
  ) {
    throw new Error(INVALID_INPUT);
  }
  return {
    kind: candidate.kind,
    identifier: candidate.identifier,
    ...(candidate.source === undefined ? {} : { source: candidate.source }),
  };
}

function buildAuthorizedLookups(targets: readonly AuthorizedRequirementTraceTarget[]): {
  readonly unique: Map<string, AuthorizedRequirementTraceTarget>;
  readonly ambiguousKeys: Set<string>;
} {
  const byRef = new Map<string, Map<string, AuthorizedRequirementTraceTarget>>();
  for (const target of targets) {
    const key = refKey(target);
    const identity = JSON.stringify([target.kind, target.identifier, target.source ?? null]);
    const bucket = byRef.get(key) ?? new Map<string, AuthorizedRequirementTraceTarget>();
    bucket.set(identity, target);
    byRef.set(key, bucket);
  }

  const unique = new Map<string, AuthorizedRequirementTraceTarget>();
  const ambiguousKeys = new Set<string>();
  for (const [key, bucket] of byRef) {
    if (bucket.size === 1) {
      unique.set(key, bucket.values().next().value!);
    } else if (bucket.size > 1) {
      ambiguousKeys.add(key);
    }
  }
  return { unique, ambiguousKeys };
}

function validateOutlineLocation(value: unknown): GherkinInputPairOutlineLocation {
  if (!value || typeof value !== 'object') throw new Error(INVALID_INPUT);
  const candidate = value as Partial<GherkinInputPairOutlineLocation>;
  if (!pathValid(candidate.path) || !validLine(candidate.line)) throw new Error(INVALID_INPUT);
  return { path: candidate.path, line: candidate.line };
}

function validateOutlineMatches(
  matches: readonly GherkinInputPairOutlineMatch[],
): GherkinInputPairOutlineMatch[] {
  if (!Array.isArray(matches) || matches.length > MAX_ITEMS) throw new Error(INVALID_INPUT);
  const ids = new Set<string>();
  const beforeLocs = new Set<string>();
  const afterLocs = new Set<string>();
  const result: GherkinInputPairOutlineMatch[] = [];

  for (const match of matches) {
    if (!match || typeof match !== 'object' || !text(match.id, 128)) {
      throw new Error(INVALID_INPUT);
    }
    const before = validateOutlineLocation(match.before);
    const after = validateOutlineLocation(match.after);
    const bKey = outlineKey(before.path, before.line);
    const aKey = outlineKey(after.path, after.line);
    if (ids.has(match.id) || beforeLocs.has(bKey) || afterLocs.has(aKey)) {
      throw new Error(INVALID_INPUT);
    }
    ids.add(match.id);
    beforeLocs.add(bKey);
    afterLocs.add(aKey);
    result.push({ id: match.id, before, after });
  }

  return result;
}

function validateColumnPairs(
  pairs: readonly GherkinInputColumnPair[],
): (readonly [string, string])[] {
  if (!Array.isArray(pairs) || pairs.length > MAX_COLUMN_PAIRS) throw new Error(INVALID_INPUT);
  const seen = new Set<string>();
  const result: (readonly [string, string])[] = [];

  for (const pair of pairs) {
    if (
      !Array.isArray(pair) ||
      pair.length !== 2 ||
      !text(pair[0], 128) ||
      !text(pair[1], 128) ||
      pair[0] === pair[1]
    ) {
      throw new Error(INVALID_INPUT);
    }
    const normalized: readonly [string, string] = [pair[0], pair[1]];
    const key = pairKey(normalized);
    if (seen.has(key)) throw new Error(INVALID_INPUT);
    seen.add(key);
    result.push(normalized);
  }

  return result;
}

interface IndexedOutline {
  readonly outline: GherkinExampleBindingOutline;
  readonly blocksByLine: Map<
    number,
    {
      readonly block: GherkinExampleBindingBlock;
      readonly headerIndex: Map<string, number>;
      readonly cellsByRowLine: Map<number, readonly string[]>;
    }
  >;
}

function indexOutlines(
  outlines: readonly GherkinExampleBindingOutline[],
): Map<string, IndexedOutline> {
  const map = new Map<string, IndexedOutline>();
  for (const outline of outlines) {
    const key = outlineKey(outline.path, outline.line);
    if (map.has(key)) throw new Error(INVALID_INPUT);

    const blocksByLine = new Map<
      number,
      {
        readonly block: GherkinExampleBindingBlock;
        readonly headerIndex: Map<string, number>;
        readonly cellsByRowLine: Map<number, readonly string[]>;
      }
    >();
    for (const block of outline.examples) {
      if (blocksByLine.has(block.line)) throw new Error(INVALID_INPUT);
      const headerIndex = new Map<string, number>();
      for (let i = 0; i < block.headers.length; i += 1) {
        const header = block.headers[i];
        if (header !== undefined && !headerIndex.has(header)) {
          headerIndex.set(header, i);
        }
      }
      const cellsByRowLine = new Map<number, readonly string[]>();
      for (const row of block.rows) {
        if (cellsByRowLine.has(row.line)) throw new Error(INVALID_INPUT);
        cellsByRowLine.set(row.line, row.cells);
      }
      blocksByLine.set(block.line, { block, headerIndex, cellsByRowLine });
    }
    map.set(key, { outline, blocksByLine });
  }
  return map;
}

interface PairObservation {
  readonly tuples: Map<string, GherkinInputPairRowLocation[]>;
  readonly firstValues: Set<string>;
  readonly secondValues: Set<string>;
  sawBothColumns: boolean;
}

function getOrCreateObservation(map: Map<string, PairObservation>, key: string): PairObservation {
  let obs = map.get(key);
  if (!obs) {
    obs = {
      tuples: new Map<string, GherkinInputPairRowLocation[]>(),
      firstValues: new Set<string>(),
      secondValues: new Set<string>(),
      sawBothColumns: false,
    };
    map.set(key, obs);
  }
  return obs;
}

function collectRevisionObservations(
  outline: IndexedOutline,
  usableRows: readonly {
    readonly path: string;
    readonly outlineLine: number;
    readonly examplesLine: number;
    readonly rowLine: number;
    readonly examplesName?: string;
    readonly references: readonly RequirementTraceReference[];
  }[],
  uniqueAuthorized: Map<string, AuthorizedRequirementTraceTarget>,
  columnPairs: readonly (readonly [string, string])[],
  budget: { inspections: number },
): {
  readonly observations: Map<string, PairObservation>;
  readonly requirementTargets: Map<string, AuthorizedRequirementTraceTarget>;
} {
  const observations = new Map<string, PairObservation>();
  const requirementTargets = new Map<string, AuthorizedRequirementTraceTarget>();

  for (const row of usableRows) {
    if (row.path !== outline.outline.path || row.outlineLine !== outline.outline.line) continue;
    const blockEntry = outline.blocksByLine.get(row.examplesLine);
    if (!blockEntry) continue;
    const cells = blockEntry.cellsByRowLine.get(row.rowLine);
    if (!cells) continue;

    const authorizedRefs: AuthorizedRequirementTraceTarget[] = [];
    for (const ref of row.references) {
      const target = uniqueAuthorized.get(refKey(ref));
      if (target) {
        authorizedRefs.push(target);
        requirementTargets.set(refKey(target), target);
      }
    }
    if (authorizedRefs.length === 0) continue;

    for (const pair of columnPairs) {
      budget.inspections += 1;
      if (budget.inspections > MAX_PAIR_TUPLES) {
        throw new Error(INVALID_INPUT);
      }

      const firstIdx = blockEntry.headerIndex.get(pair[0]);
      const secondIdx = blockEntry.headerIndex.get(pair[1]);
      if (firstIdx === undefined || secondIdx === undefined) continue;

      const firstVal = cells[firstIdx];
      const secondVal = cells[secondIdx];
      if (firstVal === undefined || secondVal === undefined) continue;

      const tupleKey = JSON.stringify([firstVal, secondVal]);
      const location: GherkinInputPairRowLocation = {
        path: row.path,
        outlineLine: row.outlineLine,
        examplesLine: row.examplesLine,
        rowLine: row.rowLine,
        ...(row.examplesName ? { examplesName: row.examplesName } : {}),
        firstColumnIndex: firstIdx,
        secondColumnIndex: secondIdx,
      };
      const pKey = pairKey(pair);

      for (const req of authorizedRefs) {
        const obsKey = JSON.stringify([refKey(req), pKey]);
        const obs = getOrCreateObservation(observations, obsKey);
        obs.sawBothColumns = true;
        obs.firstValues.add(firstVal);
        obs.secondValues.add(secondVal);
        const locs = obs.tuples.get(tupleKey) ?? [];
        locs.push(location);
        obs.tuples.set(tupleKey, locs);
      }
    }
  }

  return { observations, requirementTargets };
}

/**
 * Detects Scenario Outlines that lose distinct ordered two-column input
 * combinations between two caller-parsed revisions, even when every individual
 * marginal value remains present.
 *
 * Reuses `analyzeGherkinExampleBindings` on both inventories to exclude
 * malformed rows and blocked Examples blocks. Diagnostics identify lost
 * combinations strictly by original row and column locations without exposing
 * cell contents, and all outputs remain capped at `model_inferred`.
 */
export function analyzeGherkinInputPairCoverage(
  input: GherkinInputPairCoverageInput,
): GherkinInputPairCoverageResult {
  if (
    !input ||
    !Array.isArray(input.before) ||
    !Array.isArray(input.after) ||
    !Array.isArray(input.authorizedTargets) ||
    input.before.length > MAX_ITEMS ||
    input.after.length > MAX_ITEMS ||
    input.authorizedTargets.length > MAX_ITEMS ||
    typeof input.inventoryComplete !== 'boolean'
  ) {
    throw new Error(INVALID_INPUT);
  }

  const outlineMatches = validateOutlineMatches(input.outlineMatches);
  const columnPairs = validateColumnPairs(input.columnPairs);

  const beforeBindings = analyzeGherkinExampleBindings({
    outlines: input.before,
    authorizedTargets: input.authorizedTargets,
    inventoryComplete: input.inventoryComplete,
  });
  const afterBindings = analyzeGherkinExampleBindings({
    outlines: input.after,
    authorizedTargets: input.authorizedTargets,
    inventoryComplete: input.inventoryComplete,
  });

  const projectedTargets = input.authorizedTargets.map(projectAuthorizedTarget);
  const { unique: uniqueAuthorized, ambiguousKeys } = buildAuthorizedLookups(projectedTargets);

  const beforeOutlines = indexOutlines(input.before);
  const afterOutlines = indexOutlines(input.after);

  const diagnostics: GherkinInputPairCoverageDiagnostic[] = [];
  const lostPairs: GherkinLostInputPair[] = [];
  const affectedRequirementsMap = new Map<string, AuthorizedRequirementTraceTarget>();
  const recordAffected = (target: AuthorizedRequirementTraceTarget) => {
    affectedRequirementsMap.set(refKey(target), target);
  };

  if (!input.inventoryComplete) {
    diagnostics.push({
      code: 'incomplete_trace',
      reason: 'inventory_incomplete',
      message: 'Trace inventory is incomplete; missing input pairs cannot be proven lost.',
      evidenceLevel: 'model_inferred',
    });
  }

  const matchedBefore = new Set<string>();
  const matchedAfter = new Set<string>();
  const budget = { inspections: 0 };
  let matchedOutlineCount = 0;
  let comparedPairScopeCount = 0;

  for (const match of outlineMatches) {
    const bKey = outlineKey(match.before.path, match.before.line);
    const aKey = outlineKey(match.after.path, match.after.line);
    matchedBefore.add(bKey);
    matchedAfter.add(aKey);

    const beforeOutline = beforeOutlines.get(bKey);
    const afterOutline = afterOutlines.get(aKey);

    if (!beforeOutline || !afterOutline) {
      diagnostics.push({
        code: 'incomplete_trace',
        outlineMatchId: match.id,
        path: !beforeOutline ? match.before.path : match.after.path,
        outlineLine: !beforeOutline ? match.before.line : match.after.line,
        reason: 'missing_outline',
        message: 'Outline match references a missing outline in one revision.',
        evidenceLevel: 'model_inferred',
      });
      continue;
    }

    matchedOutlineCount += 1;

    // Collect authorized binding issues for this matched outline on both revisions.
    const afterBlockedRequirements = new Set<string>();
    const reportedAmbiguousForMatch = new Set<string>();

    const checkBindingDiagnostics = (
      revision: 'before' | 'after',
      outline: GherkinExampleBindingOutline,
      bindingDiags: typeof beforeBindings.diagnostics,
    ) => {
      for (const diag of bindingDiags) {
        if (diag.path !== outline.path || diag.outlineLine !== outline.line) continue;

        for (const ref of diag.references) {
          const rKey = refKey(ref);
          if (ambiguousKeys.has(rKey) && !reportedAmbiguousForMatch.has(rKey)) {
            reportedAmbiguousForMatch.add(rKey);
            diagnostics.push({
              code: 'incomplete_trace',
              outlineMatchId: match.id,
              path: outline.path,
              outlineLine: outline.line,
              reason: 'ambiguous_requirement',
              message:
                'Requirement reference matches multiple authorized target sources and is excluded from loss proof.',
              evidenceLevel: 'model_inferred',
            });
          }
        }

        const authorizedForDiag = diag.references
          .map((ref) => uniqueAuthorized.get(refKey(ref)))
          .filter((t): t is AuthorizedRequirementTraceTarget => t !== undefined);

        if (authorizedForDiag.length === 0) continue;

        if (revision === 'after') {
          for (const target of authorizedForDiag) {
            afterBlockedRequirements.add(refKey(target));
          }
        }

        const isRagged = diag.code === 'ragged_row';
        diagnostics.push({
          code: isRagged ? 'malformed_rows' : 'binding_blocked',
          outlineMatchId: match.id,
          revision,
          path: diag.path,
          outlineLine: diag.outlineLine,
          examplesLine: diag.examplesLine,
          rowLine: diag.rowLine,
          bindingCodes: [diag.code],
          message: isRagged
            ? `Malformed ragged row in ${revision} revision cannot be used to prove or rule out pair loss.`
            : `Examples block binding issue (${diag.code}) in ${revision} revision prevents reliable pair comparison.`,
          evidenceLevel: 'model_inferred',
        });
      }
    };

    checkBindingDiagnostics('before', beforeOutline.outline, beforeBindings.diagnostics);
    checkBindingDiagnostics('after', afterOutline.outline, afterBindings.diagnostics);

    // Check ambiguous requirement references on outlines/blocks even without binding errors.
    const checkAmbiguousRefs = (outline: GherkinExampleBindingOutline) => {
      for (const ref of outline.references) {
        const rKey = refKey(ref);
        if (ambiguousKeys.has(rKey) && !reportedAmbiguousForMatch.has(rKey)) {
          reportedAmbiguousForMatch.add(rKey);
          diagnostics.push({
            code: 'incomplete_trace',
            outlineMatchId: match.id,
            path: outline.path,
            outlineLine: outline.line,
            reason: 'ambiguous_requirement',
            message:
              'Requirement reference matches multiple authorized target sources and is excluded from loss proof.',
            evidenceLevel: 'model_inferred',
          });
        }
      }
      for (const block of outline.examples) {
        for (const ref of block.references ?? []) {
          const rKey = refKey(ref);
          if (ambiguousKeys.has(rKey) && !reportedAmbiguousForMatch.has(rKey)) {
            reportedAmbiguousForMatch.add(rKey);
            diagnostics.push({
              code: 'incomplete_trace',
              outlineMatchId: match.id,
              path: outline.path,
              outlineLine: outline.line,
              examplesLine: block.line,
              reason: 'ambiguous_requirement',
              message:
                'Requirement reference matches multiple authorized target sources and is excluded from loss proof.',
              evidenceLevel: 'model_inferred',
            });
          }
        }
      }
    };
    checkAmbiguousRefs(beforeOutline.outline);
    checkAmbiguousRefs(afterOutline.outline);

    const beforeData = collectRevisionObservations(
      beforeOutline,
      beforeBindings.usableRows,
      uniqueAuthorized,
      columnPairs,
      budget,
    );
    const afterData = collectRevisionObservations(
      afterOutline,
      afterBindings.usableRows,
      uniqueAuthorized,
      columnPairs,
      budget,
    );

    const allRequirements = new Map<string, AuthorizedRequirementTraceTarget>([
      ...beforeData.requirementTargets,
      ...afterData.requirementTargets,
    ]);

    for (const [rKey, requirement] of allRequirements) {
      for (const pair of columnPairs) {
        const pKey = pairKey(pair);
        const obsKey = JSON.stringify([rKey, pKey]);
        const beforeObs = beforeData.observations.get(obsKey);
        const afterObs = afterData.observations.get(obsKey);

        const beforeHasColumns = beforeObs?.sawBothColumns === true;
        const afterHasColumns = afterObs?.sawBothColumns === true;

        if (!beforeHasColumns && !afterHasColumns) {
          diagnostics.push({
            code: 'missing_pair_column',
            outlineMatchId: match.id,
            requirement,
            columns: [pair[0], pair[1]],
            message: `Selected column pair "${pair[0]}" / "${pair[1]}" is absent from usable Examples blocks for this requirement.`,
            evidenceLevel: 'model_inferred',
          });
          continue;
        }

        if (!beforeObs || beforeObs.tuples.size === 0) continue;

        comparedPairScopeCount += 1;

        if (!input.inventoryComplete || afterBlockedRequirements.has(rKey)) {
          continue;
        }

        if (!afterHasColumns) {
          diagnostics.push({
            code: 'missing_pair_column',
            outlineMatchId: match.id,
            requirement,
            columns: [pair[0], pair[1]],
            message: `Selected column pair "${pair[0]}" / "${pair[1]}" is absent from usable after-revision Examples blocks for this requirement.`,
            evidenceLevel: 'model_inferred',
          });
          continue;
        }

        const firstMarginalRetained = [...beforeObs.firstValues].every((v) =>
          afterObs.firstValues.has(v),
        );
        const secondMarginalRetained = [...beforeObs.secondValues].every((v) =>
          afterObs.secondValues.has(v),
        );
        const bothMarginalsRetained = firstMarginalRetained && secondMarginalRetained;

        for (const [tupleKey, locations] of beforeObs.tuples) {
          if (afterObs.tuples.has(tupleKey)) continue;

          const sortedLocations = [...locations].sort(compareRowLocations);
          const loss: GherkinLostInputPair = {
            code: 'lost_input_pair',
            outlineMatchId: match.id,
            requirement,
            columns: [pair[0], pair[1]],
            beforeLocations: sortedLocations,
            bothMarginalsRetained,
            firstMarginalRetained,
            secondMarginalRetained,
            message: bothMarginalsRetained
              ? `Input combination for columns "${pair[0]}" and "${pair[1]}" was lost while both individual column marginals were retained.`
              : `Input combination for columns "${pair[0]}" and "${pair[1]}" was lost.`,
            evidenceLevel: 'model_inferred',
          };
          lostPairs.push(loss);
          diagnostics.push(loss);
          recordAffected(requirement);
        }
      }
    }
  }

  for (const outline of input.before) {
    if (!matchedBefore.has(outlineKey(outline.path, outline.line))) {
      diagnostics.push({
        code: 'incomplete_trace',
        revision: 'before',
        path: outline.path,
        outlineLine: outline.line,
        reason: 'unmatched_outline',
        message: 'Before-revision outline has no explicit outline match.',
        evidenceLevel: 'model_inferred',
      });
    }
  }

  for (const outline of input.after) {
    if (!matchedAfter.has(outlineKey(outline.path, outline.line))) {
      diagnostics.push({
        code: 'incomplete_trace',
        revision: 'after',
        path: outline.path,
        outlineLine: outline.line,
        reason: 'unmatched_outline',
        message: 'After-revision outline has no explicit outline match.',
        evidenceLevel: 'model_inferred',
      });
    }
  }

  lostPairs.sort(
    (a, b) =>
      compare(a.outlineMatchId, b.outlineMatchId) ||
      compareTargets(a.requirement, b.requirement) ||
      compare(a.columns[0], b.columns[0]) ||
      compare(a.columns[1], b.columns[1]) ||
      compareRowLocations(a.beforeLocations[0]!, b.beforeLocations[0]!),
  );

  diagnostics.sort(
    (a, b) =>
      CODE_ORDER[a.code] - CODE_ORDER[b.code] ||
      compare(a.outlineMatchId ?? '', b.outlineMatchId ?? '') ||
      compare(a.revision ?? '', b.revision ?? '') ||
      compare(a.path ?? '', b.path ?? '') ||
      (a.outlineLine ?? -1) - (b.outlineLine ?? -1) ||
      (a.examplesLine ?? -1) - (b.examplesLine ?? -1) ||
      (a.rowLine ?? -1) - (b.rowLine ?? -1) ||
      compare(a.reason ?? '', b.reason ?? '') ||
      (a.requirement && b.requirement
        ? compareTargets(a.requirement, b.requirement)
        : compare(a.requirement?.identifier ?? '', b.requirement?.identifier ?? '')) ||
      compare(a.columns?.[0] ?? '', b.columns?.[0] ?? '') ||
      compare(a.columns?.[1] ?? '', b.columns?.[1] ?? '') ||
      (a.beforeLocations?.[0] && b.beforeLocations?.[0]
        ? compareRowLocations(a.beforeLocations[0], b.beforeLocations[0])
        : 0),
  );

  const affectedRequirements = [...affectedRequirementsMap.values()].sort(compareTargets);

  return {
    version: GHERKIN_INPUT_PAIR_COVERAGE_VERSION,
    lostPairs,
    diagnostics,
    affectedRequirements,
    summary: {
      matchedOutlineCount,
      comparedPairScopeCount,
      lostCombinationCount: lostPairs.length,
      marginalRetainedLossCount: lostPairs.filter((p) => p.bothMarginalsRetained).length,
      malformedRowCount: diagnostics.filter((d) => d.code === 'malformed_rows').length,
      bindingBlockedCount: diagnostics.filter((d) => d.code === 'binding_blocked').length,
      incompleteTraceCount: diagnostics.filter((d) => d.code === 'incomplete_trace').length,
      missingPairColumnCount: diagnostics.filter((d) => d.code === 'missing_pair_column').length,
      evidenceLevel: 'model_inferred',
    },
  };
}
