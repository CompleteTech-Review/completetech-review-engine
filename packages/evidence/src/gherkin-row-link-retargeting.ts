import {
  analyzeGherkinExampleBindings,
  type GherkinExampleBindingCoverageTarget,
  type GherkinExampleBindingDiagnostic,
  type GherkinExampleBindingDiagnosticCode,
  type GherkinExampleBindingOutline,
  type GherkinUsableExampleRow,
} from './gherkin-example-bindings.js';
import type {
  AuthorizedRequirementTraceTarget,
  RequirementTraceReference,
  RequirementTraceTargetKind,
} from './requirement-trace-links.js';

/** Offline detection of Scenario Outline row requirement-link retargeting across revisions. */
export const GHERKIN_ROW_LINK_RETARGETING_VERSION = '1.0.0';

export interface GherkinExampleRowLocation {
  readonly path: string;
  readonly outlineLine: number;
  readonly examplesLine: number;
  readonly rowLine: number;
}

export interface GherkinResolvedRowLocation extends GherkinExampleRowLocation {
  readonly scenario: string;
  readonly examplesName?: string;
}

export interface GherkinRowCorrespondence {
  readonly before: GherkinExampleRowLocation;
  readonly after: GherkinExampleRowLocation;
}

export interface GherkinRowLinkRevision {
  readonly outlines: readonly GherkinExampleBindingOutline[];
  readonly authorizedTargets: readonly AuthorizedRequirementTraceTarget[];
  readonly inventoryComplete: boolean;
}

export type GherkinReferenceOrigin = 'outline' | 'examples_block' | 'both';

export type GherkinTargetResolutionStatus = 'resolved' | 'ambiguous' | 'missing' | 'unknown';

export type GherkinRequirementCoverageStatus =
  GherkinExampleBindingCoverageTarget['status'] | 'missing' | 'unknown';

export interface GherkinRemovedRowTarget {
  readonly kind: RequirementTraceTargetKind;
  readonly identifier: string;
  readonly beforeOrigin: GherkinReferenceOrigin;
  readonly before: GherkinResolvedRowLocation;
  readonly after: GherkinResolvedRowLocation;
  readonly beforeTargetStatus: GherkinTargetResolutionStatus;
  readonly afterTargetStatus: GherkinTargetResolutionStatus;
  readonly afterHasUsableRows: boolean;
  readonly evidenceLevel: 'model_inferred';
}

export interface GherkinAddedRowTarget {
  readonly kind: RequirementTraceTargetKind;
  readonly identifier: string;
  readonly afterOrigin: GherkinReferenceOrigin;
  readonly before: GherkinResolvedRowLocation;
  readonly after: GherkinResolvedRowLocation;
  readonly beforeTargetStatus: GherkinTargetResolutionStatus;
  readonly afterTargetStatus: GherkinTargetResolutionStatus;
  readonly beforeHasUsableRows: boolean;
  readonly evidenceLevel: 'model_inferred';
}

export interface GherkinRetainedRowTarget {
  readonly kind: RequirementTraceTargetKind;
  readonly identifier: string;
  readonly beforeOrigin: GherkinReferenceOrigin;
  readonly afterOrigin: GherkinReferenceOrigin;
  readonly originChanged: boolean;
  readonly before: GherkinResolvedRowLocation;
  readonly after: GherkinResolvedRowLocation;
  readonly beforeTargetStatus: GherkinTargetResolutionStatus;
  readonly afterTargetStatus: GherkinTargetResolutionStatus;
  readonly evidenceLevel: 'model_inferred';
}

export interface GherkinRowLinkComparison {
  readonly before: GherkinResolvedRowLocation;
  readonly after: GherkinResolvedRowLocation;
  readonly removed: readonly GherkinRemovedRowTarget[];
  readonly added: readonly GherkinAddedRowTarget[];
  readonly retained: readonly GherkinRetainedRowTarget[];
  readonly evidenceLevel: 'model_inferred';
}

export interface GherkinAmbiguousRowMapping {
  readonly side: 'before' | 'after';
  readonly location: GherkinExampleRowLocation;
  readonly candidates: readonly GherkinExampleRowLocation[];
  readonly evidenceLevel: 'model_inferred';
}

export interface GherkinUnmatchedRowCorrespondence {
  readonly before: GherkinExampleRowLocation;
  readonly after: GherkinExampleRowLocation;
  readonly beforeUsable: boolean;
  readonly afterUsable: boolean;
  readonly beforeDiagnosticCodes: readonly GherkinExampleBindingDiagnosticCode[];
  readonly afterDiagnosticCodes: readonly GherkinExampleBindingDiagnosticCode[];
  readonly evidenceLevel: 'model_inferred';
}

export interface GherkinLostExampleRequirement {
  readonly kind: RequirementTraceTargetKind;
  readonly identifier: string;
  readonly beforeUsableRowCount: number;
  readonly afterUsableRowCount: number;
  readonly beforeCoverageStatus: GherkinRequirementCoverageStatus;
  readonly afterCoverageStatus: GherkinRequirementCoverageStatus;
  readonly lostExamples: readonly GherkinRemovedRowTarget[];
  readonly gainedExamples: readonly GherkinAddedRowTarget[];
  readonly evidenceLevel: 'model_inferred';
}

const LIMIT = 10000;
const INVALID_INPUT = 'Invalid gherkin row link retargeting input';

const text = (value: unknown, max: number): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= max;
const pathValid = (value: unknown): value is string =>
  text(value, 512) && /^(?!\/)(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9_./-]+$/.test(value);
const validLine = (value: unknown): value is number =>
  Number.isSafeInteger(value) && (value as number) >= 1;
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const refKey = (ref: RequirementTraceReference) => JSON.stringify([ref.kind, ref.identifier]);
const locationKey = (loc: GherkinExampleRowLocation) =>
  JSON.stringify([loc.path, loc.outlineLine, loc.examplesLine, loc.rowLine]);

const CODE_ORDER: Record<GherkinExampleBindingDiagnosticCode, number> = {
  no_examples: 0,
  empty_examples: 1,
  duplicate_column: 2,
  missing_placeholder_binding: 3,
  ragged_row: 4,
};

function compareLocation(a: GherkinExampleRowLocation, b: GherkinExampleRowLocation): number {
  return (
    compare(a.path, b.path) ||
    a.outlineLine - b.outlineLine ||
    a.examplesLine - b.examplesLine ||
    a.rowLine - b.rowLine
  );
}

function projectLocation(value: unknown): GherkinExampleRowLocation {
  if (!value || typeof value !== 'object') throw new Error(INVALID_INPUT);
  const candidate = value as Partial<GherkinExampleRowLocation>;
  if (
    !pathValid(candidate.path) ||
    !validLine(candidate.outlineLine) ||
    !validLine(candidate.examplesLine) ||
    !validLine(candidate.rowLine)
  )
    throw new Error(INVALID_INPUT);
  return {
    path: candidate.path,
    outlineLine: candidate.outlineLine,
    examplesLine: candidate.examplesLine,
    rowLine: candidate.rowLine,
  };
}

function resolvedLocation(row: GherkinUsableExampleRow): GherkinResolvedRowLocation {
  return {
    path: row.path,
    outlineLine: row.outlineLine,
    examplesLine: row.examplesLine,
    rowLine: row.rowLine,
    scenario: row.scenario,
    ...(row.examplesName ? { examplesName: row.examplesName } : {}),
  };
}

function originOf(inOutline: boolean, inBlock: boolean): GherkinReferenceOrigin {
  if (inOutline && inBlock) return 'both';
  if (inOutline) return 'outline';
  return 'examples_block';
}

interface IndexedRevision {
  readonly analysis: ReturnType<typeof analyzeGherkinExampleBindings>;
  readonly usableByKey: Map<string, GherkinUsableExampleRow>;
  readonly originsByRowKey: Map<string, Map<string, GherkinReferenceOrigin>>;
  readonly usableRowCountByRef: Map<string, number>;
  readonly targetStatusByRef: Map<string, GherkinTargetResolutionStatus>;
  readonly coverageStatusByRef: Map<string, GherkinRequirementCoverageStatus>;
  readonly diagnostics: readonly GherkinExampleBindingDiagnostic[];
  readonly inventoryComplete: boolean;
}

function buildTargetStatusMap(
  authorizedTargets: readonly AuthorizedRequirementTraceTarget[],
  inventoryComplete: boolean,
): Map<string, GherkinTargetResolutionStatus> {
  const uniqueSources = new Map<string, Set<string>>();
  for (const target of authorizedTargets) {
    const key = refKey(target);
    let sources = uniqueSources.get(key);
    if (!sources) {
      sources = new Set<string>();
      uniqueSources.set(key, sources);
    }
    sources.add(JSON.stringify(target.source ?? null));
  }
  const statuses = new Map<string, GherkinTargetResolutionStatus>();
  for (const [key, sources] of uniqueSources) {
    statuses.set(key, sources.size > 1 ? 'ambiguous' : 'resolved');
  }
  // Absent keys resolve to 'missing' or 'unknown' via targetStatusFor().
  void inventoryComplete;
  return statuses;
}

function targetStatusFor(indexed: IndexedRevision, key: string): GherkinTargetResolutionStatus {
  return indexed.targetStatusByRef.get(key) ?? (indexed.inventoryComplete ? 'missing' : 'unknown');
}

function coverageStatusFor(
  indexed: IndexedRevision,
  key: string,
): GherkinRequirementCoverageStatus {
  return (
    indexed.coverageStatusByRef.get(key) ?? (indexed.inventoryComplete ? 'missing' : 'unknown')
  );
}

function collectRowOrigins(
  outlines: readonly GherkinExampleBindingOutline[],
): Map<string, Map<string, GherkinReferenceOrigin>> {
  const byRow = new Map<string, Map<string, GherkinReferenceOrigin>>();
  for (const outline of outlines) {
    const outlineKeys = new Set<string>(outline.references.map(refKey));
    for (const block of outline.examples) {
      const blockKeys = new Set<string>((block.references ?? []).map(refKey));
      const allKeys = new Set<string>([...outlineKeys, ...blockKeys]);
      const origins = new Map<string, GherkinReferenceOrigin>();
      for (const key of allKeys) {
        origins.set(key, originOf(outlineKeys.has(key), blockKeys.has(key)));
      }
      for (const row of block.rows) {
        const key = locationKey({
          path: outline.path,
          outlineLine: outline.line,
          examplesLine: block.line,
          rowLine: row.line,
        });
        byRow.set(key, origins);
      }
    }
  }
  return byRow;
}

function diagnosticCodesFor(
  diagnostics: readonly GherkinExampleBindingDiagnostic[],
  location: GherkinExampleRowLocation,
): GherkinExampleBindingDiagnosticCode[] {
  const codes = new Set<GherkinExampleBindingDiagnosticCode>();
  for (const diag of diagnostics) {
    if (diag.path !== location.path || diag.outlineLine !== location.outlineLine) continue;
    if (diag.examplesLine !== null && diag.examplesLine !== location.examplesLine) continue;
    if (diag.rowLine !== null && diag.rowLine !== location.rowLine) continue;
    codes.add(diag.code);
  }
  return [...codes].sort((a, b) => CODE_ORDER[a] - CODE_ORDER[b]);
}

function indexRevision(revision: GherkinRowLinkRevision): IndexedRevision {
  if (!revision || typeof revision !== 'object') throw new Error(INVALID_INPUT);
  const analysis = analyzeGherkinExampleBindings({
    outlines: revision.outlines,
    authorizedTargets: revision.authorizedTargets,
    inventoryComplete: revision.inventoryComplete,
  });

  const usableByKey = new Map<string, GherkinUsableExampleRow>();
  const usableRowCountByRef = new Map<string, number>();
  for (const row of analysis.usableRows) {
    usableByKey.set(locationKey(row), row);
    for (const ref of row.references) {
      const key = refKey(ref);
      usableRowCountByRef.set(key, (usableRowCountByRef.get(key) ?? 0) + 1);
    }
  }

  const originsByRowKey = collectRowOrigins(revision.outlines);
  const targetStatusByRef = buildTargetStatusMap(
    revision.authorizedTargets,
    revision.inventoryComplete,
  );
  const coverageStatusByRef = new Map<string, GherkinRequirementCoverageStatus>();
  for (const target of analysis.coverage.targets) {
    coverageStatusByRef.set(refKey(target), target.status);
  }

  return {
    analysis,
    usableByKey,
    originsByRowKey,
    usableRowCountByRef,
    targetStatusByRef,
    coverageStatusByRef,
    diagnostics: analysis.diagnostics,
    inventoryComplete: revision.inventoryComplete,
  };
}

/**
 * Compares the effective requirement references of corresponding usable Scenario
 * Outline example rows across two revisions using explicit caller-supplied row
 * correspondence. Never infers row identity from row order or titles.
 *
 * Separates references inherited from the outline from those added on an
 * Examples block, reports removed and newly attached targets with both source
 * locations, and surfaces requirements that still have usable rows in `after`
 * but lost specific demonstrating examples.
 *
 * All outputs remain capped at `model_inferred` and never imply that any
 * scenario executed or passed.
 */
export function analyzeGherkinRowLinkRetargeting(input: {
  readonly before: GherkinRowLinkRevision;
  readonly after: GherkinRowLinkRevision;
  readonly correspondences: readonly GherkinRowCorrespondence[];
}) {
  if (!input || !Array.isArray(input.correspondences) || input.correspondences.length > LIMIT)
    throw new Error(INVALID_INPUT);

  const beforeIdx = indexRevision(input.before);
  const afterIdx = indexRevision(input.after);

  // Deduplicate exact identical (before, after) pairs.
  const uniquePairs = new Map<string, GherkinRowCorrespondence>();
  for (const rawPair of input.correspondences) {
    if (!rawPair || typeof rawPair !== 'object') throw new Error(INVALID_INPUT);
    const before = projectLocation(rawPair.before);
    const after = projectLocation(rawPair.after);
    const key = `${locationKey(before)}=>${locationKey(after)}`;
    uniquePairs.set(key, { before, after });
  }

  const byBefore = new Map<string, GherkinExampleRowLocation[]>();
  const byAfter = new Map<string, GherkinExampleRowLocation[]>();
  for (const pair of uniquePairs.values()) {
    const bKey = locationKey(pair.before);
    const aKey = locationKey(pair.after);
    const afterList = byBefore.get(bKey) ?? [];
    afterList.push(pair.after);
    byBefore.set(bKey, afterList);
    const beforeList = byAfter.get(aKey) ?? [];
    beforeList.push(pair.before);
    byAfter.set(aKey, beforeList);
  }

  const ambiguousMappings: GherkinAmbiguousRowMapping[] = [];
  const ambiguousBeforeKeys = new Set<string>();
  const ambiguousAfterKeys = new Set<string>();

  for (const [bKey, candidates] of byBefore) {
    if (candidates.length > 1) {
      ambiguousBeforeKeys.add(bKey);
      const firstPair = [...uniquePairs.values()].find((p) => locationKey(p.before) === bKey)!;
      ambiguousMappings.push({
        side: 'before',
        location: firstPair.before,
        candidates: [...candidates].sort(compareLocation),
        evidenceLevel: 'model_inferred',
      });
    }
  }

  for (const [aKey, candidates] of byAfter) {
    if (candidates.length > 1) {
      ambiguousAfterKeys.add(aKey);
      const firstPair = [...uniquePairs.values()].find((p) => locationKey(p.after) === aKey)!;
      ambiguousMappings.push({
        side: 'after',
        location: firstPair.after,
        candidates: [...candidates].sort(compareLocation),
        evidenceLevel: 'model_inferred',
      });
    }
  }

  ambiguousMappings.sort(
    (a, b) => compare(a.side, b.side) || compareLocation(a.location, b.location),
  );

  const unmatchedCorrespondences: GherkinUnmatchedRowCorrespondence[] = [];
  const comparisons: GherkinRowLinkComparison[] = [];
  const removedTargets: GherkinRemovedRowTarget[] = [];
  const addedTargets: GherkinAddedRowTarget[] = [];

  const sortedPairs = [...uniquePairs.values()].sort(
    (a, b) => compareLocation(a.before, b.before) || compareLocation(a.after, b.after),
  );

  for (const pair of sortedPairs) {
    const bKey = locationKey(pair.before);
    const aKey = locationKey(pair.after);
    if (ambiguousBeforeKeys.has(bKey) || ambiguousAfterKeys.has(aKey)) continue;

    const beforeRow = beforeIdx.usableByKey.get(bKey);
    const afterRow = afterIdx.usableByKey.get(aKey);

    if (!beforeRow || !afterRow) {
      unmatchedCorrespondences.push({
        before: pair.before,
        after: pair.after,
        beforeUsable: Boolean(beforeRow),
        afterUsable: Boolean(afterRow),
        beforeDiagnosticCodes: beforeRow
          ? []
          : diagnosticCodesFor(beforeIdx.diagnostics, pair.before),
        afterDiagnosticCodes: afterRow ? [] : diagnosticCodesFor(afterIdx.diagnostics, pair.after),
        evidenceLevel: 'model_inferred',
      });
      continue;
    }

    const beforeLoc = resolvedLocation(beforeRow);
    const afterLoc = resolvedLocation(afterRow);
    const beforeOrigins = beforeIdx.originsByRowKey.get(bKey) ?? new Map();
    const afterOrigins = afterIdx.originsByRowKey.get(aKey) ?? new Map();

    const beforeRefs = new Map<string, RequirementTraceReference>();
    for (const ref of beforeRow.references) beforeRefs.set(refKey(ref), ref);
    const afterRefs = new Map<string, RequirementTraceReference>();
    for (const ref of afterRow.references) afterRefs.set(refKey(ref), ref);

    const removed: GherkinRemovedRowTarget[] = [];
    const added: GherkinAddedRowTarget[] = [];
    const retained: GherkinRetainedRowTarget[] = [];

    for (const [key, ref] of [...beforeRefs].sort(([a], [b]) => compare(a, b))) {
      const beforeOrigin = beforeOrigins.get(key) ?? 'outline';
      if (!afterRefs.has(key)) {
        const entry: GherkinRemovedRowTarget = {
          kind: ref.kind,
          identifier: ref.identifier,
          beforeOrigin,
          before: beforeLoc,
          after: afterLoc,
          beforeTargetStatus: targetStatusFor(beforeIdx, key),
          afterTargetStatus: targetStatusFor(afterIdx, key),
          afterHasUsableRows: (afterIdx.usableRowCountByRef.get(key) ?? 0) > 0,
          evidenceLevel: 'model_inferred',
        };
        removed.push(entry);
        removedTargets.push(entry);
      } else {
        const afterOrigin = afterOrigins.get(key) ?? 'outline';
        retained.push({
          kind: ref.kind,
          identifier: ref.identifier,
          beforeOrigin,
          afterOrigin,
          originChanged: beforeOrigin !== afterOrigin,
          before: beforeLoc,
          after: afterLoc,
          beforeTargetStatus: targetStatusFor(beforeIdx, key),
          afterTargetStatus: targetStatusFor(afterIdx, key),
          evidenceLevel: 'model_inferred',
        });
      }
    }

    for (const [key, ref] of [...afterRefs].sort(([a], [b]) => compare(a, b))) {
      if (!beforeRefs.has(key)) {
        const afterOrigin = afterOrigins.get(key) ?? 'outline';
        const entry: GherkinAddedRowTarget = {
          kind: ref.kind,
          identifier: ref.identifier,
          afterOrigin,
          before: beforeLoc,
          after: afterLoc,
          beforeTargetStatus: targetStatusFor(beforeIdx, key),
          afterTargetStatus: targetStatusFor(afterIdx, key),
          beforeHasUsableRows: (beforeIdx.usableRowCountByRef.get(key) ?? 0) > 0,
          evidenceLevel: 'model_inferred',
        };
        added.push(entry);
        addedTargets.push(entry);
      }
    }

    comparisons.push({
      before: beforeLoc,
      after: afterLoc,
      removed,
      added,
      retained,
      evidenceLevel: 'model_inferred',
    });
  }

  removedTargets.sort(
    (a, b) =>
      compare(a.kind, b.kind) ||
      compare(a.identifier, b.identifier) ||
      compareLocation(a.before, b.before) ||
      compareLocation(a.after, b.after),
  );
  addedTargets.sort(
    (a, b) =>
      compare(a.kind, b.kind) ||
      compare(a.identifier, b.identifier) ||
      compareLocation(a.before, b.before) ||
      compareLocation(a.after, b.after),
  );

  const removedByRef = new Map<string, GherkinRemovedRowTarget[]>();
  for (const item of removedTargets) {
    const key = refKey(item);
    const list = removedByRef.get(key) ?? [];
    list.push(item);
    removedByRef.set(key, list);
  }

  const addedByRef = new Map<string, GherkinAddedRowTarget[]>();
  for (const item of addedTargets) {
    const key = refKey(item);
    const list = addedByRef.get(key) ?? [];
    list.push(item);
    addedByRef.set(key, list);
  }

  const lostExampleRequirements: GherkinLostExampleRequirement[] = [];
  for (const [key, lostExamples] of [...removedByRef].sort(([a], [b]) => compare(a, b))) {
    const afterUsableRowCount = afterIdx.usableRowCountByRef.get(key) ?? 0;
    if (afterUsableRowCount === 0) continue;
    const sample = lostExamples[0]!;
    lostExampleRequirements.push({
      kind: sample.kind,
      identifier: sample.identifier,
      beforeUsableRowCount: beforeIdx.usableRowCountByRef.get(key) ?? 0,
      afterUsableRowCount,
      beforeCoverageStatus: coverageStatusFor(beforeIdx, key),
      afterCoverageStatus: coverageStatusFor(afterIdx, key),
      lostExamples,
      gainedExamples: addedByRef.get(key) ?? [],
      evidenceLevel: 'model_inferred',
    });
  }

  return {
    version: GHERKIN_ROW_LINK_RETARGETING_VERSION,
    beforeInventoryComplete: beforeIdx.inventoryComplete,
    afterInventoryComplete: afterIdx.inventoryComplete,
    beforeCoverage: beforeIdx.analysis.coverage,
    afterCoverage: afterIdx.analysis.coverage,
    comparisons,
    removedTargets,
    addedTargets,
    lostExampleRequirements,
    ambiguousMappings,
    unmatchedCorrespondences,
  };
}
