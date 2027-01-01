import {
  analyzeGherkinExampleBindings,
  type GherkinExampleBindingBlock,
  type GherkinExampleBindingDiagnosticCode,
  type GherkinExampleBindingOutline,
} from './gherkin-example-bindings.js';
import type {
  GherkinExampleBlockCorrespondence,
  GherkinOutlineCorrespondence,
  GherkinOutlineLocation,
} from './gherkin-example-column-swap.js';
import type {
  AuthorizedRequirementTraceTarget,
  RequirementTraceReference,
  RequirementTraceTargetKind,
} from './requirement-trace-links.js';

/** Offline comparison of Scenario Outline revisions for lost distinct placeholder values. */
export const GHERKIN_EXAMPLE_DOMAIN_CONTRACTION_VERSION = '1.0.0';

export type GherkinExampleDomainContractionDiagnosticCode =
  'domain_contraction' | 'incomplete_mapping' | 'binding_blocked';

export interface GherkinExampleDomainContractionLostValue {
  readonly value: string;
  readonly beforeRowLines: readonly number[];
}

export interface GherkinExampleDomainContractionDiagnostic {
  readonly code: GherkinExampleDomainContractionDiagnosticCode;
  readonly scope: 'outline' | 'block' | 'row';
  readonly outlineId?: string;
  readonly blockId?: string;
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
  readonly placeholder?: string;
  readonly beforeRowCount?: number;
  readonly afterRowCount?: number;
  readonly beforeDistinctCount?: number;
  readonly afterDistinctCount?: number;
  readonly lostValues?: readonly GherkinExampleDomainContractionLostValue[];
  readonly bindingCodes?: readonly GherkinExampleBindingDiagnosticCode[];
  readonly affectedRequirements: readonly AuthorizedRequirementTraceTarget[];
  readonly message: string;
  readonly evidenceLevel: 'model_inferred';
}

export interface GherkinExampleDomainContractionInput {
  readonly before: readonly GherkinExampleBindingOutline[];
  readonly after: readonly GherkinExampleBindingOutline[];
  readonly authorizedTargets: readonly AuthorizedRequirementTraceTarget[];
  readonly inventoryComplete: boolean;
  readonly outlineCorrespondences: readonly GherkinOutlineCorrespondence[];
  readonly blockCorrespondences: readonly GherkinExampleBlockCorrespondence[];
}

export interface GherkinExampleDomainContractionResult {
  readonly version: typeof GHERKIN_EXAMPLE_DOMAIN_CONTRACTION_VERSION;
  readonly diagnostics: readonly GherkinExampleDomainContractionDiagnostic[];
  readonly affectedRequirements: readonly AuthorizedRequirementTraceTarget[];
  readonly summary: {
    readonly comparedBlockCount: number;
    readonly contractionCount: number;
    readonly incompleteMappingCount: number;
    readonly bindingBlockedCount: number;
    readonly evidenceLevel: 'model_inferred';
  };
}

const LIMIT = 10000;
const MAX_COLUMN_COMPARISONS = 50000;
const INVALID_INPUT = 'Invalid gherkin example domain contraction input';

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
const refKey = (ref: RequirementTraceReference) => JSON.stringify([ref.kind, ref.identifier]);

const CODE_ORDER: Record<GherkinExampleDomainContractionDiagnosticCode, number> = {
  domain_contraction: 0,
  binding_blocked: 1,
  incomplete_mapping: 2,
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
  readonly raggedRowsByBlock: Map<string, number[]>;
} {
  const blockedBlocks = new Map<string, Set<GherkinExampleBindingDiagnosticCode>>();
  const raggedRowsByBlock = new Map<string, number[]>();

  for (const diag of diagnostics) {
    if (diag.examplesLine === null) continue;
    const bKey = blockKey(diag.path, diag.outlineLine, diag.examplesLine);
    if (diag.code === 'ragged_row' && diag.rowLine !== null) {
      const list = raggedRowsByBlock.get(bKey) ?? [];
      list.push(diag.rowLine);
      raggedRowsByBlock.set(bKey, list);
      continue;
    }
    if (
      diag.code === 'empty_examples' ||
      diag.code === 'duplicate_column' ||
      diag.code === 'missing_placeholder_binding'
    ) {
      const set = blockedBlocks.get(bKey) ?? new Set<GherkinExampleBindingDiagnosticCode>();
      set.add(diag.code);
      blockedBlocks.set(bKey, set);
    }
  }

  for (const lines of raggedRowsByBlock.values()) {
    lines.sort((a, b) => a - b);
  }

  return { blockedBlocks, raggedRowsByBlock };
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
    const rowLines = new Set<number>();
    for (const row of block.rows) {
      if (rowLines.has(row.line)) throw new Error(INVALID_INPUT);
      rowLines.add(row.line);
    }
    map.set(block.line, block);
  }
  return map;
}

/**
 * Compares two caller-parsed Scenario Outline revisions using explicit stable
 * outline and block correspondences to report when a matched `Examples` block
 * keeps the same row count while losing distinct exact values for a referenced
 * placeholder column.
 *
 * Builds on `analyzeGherkinExampleBindings` to exclude blocks blocked by
 * missing bindings, duplicate columns, empty blocks, or ragged rows. Compares
 * exact strings per referenced header within each matched block independently
 * and never infers semantic equivalence or implies that any scenario ran.
 */
export function analyzeGherkinExampleDomainContractions(
  input: GherkinExampleDomainContractionInput,
): GherkinExampleDomainContractionResult {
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

  const diagnostics: GherkinExampleDomainContractionDiagnostic[] = [];
  const allAffectedRequirements = new Map<string, AuthorizedRequirementTraceTarget>();
  const recordRequirements = (targets: readonly AuthorizedRequirementTraceTarget[]) => {
    for (const target of targets) {
      allAffectedRequirements.set(refKey(target), target);
    }
  };

  const mappedBeforeOutlines = new Set<string>();
  const mappedAfterOutlines = new Set<string>();
  let comparedBlockCount = 0;
  let columnComparisons = 0;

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
      const beforeBKey = blockKey(beforeOutline.path, beforeOutline.line, beforeBlock.line);
      const afterBKey = blockKey(afterOutline.path, afterOutline.line, afterBlock.line);

      const beforeBlocked = beforeBindingInfo.blockedBlocks.get(beforeBKey);
      const afterBlocked = afterBindingInfo.blockedBlocks.get(afterBKey);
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
            'Examples block cannot be compared for domain contraction due to binding issues in one or both revisions.',
          evidenceLevel: 'model_inferred',
        });
        continue;
      }

      const beforeRagged = beforeBindingInfo.raggedRowsByBlock.get(beforeBKey) ?? [];
      const afterRagged = afterBindingInfo.raggedRowsByBlock.get(afterBKey) ?? [];
      if (beforeRagged.length > 0 || afterRagged.length > 0) {
        recordRequirements(affectedRequirements);
        for (const beforeRowLine of beforeRagged) {
          diagnostics.push({
            code: 'binding_blocked',
            scope: 'row',
            outlineId: outlineMap.id,
            blockId: blockMap.id,
            beforePath: beforeOutline.path,
            afterPath: afterOutline.path,
            beforeOutlineLine: beforeOutline.line,
            afterOutlineLine: afterOutline.line,
            beforeExamplesLine: beforeBlock.line,
            afterExamplesLine: afterBlock.line,
            beforeRowLine,
            scenario: afterOutline.name,
            ...(examplesName ? { examplesName } : {}),
            bindingCodes: ['ragged_row'],
            affectedRequirements,
            message:
              'Examples block excluded from domain contraction comparison due to a ragged row in the before revision.',
            evidenceLevel: 'model_inferred',
          });
        }
        for (const afterRowLine of afterRagged) {
          diagnostics.push({
            code: 'binding_blocked',
            scope: 'row',
            outlineId: outlineMap.id,
            blockId: blockMap.id,
            beforePath: beforeOutline.path,
            afterPath: afterOutline.path,
            beforeOutlineLine: beforeOutline.line,
            afterOutlineLine: afterOutline.line,
            beforeExamplesLine: beforeBlock.line,
            afterExamplesLine: afterBlock.line,
            afterRowLine,
            scenario: afterOutline.name,
            ...(examplesName ? { examplesName } : {}),
            bindingCodes: ['ragged_row'],
            affectedRequirements,
            message:
              'Examples block excluded from domain contraction comparison due to a ragged row in the after revision.',
            evidenceLevel: 'model_inferred',
          });
        }
        continue;
      }

      comparedBlockCount += 1;

      const beforeRowCount = beforeBlock.rows.length;
      const afterRowCount = afterBlock.rows.length;
      if (beforeRowCount === 0 || beforeRowCount !== afterRowCount) {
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

      columnComparisons += sharedPlaceholders.length * (beforeRowCount + afterRowCount);
      if (columnComparisons > MAX_COLUMN_COMPARISONS) {
        throw new Error(INVALID_INPUT);
      }

      for (const placeholder of sharedPlaceholders) {
        const beforeIdx = beforeHeaderMap.get(placeholder)!;
        const afterIdx = afterHeaderMap.get(placeholder)!;

        const beforeValues = new Map<string, number[]>();
        for (const row of beforeBlock.rows) {
          const value = row.cells[beforeIdx]!;
          const lines = beforeValues.get(value) ?? [];
          lines.push(row.line);
          beforeValues.set(value, lines);
        }

        const afterValues = new Set<string>();
        for (const row of afterBlock.rows) {
          afterValues.add(row.cells[afterIdx]!);
        }

        if (afterValues.size >= beforeValues.size) {
          continue;
        }

        const lostValues: GherkinExampleDomainContractionLostValue[] = [];
        for (const [value, lines] of beforeValues) {
          if (!afterValues.has(value)) {
            lostValues.push({
              value,
              beforeRowLines: [...lines].sort((a, b) => a - b),
            });
          }
        }
        lostValues.sort((a, b) => compare(a.value, b.value));

        recordRequirements(affectedRequirements);
        diagnostics.push({
          code: 'domain_contraction',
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
          placeholder,
          beforeRowCount,
          afterRowCount,
          beforeDistinctCount: beforeValues.size,
          afterDistinctCount: afterValues.size,
          lostValues,
          affectedRequirements,
          message: `Placeholder "${placeholder}" kept ${beforeRowCount} row(s) but dropped from ${beforeValues.size} to ${afterValues.size} distinct exact value(s).`,
          evidenceLevel: 'model_inferred',
        });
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
          afterPath: beforeOutline.path,
          beforeOutlineLine: beforeOutline.line,
          afterOutlineLine: beforeOutline.line,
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
          beforePath: afterOutline.path,
          afterPath: afterOutline.path,
          beforeOutlineLine: afterOutline.line,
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
      compare(a.beforePath ?? a.afterPath ?? '', b.beforePath ?? b.afterPath ?? '') ||
      (a.beforeOutlineLine ?? a.afterOutlineLine ?? -1) -
        (b.beforeOutlineLine ?? b.afterOutlineLine ?? -1) ||
      (a.beforeExamplesLine ?? a.afterExamplesLine ?? -1) -
        (b.beforeExamplesLine ?? b.afterExamplesLine ?? -1) ||
      (a.beforeRowLine ?? a.afterRowLine ?? -1) - (b.beforeRowLine ?? b.afterRowLine ?? -1) ||
      compare(a.placeholder ?? '', b.placeholder ?? ''),
  );

  const affectedRequirements = [...allAffectedRequirements.values()].sort(compareTargets);

  return {
    version: GHERKIN_EXAMPLE_DOMAIN_CONTRACTION_VERSION,
    diagnostics,
    affectedRequirements,
    summary: {
      comparedBlockCount,
      contractionCount: diagnostics.filter((d) => d.code === 'domain_contraction').length,
      incompleteMappingCount: diagnostics.filter((d) => d.code === 'incomplete_mapping').length,
      bindingBlockedCount: diagnostics.filter((d) => d.code === 'binding_blocked').length,
      evidenceLevel: 'model_inferred',
    },
  };
}
