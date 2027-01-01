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

/** Offline detection of multi-column (3+) Examples header rotations that leave body cells in place. */
export const GHERKIN_EXAMPLES_HEADER_REORDER_VERSION = '1.0.0';

export type GherkinExamplesHeaderReorderDiagnosticCode =
  'header_rotation' | 'binding_blocked' | 'ambiguous_identity';

export interface GherkinExamplesHeaderReorderDiagnostic {
  readonly code: GherkinExamplesHeaderReorderDiagnosticCode;
  readonly scope: 'outline' | 'block';
  readonly path: string;
  readonly beforeOutlineLine?: number;
  readonly afterOutlineLine?: number;
  readonly beforeExamplesLine?: number;
  readonly afterExamplesLine?: number;
  readonly scenario: string;
  readonly examplesName?: string;
  /** Headers participating in the cycle, canonically rotated to start at the smallest name. */
  readonly cycleHeaders?: readonly string[];
  /** Shared referenced placeholders in the cycle whose effective substitutions changed. */
  readonly affectedPlaceholders?: readonly string[];
  /** Step lines in the after revision referencing the affected placeholders. */
  readonly stepLines?: readonly number[];
  readonly cycleLength?: number;
  readonly comparedRowCount?: number;
  readonly bindingCodes?: readonly GherkinExampleBindingDiagnosticCode[];
  readonly affectedRequirements: readonly AuthorizedRequirementTraceTarget[];
  readonly message: string;
  readonly evidenceLevel: 'model_inferred';
}

export interface GherkinExamplesHeaderReorderInput {
  readonly before: readonly GherkinExampleBindingOutline[];
  readonly after: readonly GherkinExampleBindingOutline[];
  readonly authorizedTargets: readonly AuthorizedRequirementTraceTarget[];
  readonly inventoryComplete: boolean;
}

export interface GherkinExamplesHeaderReorderResult {
  readonly version: typeof GHERKIN_EXAMPLES_HEADER_REORDER_VERSION;
  readonly diagnostics: readonly GherkinExamplesHeaderReorderDiagnostic[];
  readonly affectedRequirements: readonly AuthorizedRequirementTraceTarget[];
  readonly summary: {
    readonly comparedBlockCount: number;
    readonly headerRotationCount: number;
    readonly bindingBlockedCount: number;
    readonly ambiguousIdentityCount: number;
    readonly unresolvedTargetCount: number;
    readonly evidenceLevel: 'model_inferred';
  };
}

const LIMIT = 10000;
const INVALID_INPUT = 'Invalid gherkin examples header reorder input';

const text = (value: unknown, max: number): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= max;
const validKind = (value: unknown): value is RequirementTraceTargetKind =>
  value === 'issue' || value === 'project_requirement';
const validIdentifier = (value: unknown): value is string =>
  text(value, 256) && /^[A-Za-z0-9][A-Za-z0-9_.:/#-]*$/.test(value) && value.includes('/');
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const refKey = (ref: RequirementTraceReference) => JSON.stringify([ref.kind, ref.identifier]);
const outlineIdentityKey = (outline: GherkinExampleBindingOutline) =>
  JSON.stringify([outline.path, outline.name]);
const blockIdentityKey = (block: GherkinExampleBindingBlock) =>
  block.name && block.name.length > 0 ? block.name : '';
const blockKey = (path: string, outlineLine: number, examplesLine: number) =>
  JSON.stringify([path, outlineLine, examplesLine]);

const CODE_ORDER: Record<GherkinExamplesHeaderReorderDiagnosticCode, number> = {
  header_rotation: 0,
  binding_blocked: 1,
  ambiguous_identity: 2,
};

const SCOPE_ORDER: Record<'outline' | 'block', number> = {
  outline: 0,
  block: 1,
};

function compareTargets(a: AuthorizedRequirementTraceTarget, b: AuthorizedRequirementTraceTarget) {
  return (
    compare(a.kind, b.kind) ||
    compare(a.identifier, b.identifier) ||
    compare(a.source ?? '', b.source ?? '')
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

function buildUniqueAuthorizedLookup(
  targets: readonly AuthorizedRequirementTraceTarget[],
): Map<string, AuthorizedRequirementTraceTarget> {
  const byRef = new Map<string, Map<string, AuthorizedRequirementTraceTarget>>();
  for (const target of targets) {
    const key = refKey(target);
    const identity = JSON.stringify([target.kind, target.identifier, target.source ?? null]);
    const bucket = byRef.get(key) ?? new Map<string, AuthorizedRequirementTraceTarget>();
    bucket.set(identity, target);
    byRef.set(key, bucket);
  }

  const unique = new Map<string, AuthorizedRequirementTraceTarget>();
  for (const [key, bucket] of byRef) {
    if (bucket.size === 1) {
      unique.set(key, bucket.values().next().value!);
    }
  }
  return unique;
}

function resolveAuthorizedRequirements(
  references: readonly RequirementTraceReference[],
  uniqueAuthorized: Map<string, AuthorizedRequirementTraceTarget>,
): {
  readonly resolved: AuthorizedRequirementTraceTarget[];
  readonly unresolvedKeys: string[];
} {
  const resolved = new Map<string, AuthorizedRequirementTraceTarget>();
  const unresolvedKeys: string[] = [];
  for (const ref of references) {
    const key = refKey(ref);
    const target = uniqueAuthorized.get(key);
    if (target) {
      resolved.set(key, target);
    } else {
      unresolvedKeys.push(key);
    }
  }
  return {
    resolved: [...resolved.values()].sort(compareTargets),
    unresolvedKeys,
  };
}

function combineRefs(
  ...groups: readonly (readonly RequirementTraceReference[] | undefined)[]
): RequirementTraceReference[] {
  const seen = new Map<string, RequirementTraceReference>();
  for (const group of groups) {
    if (!group) continue;
    for (const ref of group) {
      seen.set(refKey(ref), { kind: ref.kind, identifier: ref.identifier });
    }
  }
  return [...seen.values()];
}

function collectBlockBindingCodes(
  diagnostics: readonly {
    readonly code: GherkinExampleBindingDiagnosticCode;
    readonly path: string;
    readonly outlineLine: number;
    readonly examplesLine: number | null;
  }[],
): Map<string, Set<GherkinExampleBindingDiagnosticCode>> {
  const blocked = new Map<string, Set<GherkinExampleBindingDiagnosticCode>>();
  for (const diag of diagnostics) {
    if (diag.examplesLine === null) continue;
    if (
      diag.code === 'empty_examples' ||
      diag.code === 'duplicate_column' ||
      diag.code === 'missing_placeholder_binding' ||
      diag.code === 'ragged_row'
    ) {
      const key = blockKey(diag.path, diag.outlineLine, diag.examplesLine);
      const set = blocked.get(key) ?? new Set<GherkinExampleBindingDiagnosticCode>();
      set.add(diag.code);
      blocked.set(key, set);
    }
  }
  return blocked;
}

function collectPlaceholderLines(outline: GherkinExampleBindingOutline): Map<string, number[]> {
  const map = new Map<string, Set<number>>();
  for (const step of outline.steps) {
    for (const placeholder of step.placeholders) {
      const lines = map.get(placeholder) ?? new Set<number>();
      lines.add(step.line);
      map.set(placeholder, lines);
    }
  }
  const result = new Map<string, number[]>();
  for (const [placeholder, lines] of map) {
    result.set(
      placeholder,
      [...lines].sort((a, b) => a - b),
    );
  }
  return result;
}

function groupOutlinesByIdentity(
  outlines: readonly GherkinExampleBindingOutline[],
): Map<string, GherkinExampleBindingOutline[]> {
  const map = new Map<string, GherkinExampleBindingOutline[]>();
  for (const outline of outlines) {
    const key = outlineIdentityKey(outline);
    const list = map.get(key) ?? [];
    list.push(outline);
    map.set(key, list);
  }
  return map;
}

function groupBlocksByIdentity(
  blocks: readonly GherkinExampleBindingBlock[],
): Map<string, GherkinExampleBindingBlock[]> {
  const map = new Map<string, GherkinExampleBindingBlock[]>();
  for (const block of blocks) {
    const key = blockIdentityKey(block);
    const list = map.get(key) ?? [];
    list.push(block);
    map.set(key, list);
  }
  return map;
}

function headerIndexMap(headers: readonly string[]): Map<string, number> {
  const map = new Map<string, number>();
  for (let idx = 0; idx < headers.length; idx += 1) {
    const header = headers[idx];
    if (header !== undefined) map.set(header, idx);
  }
  return map;
}

function sameHeaderSet(a: Map<string, number>, b: Map<string, number>): boolean {
  if (a.size !== b.size) return false;
  for (const key of a.keys()) {
    if (!b.has(key)) return false;
  }
  return true;
}

function canonicalizeCycle(cycle: readonly string[]): string[] {
  let minIdx = 0;
  for (let i = 1; i < cycle.length; i += 1) {
    if (compare(cycle[i]!, cycle[minIdx]!) < 0) minIdx = i;
  }
  return [...cycle.slice(minIdx), ...cycle.slice(0, minIdx)];
}

/**
 * Finds all disjoint cycles of length >= 3 in the header-position permutation.
 * In each cycle `[h_0, h_1, ..., h_{m-1}]`, `h_{(k+1) mod m}` now occupies the
 * column index previously held by `h_k`.
 *
 * Cycles of length 1 (unchanged) and length 2 (pairwise column swaps, handled
 * separately by `analyzeGherkinExampleColumnSwaps`) are excluded.
 */
function findRotationCycles(
  beforeHeaders: readonly string[],
  afterHeaders: readonly string[],
  beforeIdx: Map<string, number>,
): string[][] {
  const visited = new Set<string>();
  const cycles: string[][] = [];

  for (const start of beforeHeaders) {
    if (visited.has(start)) continue;
    const cycle: string[] = [];
    let current = start;
    while (!visited.has(current)) {
      visited.add(current);
      cycle.push(current);
      const col = beforeIdx.get(current)!;
      current = afterHeaders[col]!;
    }
    if (cycle.length >= 3) {
      cycles.push(canonicalizeCycle(cycle));
    }
  }

  cycles.sort((a, b) => compare(a[0]!, b[0]!));
  return cycles;
}

function addCount(map: Map<string, number>, key: string): void {
  map.set(key, (map.get(key) ?? 0) + 1);
}

function multisetsEqual(a: Map<string, number>, b: Map<string, number>): boolean {
  if (a.size !== b.size) return false;
  for (const [key, count] of a) {
    if (b.get(key) !== count) return false;
  }
  return true;
}

function buildRowInventoryMultiset(
  block: GherkinExampleBindingBlock,
  cycleCols: readonly number[],
  nonCycleHeaders: readonly string[],
  headerIdx: Map<string, number>,
): Map<string, number> {
  const multiset = new Map<string, number>();
  for (const row of block.rows) {
    const cyclePositional = cycleCols.map((col) => row.cells[col] ?? '');
    const nonCycleKeyed = nonCycleHeaders.map((header) => row.cells[headerIdx.get(header)!] ?? '');
    addCount(multiset, JSON.stringify([cyclePositional, nonCycleKeyed]));
  }
  return multiset;
}

function buildSubstitutionMultiset(
  block: GherkinExampleBindingBlock,
  placeholders: readonly string[],
  headerIdx: Map<string, number>,
): Map<string, number> {
  const multiset = new Map<string, number>();
  for (const row of block.rows) {
    const values = placeholders.map((placeholder) => row.cells[headerIdx.get(placeholder)!] ?? '');
    addCount(multiset, JSON.stringify(values));
  }
  return multiset;
}

/**
 * Detects Scenario Outline edits where three or more Examples headers rotate in
 * one cycle (beyond the pairwise column swap check) while leaving body cells in
 * their previous positions.
 *
 * Builds on `analyzeGherkinExampleBindings` for structural validation and
 * authorized trace link handling. Compares retained blocks with unambiguous
 * identities, unique headers, and equal row inventories while preserving row
 * multiplicity and ignoring harmless simultaneous column moves. All outputs
 * remain capped at `model_inferred` and omit cell contents.
 */
export function analyzeGherkinExamplesHeaderReorders(
  input: GherkinExamplesHeaderReorderInput,
): GherkinExamplesHeaderReorderResult {
  if (
    !input ||
    !Array.isArray(input.before) ||
    !Array.isArray(input.after) ||
    !Array.isArray(input.authorizedTargets) ||
    input.authorizedTargets.length > LIMIT ||
    typeof input.inventoryComplete !== 'boolean'
  ) {
    throw new Error(INVALID_INPUT);
  }

  const projectedTargets = input.authorizedTargets.map(projectAuthorizedTarget);

  const beforeBindings = analyzeGherkinExampleBindings({
    outlines: input.before,
    authorizedTargets: projectedTargets,
    inventoryComplete: input.inventoryComplete,
  });
  const afterBindings = analyzeGherkinExampleBindings({
    outlines: input.after,
    authorizedTargets: projectedTargets,
    inventoryComplete: input.inventoryComplete,
  });

  const uniqueAuthorized = buildUniqueAuthorizedLookup(projectedTargets);
  const beforeBlocked = collectBlockBindingCodes(beforeBindings.diagnostics);
  const afterBlocked = collectBlockBindingCodes(afterBindings.diagnostics);

  const beforeOutlinesById = groupOutlinesByIdentity(input.before);
  const afterOutlinesById = groupOutlinesByIdentity(input.after);
  const allOutlineKeys = new Set([...beforeOutlinesById.keys(), ...afterOutlinesById.keys()]);

  const diagnostics: GherkinExamplesHeaderReorderDiagnostic[] = [];
  const allAffectedRequirements = new Map<string, AuthorizedRequirementTraceTarget>();
  const unresolvedTargetKeys = new Set<string>();

  const recordRequirements = (resolution: {
    readonly resolved: readonly AuthorizedRequirementTraceTarget[];
    readonly unresolvedKeys: readonly string[];
  }) => {
    for (const target of resolution.resolved) {
      allAffectedRequirements.set(refKey(target), target);
    }
    for (const key of resolution.unresolvedKeys) {
      unresolvedTargetKeys.add(key);
    }
  };

  let comparedBlockCount = 0;

  for (const key of [...allOutlineKeys].sort(compare)) {
    const beforeList = beforeOutlinesById.get(key) ?? [];
    const afterList = afterOutlinesById.get(key) ?? [];
    if (beforeList.length === 0 || afterList.length === 0) continue;

    if (beforeList.length > 1 || afterList.length > 1) {
      const refs = combineRefs(
        ...beforeList.map((o) => o.references),
        ...afterList.map((o) => o.references),
      );
      const resolution = resolveAuthorizedRequirements(refs, uniqueAuthorized);
      recordRequirements(resolution);
      const sample = afterList[0] ?? beforeList[0]!;
      diagnostics.push({
        code: 'ambiguous_identity',
        scope: 'outline',
        path: sample.path,
        scenario: sample.name,
        affectedRequirements: resolution.resolved,
        message: 'Outline identity is ambiguous in one or both revisions.',
        evidenceLevel: 'model_inferred',
      });
      continue;
    }

    const beforeOutline = beforeList[0]!;
    const afterOutline = afterList[0]!;
    const beforePlaceholderLines = collectPlaceholderLines(beforeOutline);
    const afterPlaceholderLines = collectPlaceholderLines(afterOutline);

    const beforeBlocksById = groupBlocksByIdentity(beforeOutline.examples);
    const afterBlocksById = groupBlocksByIdentity(afterOutline.examples);
    const allBlockKeys = new Set([...beforeBlocksById.keys(), ...afterBlocksById.keys()]);

    for (const bKey of [...allBlockKeys].sort(compare)) {
      const bBlocks = beforeBlocksById.get(bKey) ?? [];
      const aBlocks = afterBlocksById.get(bKey) ?? [];
      if (bBlocks.length === 0 || aBlocks.length === 0) continue;

      if (bBlocks.length > 1 || aBlocks.length > 1) {
        const refs = combineRefs(
          beforeOutline.references,
          afterOutline.references,
          ...bBlocks.map((b) => b.references),
          ...aBlocks.map((b) => b.references),
        );
        const resolution = resolveAuthorizedRequirements(refs, uniqueAuthorized);
        recordRequirements(resolution);
        const examplesName = bKey.length > 0 ? bKey : undefined;
        diagnostics.push({
          code: 'ambiguous_identity',
          scope: 'block',
          path: afterOutline.path,
          beforeOutlineLine: beforeOutline.line,
          afterOutlineLine: afterOutline.line,
          scenario: afterOutline.name,
          ...(examplesName ? { examplesName } : {}),
          affectedRequirements: resolution.resolved,
          message: 'Examples block identity is ambiguous in one or both revisions.',
          evidenceLevel: 'model_inferred',
        });
        continue;
      }

      const beforeBlock = bBlocks[0]!;
      const afterBlock = aBlocks[0]!;
      const refs = combineRefs(
        beforeOutline.references,
        afterOutline.references,
        beforeBlock.references,
        afterBlock.references,
      );
      const resolution = resolveAuthorizedRequirements(refs, uniqueAuthorized);
      const examplesName = afterBlock.name || beforeBlock.name || undefined;

      const bBlockedCodes = beforeBlocked.get(
        blockKey(beforeOutline.path, beforeOutline.line, beforeBlock.line),
      );
      const aBlockedCodes = afterBlocked.get(
        blockKey(afterOutline.path, afterOutline.line, afterBlock.line),
      );
      if (bBlockedCodes || aBlockedCodes) {
        const codes = new Set<GherkinExampleBindingDiagnosticCode>();
        if (bBlockedCodes) for (const code of bBlockedCodes) codes.add(code);
        if (aBlockedCodes) for (const code of aBlockedCodes) codes.add(code);
        recordRequirements(resolution);
        diagnostics.push({
          code: 'binding_blocked',
          scope: 'block',
          path: afterOutline.path,
          beforeOutlineLine: beforeOutline.line,
          afterOutlineLine: afterOutline.line,
          beforeExamplesLine: beforeBlock.line,
          afterExamplesLine: afterBlock.line,
          scenario: afterOutline.name,
          ...(examplesName ? { examplesName } : {}),
          bindingCodes: [...codes].sort(compare),
          affectedRequirements: resolution.resolved,
          message:
            'Examples block cannot be compared for header rotation due to binding issues in one or both revisions.',
          evidenceLevel: 'model_inferred',
        });
        continue;
      }

      const beforeHeaderIdx = headerIndexMap(beforeBlock.headers);
      const afterHeaderIdx = headerIndexMap(afterBlock.headers);
      if (
        !sameHeaderSet(beforeHeaderIdx, afterHeaderIdx) ||
        beforeBlock.rows.length !== afterBlock.rows.length
      ) {
        continue;
      }

      comparedBlockCount += 1;

      const cycles = findRotationCycles(beforeBlock.headers, afterBlock.headers, beforeHeaderIdx);
      for (const cycle of cycles) {
        const cycleSet = new Set(cycle);
        const affectedPlaceholders = cycle
          .filter(
            (header) => beforePlaceholderLines.has(header) && afterPlaceholderLines.has(header),
          )
          .sort(compare);
        if (affectedPlaceholders.length === 0) continue;

        const cycleCols = cycle.map((header) => beforeHeaderIdx.get(header)!);
        const nonCycleHeaders = beforeBlock.headers
          .filter((header) => !cycleSet.has(header))
          .sort(compare);

        const beforeInventory = buildRowInventoryMultiset(
          beforeBlock,
          cycleCols,
          nonCycleHeaders,
          beforeHeaderIdx,
        );
        const afterInventory = buildRowInventoryMultiset(
          afterBlock,
          cycleCols,
          nonCycleHeaders,
          afterHeaderIdx,
        );
        if (!multisetsEqual(beforeInventory, afterInventory)) continue;

        const beforeSubstitutions = buildSubstitutionMultiset(
          beforeBlock,
          affectedPlaceholders,
          beforeHeaderIdx,
        );
        const afterSubstitutions = buildSubstitutionMultiset(
          afterBlock,
          affectedPlaceholders,
          afterHeaderIdx,
        );
        if (multisetsEqual(beforeSubstitutions, afterSubstitutions)) continue;

        const stepLineSet = new Set<number>();
        for (const placeholder of affectedPlaceholders) {
          for (const line of afterPlaceholderLines.get(placeholder) ?? []) {
            stepLineSet.add(line);
          }
        }
        const stepLines = [...stepLineSet].sort((a, b) => a - b);

        recordRequirements(resolution);
        diagnostics.push({
          code: 'header_rotation',
          scope: 'block',
          path: afterOutline.path,
          beforeOutlineLine: beforeOutline.line,
          afterOutlineLine: afterOutline.line,
          beforeExamplesLine: beforeBlock.line,
          afterExamplesLine: afterBlock.line,
          scenario: afterOutline.name,
          ...(examplesName ? { examplesName } : {}),
          cycleHeaders: cycle,
          affectedPlaceholders,
          stepLines,
          cycleLength: cycle.length,
          comparedRowCount: beforeBlock.rows.length,
          affectedRequirements: resolution.resolved,
          message: `Examples header cycle of length ${cycle.length} changed effective placeholder substitutions across ${beforeBlock.rows.length} row(s) while leaving body cells in their previous positions.`,
          evidenceLevel: 'model_inferred',
        });
      }
    }
  }

  diagnostics.sort(
    (a, b) =>
      CODE_ORDER[a.code] - CODE_ORDER[b.code] ||
      SCOPE_ORDER[a.scope] - SCOPE_ORDER[b.scope] ||
      compare(a.path, b.path) ||
      (a.beforeOutlineLine ?? -1) - (b.beforeOutlineLine ?? -1) ||
      (a.afterOutlineLine ?? -1) - (b.afterOutlineLine ?? -1) ||
      (a.beforeExamplesLine ?? -1) - (b.beforeExamplesLine ?? -1) ||
      (a.afterExamplesLine ?? -1) - (b.afterExamplesLine ?? -1) ||
      compare(a.scenario, b.scenario) ||
      compare(a.examplesName ?? '', b.examplesName ?? '') ||
      compare(a.cycleHeaders?.[0] ?? '', b.cycleHeaders?.[0] ?? ''),
  );

  const affectedRequirements = [...allAffectedRequirements.values()].sort(compareTargets);

  return {
    version: GHERKIN_EXAMPLES_HEADER_REORDER_VERSION,
    diagnostics,
    affectedRequirements,
    summary: {
      comparedBlockCount,
      headerRotationCount: diagnostics.filter((d) => d.code === 'header_rotation').length,
      bindingBlockedCount: diagnostics.filter((d) => d.code === 'binding_blocked').length,
      ambiguousIdentityCount: diagnostics.filter((d) => d.code === 'ambiguous_identity').length,
      unresolvedTargetCount: unresolvedTargetKeys.size,
      evidenceLevel: 'model_inferred',
    },
  };
}
