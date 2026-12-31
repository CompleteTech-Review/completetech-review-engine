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

/** Offline comparison of Scenario Outline example revisions for exchanged column bindings. */
export const GHERKIN_EXAMPLE_COLUMN_SWAP_VERSION = '1.0.0';

export interface GherkinOutlineLocation {
  readonly path: string;
  readonly line: number;
}

export interface GherkinOutlineCorrespondence {
  readonly id: string;
  readonly before: GherkinOutlineLocation;
  readonly after: GherkinOutlineLocation;
}

export interface GherkinExampleBlockCorrespondence {
  readonly id: string;
  readonly outlineId: string;
  readonly beforeExamplesLine: number;
  readonly afterExamplesLine: number;
}

export interface GherkinExampleRowCorrespondence {
  readonly id: string;
  readonly blockId: string;
  readonly beforeRowLine: number;
  readonly afterRowLine: number;
}

export interface GherkinExampleRowLocation {
  readonly rowId: string;
  readonly beforeRowLine: number;
  readonly afterRowLine: number;
}

export type GherkinExampleColumnSwapDiagnosticCode =
  'column_swap' | 'ambiguous_column_swap' | 'incomplete_mapping' | 'binding_blocked';

export interface GherkinExampleColumnSwapDiagnostic {
  readonly code: GherkinExampleColumnSwapDiagnosticCode;
  readonly scope: 'outline' | 'block' | 'row';
  readonly outlineId?: string;
  readonly blockId?: string;
  readonly rowId?: string;
  readonly beforePath?: string;
  readonly afterPath?: string;
  readonly beforeOutlineLine?: number;
  readonly afterOutlineLine?: number;
  readonly beforeExamplesLine?: number;
  readonly afterExamplesLine?: number;
  readonly beforeRowLine?: number;
  readonly afterRowLine?: number;
  readonly scenario?: string;
  readonly examplesName?: string;
  readonly placeholders?: readonly [string, string];
  readonly rowLocations?: readonly GherkinExampleRowLocation[];
  readonly comparedRowCount?: number;
  readonly distinguishingRowCount?: number;
  readonly bindingCodes?: readonly GherkinExampleBindingDiagnosticCode[];
  readonly affectedRequirements: readonly AuthorizedRequirementTraceTarget[];
  readonly message: string;
  readonly evidenceLevel: 'model_inferred';
}

export interface GherkinExampleColumnSwapInput {
  readonly before: readonly GherkinExampleBindingOutline[];
  readonly after: readonly GherkinExampleBindingOutline[];
  readonly authorizedTargets: readonly AuthorizedRequirementTraceTarget[];
  readonly inventoryComplete: boolean;
  readonly outlineCorrespondences: readonly GherkinOutlineCorrespondence[];
  readonly blockCorrespondences: readonly GherkinExampleBlockCorrespondence[];
  readonly rowCorrespondences: readonly GherkinExampleRowCorrespondence[];
}

export interface GherkinExampleColumnSwapResult {
  readonly version: typeof GHERKIN_EXAMPLE_COLUMN_SWAP_VERSION;
  readonly diagnostics: readonly GherkinExampleColumnSwapDiagnostic[];
  readonly affectedRequirements: readonly AuthorizedRequirementTraceTarget[];
  readonly summary: {
    readonly comparedBlockCount: number;
    readonly swapCount: number;
    readonly ambiguousSwapCount: number;
    readonly incompleteMappingCount: number;
    readonly bindingBlockedCount: number;
    readonly evidenceLevel: 'model_inferred';
  };
}

const LIMIT = 10000;
const MAX_PAIR_COMPARISONS = 50000;
const INVALID_INPUT = 'Invalid gherkin example column swap input';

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
const blockKey = (path: string, outlineLine: number, examplesLine: number) =>
  JSON.stringify([path, outlineLine, examplesLine]);
const rowKey = (path: string, outlineLine: number, examplesLine: number, rowLine: number) =>
  JSON.stringify([path, outlineLine, examplesLine, rowLine]);
const refKey = (ref: RequirementTraceReference) => JSON.stringify([ref.kind, ref.identifier]);

const CODE_ORDER: Record<GherkinExampleColumnSwapDiagnosticCode, number> = {
  column_swap: 0,
  ambiguous_column_swap: 1,
  binding_blocked: 2,
  incomplete_mapping: 3,
};

const SCOPE_ORDER: Record<'outline' | 'block' | 'row', number> = {
  outline: 0,
  block: 1,
  row: 2,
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
  )
    throw new Error(INVALID_INPUT);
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
): AuthorizedRequirementTraceTarget[] {
  const resolved = new Map<string, AuthorizedRequirementTraceTarget>();
  for (const ref of references) {
    const key = refKey(ref);
    const target = uniqueAuthorized.get(key);
    if (target) resolved.set(key, target);
  }
  return [...resolved.values()].sort(compareTargets);
}

function collectPlaceholders(outline: GherkinExampleBindingOutline): Set<string> {
  const placeholders = new Set<string>();
  for (const step of outline.steps) {
    for (const placeholder of step.placeholders) {
      placeholders.add(placeholder);
    }
  }
  return placeholders;
}

function headerIndexMap(headers: readonly string[]): Map<string, number> {
  const indices = new Map<string, number>();
  for (let idx = 0; idx < headers.length; idx += 1) {
    const header = headers[idx];
    if (header !== undefined && !indices.has(header)) {
      indices.set(header, idx);
    }
  }
  return indices;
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
    readonly rowLine: number | null;
  }[],
): {
  readonly blockedBlocks: Map<string, Set<GherkinExampleBindingDiagnosticCode>>;
  readonly raggedRows: Set<string>;
} {
  const blockedBlocks = new Map<string, Set<GherkinExampleBindingDiagnosticCode>>();
  const raggedRows = new Set<string>();

  for (const diag of diagnostics) {
    if (diag.examplesLine === null) continue;
    if (diag.code === 'ragged_row' && diag.rowLine !== null) {
      raggedRows.add(rowKey(diag.path, diag.outlineLine, diag.examplesLine, diag.rowLine));
      continue;
    }
    if (
      diag.code === 'empty_examples' ||
      diag.code === 'duplicate_column' ||
      diag.code === 'missing_placeholder_binding'
    ) {
      const key = blockKey(diag.path, diag.outlineLine, diag.examplesLine);
      const set = blockedBlocks.get(key) ?? new Set<GherkinExampleBindingDiagnosticCode>();
      set.add(diag.code);
      blockedBlocks.set(key, set);
    }
  }

  return { blockedBlocks, raggedRows };
}

function validateOutlineLocation(loc: unknown): GherkinOutlineLocation {
  if (!loc || typeof loc !== 'object') throw new Error(INVALID_INPUT);
  const candidate = loc as Partial<GherkinOutlineLocation>;
  if (!pathValid(candidate.path) || !validLine(candidate.line)) throw new Error(INVALID_INPUT);
  return { path: candidate.path, line: candidate.line };
}

function validateOutlineCorrespondences(
  entries: readonly GherkinOutlineCorrespondence[],
): GherkinOutlineCorrespondence[] {
  if (!Array.isArray(entries) || entries.length > LIMIT) throw new Error(INVALID_INPUT);
  const ids = new Set<string>();
  const beforeLocs = new Set<string>();
  const afterLocs = new Set<string>();
  const result: GherkinOutlineCorrespondence[] = [];

  for (const entry of entries) {
    if (!entry || typeof entry !== 'object' || !text(entry.id, 128)) {
      throw new Error(INVALID_INPUT);
    }
    const before = validateOutlineLocation(entry.before);
    const after = validateOutlineLocation(entry.after);
    const bKey = outlineKey(before.path, before.line);
    const aKey = outlineKey(after.path, after.line);
    if (ids.has(entry.id) || beforeLocs.has(bKey) || afterLocs.has(aKey)) {
      throw new Error(INVALID_INPUT);
    }
    ids.add(entry.id);
    beforeLocs.add(bKey);
    afterLocs.add(aKey);
    result.push({ id: entry.id, before, after });
  }

  return result;
}

function validateBlockCorrespondences(
  entries: readonly GherkinExampleBlockCorrespondence[],
  outlineIds: Set<string>,
): GherkinExampleBlockCorrespondence[] {
  if (!Array.isArray(entries) || entries.length > LIMIT) throw new Error(INVALID_INPUT);
  const ids = new Set<string>();
  const beforeLocs = new Set<string>();
  const afterLocs = new Set<string>();
  const result: GherkinExampleBlockCorrespondence[] = [];

  for (const entry of entries) {
    if (
      !entry ||
      typeof entry !== 'object' ||
      !text(entry.id, 128) ||
      !text(entry.outlineId, 128) ||
      !outlineIds.has(entry.outlineId) ||
      !validLine(entry.beforeExamplesLine) ||
      !validLine(entry.afterExamplesLine)
    ) {
      throw new Error(INVALID_INPUT);
    }
    const bKey = JSON.stringify([entry.outlineId, entry.beforeExamplesLine]);
    const aKey = JSON.stringify([entry.outlineId, entry.afterExamplesLine]);
    if (ids.has(entry.id) || beforeLocs.has(bKey) || afterLocs.has(aKey)) {
      throw new Error(INVALID_INPUT);
    }
    ids.add(entry.id);
    beforeLocs.add(bKey);
    afterLocs.add(aKey);
    result.push({
      id: entry.id,
      outlineId: entry.outlineId,
      beforeExamplesLine: entry.beforeExamplesLine,
      afterExamplesLine: entry.afterExamplesLine,
    });
  }

  return result;
}

function validateRowCorrespondences(
  entries: readonly GherkinExampleRowCorrespondence[],
  blockIds: Set<string>,
): GherkinExampleRowCorrespondence[] {
  if (!Array.isArray(entries) || entries.length > LIMIT) throw new Error(INVALID_INPUT);
  const ids = new Set<string>();
  const beforeLocs = new Set<string>();
  const afterLocs = new Set<string>();
  const result: GherkinExampleRowCorrespondence[] = [];

  for (const entry of entries) {
    if (
      !entry ||
      typeof entry !== 'object' ||
      !text(entry.id, 128) ||
      !text(entry.blockId, 128) ||
      !blockIds.has(entry.blockId) ||
      !validLine(entry.beforeRowLine) ||
      !validLine(entry.afterRowLine)
    ) {
      throw new Error(INVALID_INPUT);
    }
    const bKey = JSON.stringify([entry.blockId, entry.beforeRowLine]);
    const aKey = JSON.stringify([entry.blockId, entry.afterRowLine]);
    if (ids.has(entry.id) || beforeLocs.has(bKey) || afterLocs.has(aKey)) {
      throw new Error(INVALID_INPUT);
    }
    ids.add(entry.id);
    beforeLocs.add(bKey);
    afterLocs.add(aKey);
    result.push({
      id: entry.id,
      blockId: entry.blockId,
      beforeRowLine: entry.beforeRowLine,
      afterRowLine: entry.afterRowLine,
    });
  }

  return result;
}

function indexOutlines(
  outlines: readonly GherkinExampleBindingOutline[],
): Map<string, GherkinExampleBindingOutline> {
  const map = new Map<string, GherkinExampleBindingOutline>();
  for (const outline of outlines) {
    const key = outlineKey(outline.path, outline.line);
    if (map.has(key)) throw new Error(INVALID_INPUT);
    map.set(key, outline);
  }
  return map;
}

function indexBlocks(
  outline: GherkinExampleBindingOutline,
): Map<number, GherkinExampleBindingBlock> {
  const map = new Map<number, GherkinExampleBindingBlock>();
  for (const block of outline.examples) {
    if (map.has(block.line)) throw new Error(INVALID_INPUT);
    map.set(block.line, block);
  }
  return map;
}

function indexRows(block: GherkinExampleBindingBlock): Map<number, readonly string[]> {
  const map = new Map<number, readonly string[]>();
  for (const row of block.rows) {
    if (map.has(row.line)) throw new Error(INVALID_INPUT);
    map.set(row.line, row.cells);
  }
  return map;
}

/**
 * Compares two caller-parsed Scenario Outline revisions using explicit stable
 * outline, block, and row correspondences to identify consistent exchanges of
 * placeholder column values without exposing cell contents.
 *
 * Builds on `analyzeGherkinExampleBindings` to exclude blocks blocked by
 * missing bindings, duplicate columns, empty blocks, or ragged rows. All
 * diagnostics remain capped at `model_inferred` and never imply that any
 * scenario executed, passed, or failed.
 */
export function analyzeGherkinExampleColumnSwaps(
  input: GherkinExampleColumnSwapInput,
): GherkinExampleColumnSwapResult {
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
  const uniqueAuthorized = buildUniqueAuthorizedLookup(projectedTargets);

  const outlineMappings = validateOutlineCorrespondences(input.outlineCorrespondences);
  const outlineIds = new Set(outlineMappings.map((m) => m.id));
  const blockMappings = validateBlockCorrespondences(input.blockCorrespondences, outlineIds);
  const blockIds = new Set(blockMappings.map((m) => m.id));
  const rowMappings = validateRowCorrespondences(input.rowCorrespondences, blockIds);

  const beforeOutlines = indexOutlines(input.before);
  const afterOutlines = indexOutlines(input.after);
  const beforeBindingInfo = collectBlockBindingCodes(beforeBindings.diagnostics);
  const afterBindingInfo = collectBlockBindingCodes(afterBindings.diagnostics);

  const blocksByOutline = new Map<string, GherkinExampleBlockCorrespondence[]>();
  for (const mapping of blockMappings) {
    const list = blocksByOutline.get(mapping.outlineId) ?? [];
    list.push(mapping);
    blocksByOutline.set(mapping.outlineId, list);
  }

  const rowsByBlock = new Map<string, GherkinExampleRowCorrespondence[]>();
  for (const mapping of rowMappings) {
    const list = rowsByBlock.get(mapping.blockId) ?? [];
    list.push(mapping);
    rowsByBlock.set(mapping.blockId, list);
  }

  const diagnostics: GherkinExampleColumnSwapDiagnostic[] = [];
  const allAffectedRequirements = new Map<string, AuthorizedRequirementTraceTarget>();
  const recordRequirements = (targets: readonly AuthorizedRequirementTraceTarget[]) => {
    for (const target of targets) {
      allAffectedRequirements.set(refKey(target), target);
    }
  };

  const mappedBeforeOutlines = new Set<string>();
  const mappedAfterOutlines = new Set<string>();
  let comparedBlockCount = 0;
  let pairComparisons = 0;

  for (const outlineMap of outlineMappings) {
    const bOutlineKey = outlineKey(outlineMap.before.path, outlineMap.before.line);
    const aOutlineKey = outlineKey(outlineMap.after.path, outlineMap.after.line);
    mappedBeforeOutlines.add(bOutlineKey);
    mappedAfterOutlines.add(aOutlineKey);

    const beforeOutline = beforeOutlines.get(bOutlineKey);
    const afterOutline = afterOutlines.get(aOutlineKey);

    if (!beforeOutline || !afterOutline) {
      const refs = combineRefs(beforeOutline?.references, afterOutline?.references);
      const affectedRequirements = resolveAuthorizedRequirements(refs, uniqueAuthorized);
      recordRequirements(affectedRequirements);
      const scenario = afterOutline?.name ?? beforeOutline?.name;
      diagnostics.push({
        code: 'incomplete_mapping',
        scope: 'outline',
        outlineId: outlineMap.id,
        beforePath: outlineMap.before.path,
        afterPath: outlineMap.after.path,
        beforeOutlineLine: outlineMap.before.line,
        afterOutlineLine: outlineMap.after.line,
        ...(scenario ? { scenario } : {}),
        affectedRequirements,
        message: 'Outline correspondence references a missing outline in one revision.',
        evidenceLevel: 'model_inferred',
      });
      continue;
    }

    const beforeBlocks = indexBlocks(beforeOutline);
    const afterBlocks = indexBlocks(afterOutline);
    const beforePlaceholders = collectPlaceholders(beforeOutline);
    const afterPlaceholders = collectPlaceholders(afterOutline);
    const outlineBlockMappings = blocksByOutline.get(outlineMap.id) ?? [];

    const mappedBeforeBlocks = new Set<number>();
    const mappedAfterBlocks = new Set<number>();

    for (const blockMap of outlineBlockMappings) {
      mappedBeforeBlocks.add(blockMap.beforeExamplesLine);
      mappedAfterBlocks.add(blockMap.afterExamplesLine);

      const beforeBlock = beforeBlocks.get(blockMap.beforeExamplesLine);
      const afterBlock = afterBlocks.get(blockMap.afterExamplesLine);

      if (!beforeBlock || !afterBlock) {
        const refs = combineRefs(
          beforeOutline.references,
          afterOutline.references,
          beforeBlock?.references,
          afterBlock?.references,
        );
        const affectedRequirements = resolveAuthorizedRequirements(refs, uniqueAuthorized);
        recordRequirements(affectedRequirements);
        diagnostics.push({
          code: 'incomplete_mapping',
          scope: 'block',
          outlineId: outlineMap.id,
          blockId: blockMap.id,
          beforePath: beforeOutline.path,
          afterPath: afterOutline.path,
          beforeOutlineLine: beforeOutline.line,
          afterOutlineLine: afterOutline.line,
          beforeExamplesLine: blockMap.beforeExamplesLine,
          afterExamplesLine: blockMap.afterExamplesLine,
          scenario: afterOutline.name,
          affectedRequirements,
          message: 'Examples block correspondence references a missing block in one revision.',
          evidenceLevel: 'model_inferred',
        });
        continue;
      }

      const refs = combineRefs(
        beforeOutline.references,
        afterOutline.references,
        beforeBlock.references,
        afterBlock.references,
      );
      const affectedRequirements = resolveAuthorizedRequirements(refs, uniqueAuthorized);
      const examplesName = afterBlock.name ?? beforeBlock.name;

      const beforeBlocked = beforeBindingInfo.blockedBlocks.get(
        blockKey(beforeOutline.path, beforeOutline.line, beforeBlock.line),
      );
      const afterBlocked = afterBindingInfo.blockedBlocks.get(
        blockKey(afterOutline.path, afterOutline.line, afterBlock.line),
      );
      if (beforeBlocked || afterBlocked) {
        const bindingCodes = new Set<GherkinExampleBindingDiagnosticCode>();
        if (beforeBlocked) for (const code of beforeBlocked) bindingCodes.add(code);
        if (afterBlocked) for (const code of afterBlocked) bindingCodes.add(code);
        recordRequirements(affectedRequirements);
        diagnostics.push({
          code: 'binding_blocked',
          scope: 'block',
          outlineId: outlineMap.id,
          blockId: blockMap.id,
          beforePath: beforeOutline.path,
          afterPath: afterOutline.path,
          beforeOutlineLine: beforeOutline.line,
          afterOutlineLine: afterOutline.line,
          beforeExamplesLine: beforeBlock.line,
          afterExamplesLine: afterBlock.line,
          scenario: afterOutline.name,
          ...(examplesName ? { examplesName } : {}),
          bindingCodes: [...bindingCodes].sort(compare),
          affectedRequirements,
          message:
            'Examples block cannot be compared for column swaps due to binding issues in one or both revisions.',
          evidenceLevel: 'model_inferred',
        });
        continue;
      }

      const beforeRows = indexRows(beforeBlock);
      const afterRows = indexRows(afterBlock);
      const blockRowMappings = rowsByBlock.get(blockMap.id) ?? [];

      const mappedBeforeRows = new Set<number>();
      const mappedAfterRows = new Set<number>();
      let blockMappingIncomplete = false;
      let blockRagged = false;

      const comparableRows: {
        readonly rowId: string;
        readonly beforeRowLine: number;
        readonly afterRowLine: number;
        readonly beforeCells: readonly string[];
        readonly afterCells: readonly string[];
      }[] = [];

      for (const rowMap of blockRowMappings) {
        mappedBeforeRows.add(rowMap.beforeRowLine);
        mappedAfterRows.add(rowMap.afterRowLine);

        const beforeCells = beforeRows.get(rowMap.beforeRowLine);
        const afterCells = afterRows.get(rowMap.afterRowLine);

        if (!beforeCells || !afterCells) {
          blockMappingIncomplete = true;
          recordRequirements(affectedRequirements);
          diagnostics.push({
            code: 'incomplete_mapping',
            scope: 'row',
            outlineId: outlineMap.id,
            blockId: blockMap.id,
            rowId: rowMap.id,
            beforePath: beforeOutline.path,
            afterPath: afterOutline.path,
            beforeOutlineLine: beforeOutline.line,
            afterOutlineLine: afterOutline.line,
            beforeExamplesLine: beforeBlock.line,
            afterExamplesLine: afterBlock.line,
            beforeRowLine: rowMap.beforeRowLine,
            afterRowLine: rowMap.afterRowLine,
            scenario: afterOutline.name,
            ...(examplesName ? { examplesName } : {}),
            affectedRequirements,
            message: 'Example row correspondence references a missing row in one revision.',
            evidenceLevel: 'model_inferred',
          });
          continue;
        }

        const beforeRagged = beforeBindingInfo.raggedRows.has(
          rowKey(beforeOutline.path, beforeOutline.line, beforeBlock.line, rowMap.beforeRowLine),
        );
        const afterRagged = afterBindingInfo.raggedRows.has(
          rowKey(afterOutline.path, afterOutline.line, afterBlock.line, rowMap.afterRowLine),
        );
        if (beforeRagged || afterRagged) {
          blockRagged = true;
          recordRequirements(affectedRequirements);
          diagnostics.push({
            code: 'binding_blocked',
            scope: 'row',
            outlineId: outlineMap.id,
            blockId: blockMap.id,
            rowId: rowMap.id,
            beforePath: beforeOutline.path,
            afterPath: afterOutline.path,
            beforeOutlineLine: beforeOutline.line,
            afterOutlineLine: afterOutline.line,
            beforeExamplesLine: beforeBlock.line,
            afterExamplesLine: afterBlock.line,
            beforeRowLine: rowMap.beforeRowLine,
            afterRowLine: rowMap.afterRowLine,
            scenario: afterOutline.name,
            ...(examplesName ? { examplesName } : {}),
            bindingCodes: ['ragged_row'],
            affectedRequirements,
            message: 'Example row excluded from column swap comparison because it is ragged.',
            evidenceLevel: 'model_inferred',
          });
          continue;
        }

        comparableRows.push({
          rowId: rowMap.id,
          beforeRowLine: rowMap.beforeRowLine,
          afterRowLine: rowMap.afterRowLine,
          beforeCells,
          afterCells,
        });
      }

      for (const row of beforeBlock.rows) {
        if (!mappedBeforeRows.has(row.line)) {
          blockMappingIncomplete = true;
          recordRequirements(affectedRequirements);
          diagnostics.push({
            code: 'incomplete_mapping',
            scope: 'row',
            outlineId: outlineMap.id,
            blockId: blockMap.id,
            beforePath: beforeOutline.path,
            afterPath: afterOutline.path,
            beforeOutlineLine: beforeOutline.line,
            afterOutlineLine: afterOutline.line,
            beforeExamplesLine: beforeBlock.line,
            afterExamplesLine: afterBlock.line,
            beforeRowLine: row.line,
            scenario: afterOutline.name,
            ...(examplesName ? { examplesName } : {}),
            affectedRequirements,
            message: 'Before-revision example row has no explicit correspondence.',
            evidenceLevel: 'model_inferred',
          });
        }
      }

      for (const row of afterBlock.rows) {
        if (!mappedAfterRows.has(row.line)) {
          blockMappingIncomplete = true;
          recordRequirements(affectedRequirements);
          diagnostics.push({
            code: 'incomplete_mapping',
            scope: 'row',
            outlineId: outlineMap.id,
            blockId: blockMap.id,
            beforePath: beforeOutline.path,
            afterPath: afterOutline.path,
            beforeOutlineLine: beforeOutline.line,
            afterOutlineLine: afterOutline.line,
            beforeExamplesLine: beforeBlock.line,
            afterExamplesLine: afterBlock.line,
            afterRowLine: row.line,
            scenario: afterOutline.name,
            ...(examplesName ? { examplesName } : {}),
            affectedRequirements,
            message: 'After-revision example row has no explicit correspondence.',
            evidenceLevel: 'model_inferred',
          });
        }
      }

      if (blockMappingIncomplete || blockRagged || comparableRows.length === 0) {
        continue;
      }

      const beforeHeaderMap = headerIndexMap(beforeBlock.headers);
      const afterHeaderMap = headerIndexMap(afterBlock.headers);
      const sharedPlaceholders = [...beforePlaceholders]
        .filter(
          (placeholder) =>
            afterPlaceholders.has(placeholder) &&
            beforeHeaderMap.has(placeholder) &&
            afterHeaderMap.has(placeholder),
        )
        .sort(compare);

      comparableRows.sort(
        (a, b) =>
          a.beforeRowLine - b.beforeRowLine ||
          a.afterRowLine - b.afterRowLine ||
          compare(a.rowId, b.rowId),
      );
      const rowLocations: GherkinExampleRowLocation[] = comparableRows.map((row) => ({
        rowId: row.rowId,
        beforeRowLine: row.beforeRowLine,
        afterRowLine: row.afterRowLine,
      }));

      comparedBlockCount += 1;

      const pairCount = (sharedPlaceholders.length * (sharedPlaceholders.length - 1)) / 2;
      pairComparisons += pairCount * comparableRows.length;
      if (pairComparisons > MAX_PAIR_COMPARISONS) {
        throw new Error(INVALID_INPUT);
      }

      for (let i = 0; i < sharedPlaceholders.length; i += 1) {
        const a = sharedPlaceholders[i]!;
        const beforeIdxA = beforeHeaderMap.get(a)!;
        const afterIdxA = afterHeaderMap.get(a)!;

        for (let j = i + 1; j < sharedPlaceholders.length; j += 1) {
          const b = sharedPlaceholders[j]!;
          const beforeIdxB = beforeHeaderMap.get(b)!;
          const afterIdxB = afterHeaderMap.get(b)!;

          let allSwapped = true;
          let distinguishingRowCount = 0;

          for (const row of comparableRows) {
            const beforeA = row.beforeCells[beforeIdxA];
            const beforeB = row.beforeCells[beforeIdxB];
            const afterA = row.afterCells[afterIdxA];
            const afterB = row.afterCells[afterIdxB];

            if (afterA !== beforeB || afterB !== beforeA) {
              allSwapped = false;
              break;
            }
            if (beforeA !== beforeB) {
              distinguishingRowCount += 1;
            }
          }

          if (!allSwapped) continue;

          if (distinguishingRowCount > 0) {
            recordRequirements(affectedRequirements);
            diagnostics.push({
              code: 'column_swap',
              scope: 'block',
              outlineId: outlineMap.id,
              blockId: blockMap.id,
              beforePath: beforeOutline.path,
              afterPath: afterOutline.path,
              beforeOutlineLine: beforeOutline.line,
              afterOutlineLine: afterOutline.line,
              beforeExamplesLine: beforeBlock.line,
              afterExamplesLine: afterBlock.line,
              scenario: afterOutline.name,
              ...(examplesName ? { examplesName } : {}),
              placeholders: [a, b],
              rowLocations,
              comparedRowCount: comparableRows.length,
              distinguishingRowCount,
              affectedRequirements,
              message: `Columns for placeholders "${a}" and "${b}" consistently exchanged values across ${comparableRows.length} row(s).`,
              evidenceLevel: 'model_inferred',
            });
          } else {
            const beforeOrderFlipped = beforeIdxA < beforeIdxB !== afterIdxA < afterIdxB;
            if (beforeOrderFlipped) {
              recordRequirements(affectedRequirements);
              diagnostics.push({
                code: 'ambiguous_column_swap',
                scope: 'block',
                outlineId: outlineMap.id,
                blockId: blockMap.id,
                beforePath: beforeOutline.path,
                afterPath: afterOutline.path,
                beforeOutlineLine: beforeOutline.line,
                afterOutlineLine: afterOutline.line,
                beforeExamplesLine: beforeBlock.line,
                afterExamplesLine: afterBlock.line,
                scenario: afterOutline.name,
                ...(examplesName ? { examplesName } : {}),
                placeholders: [a, b],
                rowLocations,
                comparedRowCount: comparableRows.length,
                distinguishingRowCount: 0,
                affectedRequirements,
                message: `Header order changed for placeholders "${a}" and "${b}", but repeated values cannot disambiguate a swap.`,
                evidenceLevel: 'model_inferred',
              });
            }
          }
        }
      }
    }

    for (const block of beforeOutline.examples) {
      if (!mappedBeforeBlocks.has(block.line)) {
        const refs = combineRefs(beforeOutline.references, block.references);
        const affectedRequirements = resolveAuthorizedRequirements(refs, uniqueAuthorized);
        recordRequirements(affectedRequirements);
        diagnostics.push({
          code: 'incomplete_mapping',
          scope: 'block',
          outlineId: outlineMap.id,
          beforePath: beforeOutline.path,
          afterPath: afterOutline.path,
          beforeOutlineLine: beforeOutline.line,
          afterOutlineLine: afterOutline.line,
          beforeExamplesLine: block.line,
          scenario: beforeOutline.name,
          ...(block.name ? { examplesName: block.name } : {}),
          affectedRequirements,
          message: 'Before-revision Examples block has no explicit correspondence.',
          evidenceLevel: 'model_inferred',
        });
      }
    }

    for (const block of afterOutline.examples) {
      if (!mappedAfterBlocks.has(block.line)) {
        const refs = combineRefs(afterOutline.references, block.references);
        const affectedRequirements = resolveAuthorizedRequirements(refs, uniqueAuthorized);
        recordRequirements(affectedRequirements);
        diagnostics.push({
          code: 'incomplete_mapping',
          scope: 'block',
          outlineId: outlineMap.id,
          beforePath: beforeOutline.path,
          afterPath: afterOutline.path,
          beforeOutlineLine: beforeOutline.line,
          afterOutlineLine: afterOutline.line,
          afterExamplesLine: block.line,
          scenario: afterOutline.name,
          ...(block.name ? { examplesName: block.name } : {}),
          affectedRequirements,
          message: 'After-revision Examples block has no explicit correspondence.',
          evidenceLevel: 'model_inferred',
        });
      }
    }
  }

  for (const outline of input.before) {
    if (!mappedBeforeOutlines.has(outlineKey(outline.path, outline.line))) {
      const affectedRequirements = resolveAuthorizedRequirements(
        outline.references,
        uniqueAuthorized,
      );
      recordRequirements(affectedRequirements);
      diagnostics.push({
        code: 'incomplete_mapping',
        scope: 'outline',
        beforePath: outline.path,
        beforeOutlineLine: outline.line,
        scenario: outline.name,
        affectedRequirements,
        message: 'Before-revision outline has no explicit correspondence.',
        evidenceLevel: 'model_inferred',
      });
    }
  }

  for (const outline of input.after) {
    if (!mappedAfterOutlines.has(outlineKey(outline.path, outline.line))) {
      const affectedRequirements = resolveAuthorizedRequirements(
        outline.references,
        uniqueAuthorized,
      );
      recordRequirements(affectedRequirements);
      diagnostics.push({
        code: 'incomplete_mapping',
        scope: 'outline',
        afterPath: outline.path,
        afterOutlineLine: outline.line,
        scenario: outline.name,
        affectedRequirements,
        message: 'After-revision outline has no explicit correspondence.',
        evidenceLevel: 'model_inferred',
      });
    }
  }

  diagnostics.sort(
    (a, b) =>
      CODE_ORDER[a.code] - CODE_ORDER[b.code] ||
      SCOPE_ORDER[a.scope] - SCOPE_ORDER[b.scope] ||
      compare(a.outlineId ?? '', b.outlineId ?? '') ||
      compare(a.blockId ?? '', b.blockId ?? '') ||
      compare(a.rowId ?? '', b.rowId ?? '') ||
      compare(a.beforePath ?? a.afterPath ?? '', b.beforePath ?? b.afterPath ?? '') ||
      (a.beforeOutlineLine ?? a.afterOutlineLine ?? -1) -
        (b.beforeOutlineLine ?? b.afterOutlineLine ?? -1) ||
      (a.beforeExamplesLine ?? a.afterExamplesLine ?? -1) -
        (b.beforeExamplesLine ?? b.afterExamplesLine ?? -1) ||
      (a.beforeRowLine ?? a.afterRowLine ?? -1) - (b.beforeRowLine ?? b.afterRowLine ?? -1) ||
      compare(a.placeholders?.[0] ?? '', b.placeholders?.[0] ?? '') ||
      compare(a.placeholders?.[1] ?? '', b.placeholders?.[1] ?? ''),
  );

  const affectedRequirements = [...allAffectedRequirements.values()].sort(compareTargets);

  return {
    version: GHERKIN_EXAMPLE_COLUMN_SWAP_VERSION,
    diagnostics,
    affectedRequirements,
    summary: {
      comparedBlockCount,
      swapCount: diagnostics.filter((d) => d.code === 'column_swap').length,
      ambiguousSwapCount: diagnostics.filter((d) => d.code === 'ambiguous_column_swap').length,
      incompleteMappingCount: diagnostics.filter((d) => d.code === 'incomplete_mapping').length,
      bindingBlockedCount: diagnostics.filter((d) => d.code === 'binding_blocked').length,
      evidenceLevel: 'model_inferred',
    },
  };
}
