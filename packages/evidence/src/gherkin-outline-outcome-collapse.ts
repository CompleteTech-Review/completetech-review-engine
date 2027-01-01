import {
  analyzeGherkinExampleBindings,
  type GherkinExampleBindingBlock,
  type GherkinExampleBindingDiagnosticCode,
  type GherkinExampleBindingOutline,
  type GherkinOutlineStep,
} from './gherkin-example-bindings.js';
import type {
  GherkinPlaceholderSpan,
  GherkinStepArgumentKind,
} from './gherkin-outline-row-collapse.js';
import {
  compareGherkinStepOutcomes,
  type GherkinInconclusiveReason,
  type GherkinOutcomeScenario,
  type GherkinResolvedKeyword,
  type GherkinSourceKeyword,
} from './gherkin-step-outcomes.js';
import type {
  AuthorizedRequirementTraceTarget,
  RequirementTraceReference,
  RequirementTraceTargetKind,
} from './requirement-trace-links.js';

/** Offline detection of Scenario Outline Then-placeholder outcome collapse across revisions. */
export const GHERKIN_OUTLINE_OUTCOME_COLLAPSE_VERSION = '1.0.0';

/** Maximum total placeholder spans allowed across both revisions. */
export const MAX_SPAN_COUNT = 10000;
/** Maximum total `(retained row × step)` expansions allowed per call. */
export const MAX_EXPANDED_STEPS = 10000;
/** Maximum length (UTF-16 code units) of a single expanded step string. */
export const MAX_SINGLE_STEP_CHARS = 8192;
/** Maximum cumulative length (UTF-16 code units) of all expanded steps per call. */
export const MAX_EXPANDED_CHARS = 250000;

export interface GherkinOutcomeCollapseStep extends GherkinOutlineStep {
  /**
   * Explicit, non-overlapping spans in `step.text` where caller-parsed
   * placeholders occur. Angle brackets outside these spans stay literal.
   */
  readonly placeholderSpans: readonly GherkinPlaceholderSpan[];
  /** Source Gherkin step keyword as written in the feature file. */
  readonly keyword: GherkinSourceKeyword;
  /** Caller-resolved effective step phase (preserving And/But/* inheritance). */
  readonly resolvedKeyword: GherkinResolvedKeyword;
  /**
   * Step argument classification supplied by the caller.
   * Only `'none'` marks a complete text-only step eligible for expansion.
   */
  readonly argumentKind: GherkinStepArgumentKind;
}

export interface GherkinOutcomeCollapseOutline extends GherkinExampleBindingOutline {
  /** Stable caller-normalized outline identity for step-outcome comparison. */
  readonly id: string;
  readonly steps: readonly GherkinOutcomeCollapseStep[];
  readonly dynamicExpansion?: boolean;
  readonly parseComplete?: boolean;
  readonly dialectKnown?: boolean;
}

export interface GherkinOutcomeCollapseRevisionInput {
  readonly outlines: readonly GherkinOutcomeCollapseOutline[];
  readonly authorizedTargets: readonly AuthorizedRequirementTraceTarget[];
  readonly inventoryComplete: boolean;
  readonly parseComplete: boolean;
  readonly dialectKnown: boolean;
}

export interface GherkinOutcomeCollapseOutlineLocation {
  readonly path: string;
  readonly line: number;
}

export interface GherkinOutcomeCollapseOutlineCorrespondence {
  readonly id: string;
  readonly previous: GherkinOutcomeCollapseOutlineLocation;
  readonly head: GherkinOutcomeCollapseOutlineLocation;
}

export interface GherkinOutcomeCollapseBlockCorrespondence {
  readonly id: string;
  readonly outlineId: string;
  readonly previousExamplesLine: number;
  readonly headExamplesLine: number;
}

export interface GherkinOutcomeCollapseRowCorrespondence {
  readonly id: string;
  readonly blockId: string;
  readonly previousRowLine: number;
  readonly headRowLine: number;
}

export interface GherkinOutlineOutcomeCollapseInput {
  readonly previous: GherkinOutcomeCollapseRevisionInput;
  readonly head: GherkinOutcomeCollapseRevisionInput;
  readonly outlineCorrespondences: readonly GherkinOutcomeCollapseOutlineCorrespondence[];
  readonly blockCorrespondences: readonly GherkinOutcomeCollapseBlockCorrespondence[];
  readonly rowCorrespondences: readonly GherkinOutcomeCollapseRowCorrespondence[];
}

export interface GherkinOutcomeCollapseRowCoordinate {
  readonly rowId: string;
  readonly blockId: string;
  readonly previousExamplesLine: number;
  readonly headExamplesLine: number;
  readonly previousRowLine: number;
  readonly headRowLine: number;
  readonly examplesName?: string;
}

export interface GherkinOutcomeCollapseFinding {
  readonly code: 'outcome_collapse';
  readonly outlineId: string;
  readonly scenario: string;
  readonly previousPath: string;
  readonly previousOutlineLine: number;
  readonly headPath: string;
  readonly headOutlineLine: number;
  readonly requirement: AuthorizedRequirementTraceTarget;
  readonly rows: readonly GherkinOutcomeCollapseRowCoordinate[];
  readonly rowCount: number;
  readonly previousDistinctOutcomeCount: number;
  readonly headDistinctOutcomeCount: 1;
  readonly evidenceLevel: 'model_inferred';
}

export type GherkinOutcomeCollapseDiagnosticCode =
  | 'binding_blocked'
  | 'incomplete_mapping'
  | 'incomplete_expansion'
  | 'ambiguous_target'
  | 'incomplete_inventory'
  | 'input_changed';

export interface GherkinOutcomeCollapseDiagnostic {
  readonly code: GherkinOutcomeCollapseDiagnosticCode;
  readonly scope: 'outline' | 'block' | 'row';
  readonly stage?: 'previous' | 'head' | 'both';
  readonly outlineId?: string;
  readonly blockId?: string;
  readonly rowId?: string;
  readonly previousPath?: string;
  readonly headPath?: string;
  readonly previousOutlineLine?: number;
  readonly headOutlineLine?: number;
  readonly previousExamplesLine?: number;
  readonly headExamplesLine?: number;
  readonly previousRowLine?: number;
  readonly headRowLine?: number;
  readonly scenario?: string;
  readonly examplesName?: string;
  readonly bindingCodes?: readonly GherkinExampleBindingDiagnosticCode[];
  readonly reasons?: readonly (
    GherkinInconclusiveReason | 'unsupported_step_argument' | 'no_steps' | 'no_outcome_steps'
  )[];
  readonly affectedRequirements: readonly AuthorizedRequirementTraceTarget[];
  readonly message: string;
  readonly evidenceLevel: 'model_inferred';
}

export interface GherkinOutlineOutcomeCollapseResult {
  readonly version: typeof GHERKIN_OUTLINE_OUTCOME_COLLAPSE_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly representsTestExecution: false;
  readonly collapses: readonly GherkinOutcomeCollapseFinding[];
  readonly diagnostics: readonly GherkinOutcomeCollapseDiagnostic[];
  readonly affectedRequirements: readonly AuthorizedRequirementTraceTarget[];
  readonly summary: {
    readonly comparedOutlineCount: number;
    readonly comparedRowCount: number;
    readonly collapseCount: number;
    readonly diagnosticCount: number;
    readonly evidenceLevel: 'model_inferred';
  };
}

const LIMIT = 10000;
const INVALID_INPUT = 'Invalid gherkin outline outcome collapse input';

const text = (value: unknown, max: number): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= max;
const pathValid = (value: unknown): value is string =>
  text(value, 512) && /^(?!\/)(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9_./-]+$/.test(value);
const validLine = (value: unknown): value is number =>
  Number.isSafeInteger(value) && (value as number) >= 1;
const validOffset = (value: unknown): value is number =>
  Number.isSafeInteger(value) && (value as number) >= 0;
const validKind = (value: unknown): value is RequirementTraceTargetKind =>
  value === 'issue' || value === 'project_requirement';
const validIdentifier = (value: unknown): value is string =>
  text(value, 256) && /^[A-Za-z0-9][A-Za-z0-9_.:/#-]*$/.test(value) && value.includes('/');
const validArgumentKind = (value: unknown): value is GherkinStepArgumentKind =>
  value === 'none' || value === 'data_table' || value === 'doc_string' || value === 'unknown';

const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const outlineKey = (path: string, line: number) => JSON.stringify([path, line]);
const blockKey = (path: string, outlineLine: number, examplesLine: number) =>
  JSON.stringify([path, outlineLine, examplesLine]);
const rowKey = (path: string, outlineLine: number, examplesLine: number, rowLine: number) =>
  JSON.stringify([path, outlineLine, examplesLine, rowLine]);
const refKey = (ref: { readonly kind: RequirementTraceTargetKind; readonly identifier: string }) =>
  JSON.stringify([ref.kind, ref.identifier]);
const targetIdentity = (target: AuthorizedRequirementTraceTarget) =>
  JSON.stringify([target.kind, target.identifier, target.source ?? null]);

const DIAG_CODE_ORDER: Record<GherkinOutcomeCollapseDiagnosticCode, number> = {
  ambiguous_target: 0,
  binding_blocked: 1,
  incomplete_expansion: 2,
  incomplete_inventory: 3,
  incomplete_mapping: 4,
  input_changed: 5,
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
    const bucket = byRef.get(key) ?? new Map<string, AuthorizedRequirementTraceTarget>();
    bucket.set(targetIdentity(target), target);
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

function combineRefs(
  ...groups: readonly (readonly RequirementTraceReference[] | undefined)[]
): RequirementTraceReference[] {
  const seen = new Map<string, RequirementTraceReference>();
  for (const group of groups) {
    if (!group) continue;
    for (const ref of group) {
      if (
        !ref ||
        typeof ref !== 'object' ||
        !validKind(ref.kind) ||
        !validIdentifier(ref.identifier)
      ) {
        throw new Error(INVALID_INPUT);
      }
      seen.set(refKey(ref), { kind: ref.kind, identifier: ref.identifier });
    }
  }
  return [...seen.values()];
}

function resolveAuthorizedRequirements(
  references: readonly RequirementTraceReference[],
  uniqueAuthorized: Map<string, AuthorizedRequirementTraceTarget>,
): AuthorizedRequirementTraceTarget[] {
  const resolved = new Map<string, AuthorizedRequirementTraceTarget>();
  for (const ref of references) {
    const target = uniqueAuthorized.get(refKey(ref));
    if (target) resolved.set(refKey(target), target);
  }
  return [...resolved.values()].sort(compareTargets);
}

function validateAndSortSpans(
  step: GherkinOutcomeCollapseStep,
  counter: { spanCount: number },
): GherkinPlaceholderSpan[] {
  if (!Array.isArray(step.placeholderSpans) || !Array.isArray(step.placeholders)) {
    throw new Error(INVALID_INPUT);
  }
  if (typeof step.text !== 'string') {
    throw new Error(INVALID_INPUT);
  }

  counter.spanCount += step.placeholderSpans.length;
  if (counter.spanCount > MAX_SPAN_COUNT) {
    throw new Error(INVALID_INPUT);
  }

  const declared = new Set<string>();
  for (const placeholder of step.placeholders) {
    if (!text(placeholder, 128)) throw new Error(INVALID_INPUT);
    declared.add(placeholder);
  }

  const spans: GherkinPlaceholderSpan[] = [];
  const seenInSpans = new Set<string>();

  for (const span of step.placeholderSpans) {
    if (
      !span ||
      typeof span !== 'object' ||
      !validOffset(span.start) ||
      !validOffset(span.end) ||
      !text(span.name, 128) ||
      span.start >= span.end ||
      span.end > step.text.length
    ) {
      throw new Error(INVALID_INPUT);
    }

    const expectedToken = `<${span.name}>`;
    if (step.text.slice(span.start, span.end) !== expectedToken) {
      throw new Error(INVALID_INPUT);
    }
    if (!declared.has(span.name)) {
      throw new Error(INVALID_INPUT);
    }

    spans.push({ start: span.start, end: span.end, name: span.name });
    seenInSpans.add(span.name);
  }

  if (seenInSpans.size !== declared.size) {
    throw new Error(INVALID_INPUT);
  }

  spans.sort((a, b) => a.start - b.start || a.end - b.end);
  for (let i = 1; i < spans.length; i += 1) {
    const prev = spans[i - 1]!;
    const curr = spans[i]!;
    if (prev.end > curr.start) {
      throw new Error(INVALID_INPUT);
    }
  }

  return spans;
}

function expandStepSinglePass(
  stepText: string,
  spans: readonly GherkinPlaceholderSpan[],
  rowByHeader: Map<string, string>,
  budget: { expandedSteps: number; expandedChars: number },
): string {
  budget.expandedSteps += 1;
  if (budget.expandedSteps > MAX_EXPANDED_STEPS) {
    throw new Error(INVALID_INPUT);
  }

  let expectedLength = stepText.length;
  for (const span of spans) {
    const replacement = rowByHeader.get(span.name);
    if (replacement === undefined) {
      throw new Error(INVALID_INPUT);
    }
    expectedLength += replacement.length - (span.end - span.start);
  }

  if (
    expectedLength > MAX_SINGLE_STEP_CHARS ||
    budget.expandedChars + expectedLength > MAX_EXPANDED_CHARS
  ) {
    throw new Error(INVALID_INPUT);
  }
  budget.expandedChars += expectedLength;

  if (spans.length === 0) {
    return stepText;
  }

  const parts: string[] = [];
  let cursor = 0;
  for (const span of spans) {
    if (span.start > cursor) {
      parts.push(stepText.slice(cursor, span.start));
    }
    parts.push(rowByHeader.get(span.name)!);
    cursor = span.end;
  }
  if (cursor < stepText.length) {
    parts.push(stepText.slice(cursor));
  }

  return parts.join('');
}

function validateOutlineLocation(loc: unknown): GherkinOutcomeCollapseOutlineLocation {
  if (!loc || typeof loc !== 'object') throw new Error(INVALID_INPUT);
  const candidate = loc as Partial<GherkinOutcomeCollapseOutlineLocation>;
  if (!pathValid(candidate.path) || !validLine(candidate.line)) throw new Error(INVALID_INPUT);
  return { path: candidate.path, line: candidate.line };
}

function validateOutlineCorrespondences(
  entries: readonly GherkinOutcomeCollapseOutlineCorrespondence[],
): GherkinOutcomeCollapseOutlineCorrespondence[] {
  if (!Array.isArray(entries) || entries.length > LIMIT) throw new Error(INVALID_INPUT);
  const ids = new Set<string>();
  const previousLocs = new Set<string>();
  const headLocs = new Set<string>();
  const result: GherkinOutcomeCollapseOutlineCorrespondence[] = [];

  for (const entry of entries) {
    if (!entry || typeof entry !== 'object' || !text(entry.id, 128)) {
      throw new Error(INVALID_INPUT);
    }
    const previous = validateOutlineLocation(entry.previous);
    const head = validateOutlineLocation(entry.head);
    const pKey = outlineKey(previous.path, previous.line);
    const hKey = outlineKey(head.path, head.line);
    if (ids.has(entry.id) || previousLocs.has(pKey) || headLocs.has(hKey)) {
      throw new Error(INVALID_INPUT);
    }
    ids.add(entry.id);
    previousLocs.add(pKey);
    headLocs.add(hKey);
    result.push({ id: entry.id, previous, head });
  }

  return result;
}

function validateBlockCorrespondences(
  entries: readonly GherkinOutcomeCollapseBlockCorrespondence[],
  outlineIds: Set<string>,
): GherkinOutcomeCollapseBlockCorrespondence[] {
  if (!Array.isArray(entries) || entries.length > LIMIT) throw new Error(INVALID_INPUT);
  const ids = new Set<string>();
  const previousLocs = new Set<string>();
  const headLocs = new Set<string>();
  const result: GherkinOutcomeCollapseBlockCorrespondence[] = [];

  for (const entry of entries) {
    if (
      !entry ||
      typeof entry !== 'object' ||
      !text(entry.id, 128) ||
      !text(entry.outlineId, 128) ||
      !outlineIds.has(entry.outlineId) ||
      !validLine(entry.previousExamplesLine) ||
      !validLine(entry.headExamplesLine)
    ) {
      throw new Error(INVALID_INPUT);
    }
    const pKey = JSON.stringify([entry.outlineId, entry.previousExamplesLine]);
    const hKey = JSON.stringify([entry.outlineId, entry.headExamplesLine]);
    if (ids.has(entry.id) || previousLocs.has(pKey) || headLocs.has(hKey)) {
      throw new Error(INVALID_INPUT);
    }
    ids.add(entry.id);
    previousLocs.add(pKey);
    headLocs.add(hKey);
    result.push({
      id: entry.id,
      outlineId: entry.outlineId,
      previousExamplesLine: entry.previousExamplesLine,
      headExamplesLine: entry.headExamplesLine,
    });
  }

  return result;
}

function validateRowCorrespondences(
  entries: readonly GherkinOutcomeCollapseRowCorrespondence[],
  blockIds: Set<string>,
): GherkinOutcomeCollapseRowCorrespondence[] {
  if (!Array.isArray(entries) || entries.length > LIMIT) throw new Error(INVALID_INPUT);
  const ids = new Set<string>();
  const previousLocs = new Set<string>();
  const headLocs = new Set<string>();
  const result: GherkinOutcomeCollapseRowCorrespondence[] = [];

  for (const entry of entries) {
    if (
      !entry ||
      typeof entry !== 'object' ||
      !text(entry.id, 128) ||
      !text(entry.blockId, 128) ||
      !blockIds.has(entry.blockId) ||
      !validLine(entry.previousRowLine) ||
      !validLine(entry.headRowLine)
    ) {
      throw new Error(INVALID_INPUT);
    }
    const pKey = JSON.stringify([entry.blockId, entry.previousRowLine]);
    const hKey = JSON.stringify([entry.blockId, entry.headRowLine]);
    if (ids.has(entry.id) || previousLocs.has(pKey) || headLocs.has(hKey)) {
      throw new Error(INVALID_INPUT);
    }
    ids.add(entry.id);
    previousLocs.add(pKey);
    headLocs.add(hKey);
    result.push({
      id: entry.id,
      blockId: entry.blockId,
      previousRowLine: entry.previousRowLine,
      headRowLine: entry.headRowLine,
    });
  }

  return result;
}

interface IndexedOutline {
  readonly outline: GherkinOutcomeCollapseOutline;
  readonly spansByStep: readonly (readonly GherkinPlaceholderSpan[])[];
  readonly blocksByLine: Map<
    number,
    {
      readonly block: GherkinExampleBindingBlock;
      readonly cellsByRowLine: Map<number, readonly string[]>;
    }
  >;
  readonly hasUnsupportedArgument: boolean;
}

function indexRevision(
  revision: GherkinOutcomeCollapseRevisionInput,
  spanCounter: { spanCount: number },
): {
  readonly byLocation: Map<string, IndexedOutline>;
  readonly outcomeScenarios: GherkinOutcomeScenario[];
  readonly projectedTargets: AuthorizedRequirementTraceTarget[];
} {
  if (
    !revision ||
    typeof revision !== 'object' ||
    !Array.isArray(revision.outlines) ||
    !Array.isArray(revision.authorizedTargets) ||
    revision.outlines.length > LIMIT ||
    revision.authorizedTargets.length > LIMIT ||
    typeof revision.inventoryComplete !== 'boolean' ||
    typeof revision.parseComplete !== 'boolean' ||
    typeof revision.dialectKnown !== 'boolean'
  ) {
    throw new Error(INVALID_INPUT);
  }

  const projectedTargets = revision.authorizedTargets.map(projectAuthorizedTarget);
  const byLocation = new Map<string, IndexedOutline>();
  const seenIds = new Set<string>();
  const outcomeScenarios: GherkinOutcomeScenario[] = [];

  for (const outline of revision.outlines) {
    if (
      !outline ||
      typeof outline !== 'object' ||
      !text(outline.id, 256) ||
      !Array.isArray(outline.steps) ||
      !Array.isArray(outline.examples)
    ) {
      throw new Error(INVALID_INPUT);
    }

    const locKey = outlineKey(outline.path, outline.line);
    if (byLocation.has(locKey) || seenIds.has(outline.id)) {
      throw new Error(INVALID_INPUT);
    }
    seenIds.add(outline.id);

    const spansByStep: (readonly GherkinPlaceholderSpan[])[] = [];
    let hasUnsupportedArgument = false;

    for (const step of outline.steps) {
      if (!step || typeof step !== 'object' || !validArgumentKind(step.argumentKind)) {
        throw new Error(INVALID_INPUT);
      }
      if (step.argumentKind !== 'none') {
        hasUnsupportedArgument = true;
      }
      spansByStep.push(validateAndSortSpans(step, spanCounter));
    }

    const blocksByLine = new Map<
      number,
      {
        readonly block: GherkinExampleBindingBlock;
        readonly cellsByRowLine: Map<number, readonly string[]>;
      }
    >();
    for (const block of outline.examples) {
      if (!block || typeof block !== 'object' || !Array.isArray(block.rows)) {
        throw new Error(INVALID_INPUT);
      }
      if (blocksByLine.has(block.line)) {
        throw new Error(INVALID_INPUT);
      }
      const cellsByRowLine = new Map<number, readonly string[]>();
      for (const row of block.rows) {
        if (!row || typeof row !== 'object') {
          throw new Error(INVALID_INPUT);
        }
        if (cellsByRowLine.has(row.line)) {
          throw new Error(INVALID_INPUT);
        }
        cellsByRowLine.set(row.line, row.cells);
      }
      blocksByLine.set(block.line, { block, cellsByRowLine });
    }

    byLocation.set(locKey, {
      outline,
      spansByStep,
      blocksByLine,
      hasUnsupportedArgument,
    });

    outcomeScenarios.push({
      id: outline.id,
      path: outline.path,
      line: outline.line,
      name: outline.name,
      references: outline.references,
      steps: outline.steps.map((step: GherkinOutcomeCollapseStep) => ({
        line: step.line,
        keyword: step.keyword,
        resolvedKeyword: step.resolvedKeyword,
      })),
      ...(outline.dynamicExpansion === undefined
        ? {}
        : { dynamicExpansion: outline.dynamicExpansion }),
      ...(outline.parseComplete === undefined ? {} : { parseComplete: outline.parseComplete }),
      ...(outline.dialectKnown === undefined ? {} : { dialectKnown: outline.dialectKnown }),
    });
  }

  return { byLocation, outcomeScenarios, projectedTargets };
}

function collectBlockBindingInfo(
  diagnostics: readonly {
    readonly code: GherkinExampleBindingDiagnosticCode;
    readonly path: string;
    readonly outlineLine: number;
    readonly examplesLine: number | null;
    readonly rowLine: number | null;
  }[],
) {
  const blockedBlocks = new Map<string, Set<GherkinExampleBindingDiagnosticCode>>();
  const raggedRows = new Set<string>();
  const noExamplesOutlines = new Set<string>();

  for (const diag of diagnostics) {
    if (diag.code === 'no_examples') {
      noExamplesOutlines.add(outlineKey(diag.path, diag.outlineLine));
      continue;
    }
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

  return { blockedBlocks, raggedRows, noExamplesOutlines };
}

function expandRowPhases(
  entry: IndexedOutline,
  block: GherkinExampleBindingBlock,
  cells: readonly string[],
  budget: { expandedSteps: number; expandedChars: number },
): {
  readonly inputKey: string;
  readonly outcomeKey: string;
} {
  const rowByHeader = new Map<string, string>();
  for (let i = 0; i < block.headers.length; i += 1) {
    rowByHeader.set(block.headers[i]!, cells[i]!);
  }

  const inputSteps: string[] = [];
  const outcomeSteps: string[] = [];

  for (let i = 0; i < entry.outline.steps.length; i += 1) {
    const step = entry.outline.steps[i]!;
    const spans = entry.spansByStep[i]!;
    const expanded = expandStepSinglePass(step.text, spans, rowByHeader, budget);
    if (step.resolvedKeyword === 'then') {
      outcomeSteps.push(expanded);
    } else if (step.resolvedKeyword === 'given' || step.resolvedKeyword === 'when') {
      inputSteps.push(expanded);
    }
  }

  // Sort outcome steps so reordering assertions without losing distinction does not collapse them.
  outcomeSteps.sort(compare);

  return {
    inputKey: JSON.stringify(inputSteps),
    outcomeKey: JSON.stringify(outcomeSteps),
  };
}

/**
 * Detects when an authorized requirement's retained Gherkin Scenario Outline
 * examples still exercise distinct inputs (`given`/`when` expansions) but now
 * expand to the same expected outcome (`then` expansions, including inherited
 * `and`/`but`/`star` outcome steps) across two revisions.
 *
 * Reuses `analyzeGherkinExampleBindings` for usable rows and
 * `compareGherkinStepOutcomes` for resolved step phases, parse/dialect/dynamic
 * expansion uncertainty, and authorized target correlation. Emits trace
 * locations only; expanded step text and business cell values are never
 * returned. All outputs remain capped at `model_inferred` and never imply
 * test execution.
 */
export function analyzeGherkinOutlineOutcomeCollapse(
  input: GherkinOutlineOutcomeCollapseInput,
): GherkinOutlineOutcomeCollapseResult {
  if (!input || typeof input !== 'object') {
    throw new Error(INVALID_INPUT);
  }

  const spanCounter = { spanCount: 0 };
  const previousIndexed = indexRevision(input.previous, spanCounter);
  const headIndexed = indexRevision(input.head, spanCounter);

  const previousBindings = analyzeGherkinExampleBindings({
    outlines: input.previous.outlines,
    authorizedTargets: previousIndexed.projectedTargets,
    inventoryComplete: input.previous.inventoryComplete,
  });
  const headBindings = analyzeGherkinExampleBindings({
    outlines: input.head.outlines,
    authorizedTargets: headIndexed.projectedTargets,
    inventoryComplete: input.head.inventoryComplete,
  });

  const stepOutcomes = compareGherkinStepOutcomes({
    previous: {
      scenarios: previousIndexed.outcomeScenarios,
      authorizedTargets: previousIndexed.projectedTargets,
      inventoryComplete: input.previous.inventoryComplete,
      parseComplete: input.previous.parseComplete,
      dialectKnown: input.previous.dialectKnown,
    },
    head: {
      scenarios: headIndexed.outcomeScenarios,
      authorizedTargets: headIndexed.projectedTargets,
      inventoryComplete: input.head.inventoryComplete,
      parseComplete: input.head.parseComplete,
      dialectKnown: input.head.dialectKnown,
    },
  });

  const previousUniqueAuthorized = buildUniqueAuthorizedLookup(previousIndexed.projectedTargets);
  const headUniqueAuthorized = buildUniqueAuthorizedLookup(headIndexed.projectedTargets);

  // Build lookup of uniquely authorized targets whose source matches across both revisions.
  const sharedUniqueAuthorized = new Map<string, AuthorizedRequirementTraceTarget>();
  for (const [key, prevTarget] of previousUniqueAuthorized) {
    const headTarget = headUniqueAuthorized.get(key);
    if (headTarget && prevTarget.source === headTarget.source) {
      sharedUniqueAuthorized.set(key, prevTarget);
    }
  }

  // Track ambiguous refs reported by gherkin-example-bindings / gherkin-step-outcomes.
  const previousAmbiguousRefs = new Set<string>(
    previousBindings.correlation.ambiguous.map((row) => refKey(row)),
  );
  const headAmbiguousRefs = new Set<string>(
    headBindings.correlation.ambiguous.map((row) => refKey(row)),
  );
  const previousUnknownRefs = new Set<string>(
    previousBindings.correlation.missing
      .filter((row) => row.status === 'unknown')
      .map((row) => refKey(row)),
  );
  const headUnknownRefs = new Set<string>(
    headBindings.correlation.missing
      .filter((row) => row.status === 'unknown')
      .map((row) => refKey(row)),
  );

  const previousStatusById = new Map(
    stepOutcomes.previous.scenarioStatuses.map((status) => [status.id, status]),
  );
  const headStatusById = new Map(
    stepOutcomes.head.scenarioStatuses.map((status) => [status.id, status]),
  );

  const outlineMappings = validateOutlineCorrespondences(input.outlineCorrespondences);
  const outlineIds = new Set(outlineMappings.map((m) => m.id));
  const blockMappings = validateBlockCorrespondences(input.blockCorrespondences, outlineIds);
  const blockIds = new Set(blockMappings.map((m) => m.id));
  const rowMappings = validateRowCorrespondences(input.rowCorrespondences, blockIds);

  const previousBindingInfo = collectBlockBindingInfo(previousBindings.diagnostics);
  const headBindingInfo = collectBlockBindingInfo(headBindings.diagnostics);

  const blocksByOutline = new Map<string, GherkinOutcomeCollapseBlockCorrespondence[]>();
  for (const mapping of blockMappings) {
    const list = blocksByOutline.get(mapping.outlineId) ?? [];
    list.push(mapping);
    blocksByOutline.set(mapping.outlineId, list);
  }

  const rowsByBlock = new Map<string, GherkinOutcomeCollapseRowCorrespondence[]>();
  for (const mapping of rowMappings) {
    const list = rowsByBlock.get(mapping.blockId) ?? [];
    list.push(mapping);
    rowsByBlock.set(mapping.blockId, list);
  }

  const diagnostics: GherkinOutcomeCollapseDiagnostic[] = [];
  const collapses: GherkinOutcomeCollapseFinding[] = [];
  const allAffectedRequirements = new Map<string, AuthorizedRequirementTraceTarget>();
  const recordRequirements = (targets: readonly AuthorizedRequirementTraceTarget[]) => {
    for (const target of targets) {
      allAffectedRequirements.set(targetIdentity(target), target);
    }
  };

  const budget = { expandedSteps: 0, expandedChars: 0 };
  const mappedPreviousOutlines = new Set<string>();
  const mappedHeadOutlines = new Set<string>();
  let comparedOutlineCount = 0;
  let comparedRowCount = 0;

  for (const outlineMap of outlineMappings) {
    const pOutlineKey = outlineKey(outlineMap.previous.path, outlineMap.previous.line);
    const hOutlineKey = outlineKey(outlineMap.head.path, outlineMap.head.line);
    mappedPreviousOutlines.add(pOutlineKey);
    mappedHeadOutlines.add(hOutlineKey);

    const previousEntry = previousIndexed.byLocation.get(pOutlineKey);
    const headEntry = headIndexed.byLocation.get(hOutlineKey);

    if (!previousEntry || !headEntry) {
      const refs = combineRefs(previousEntry?.outline.references, headEntry?.outline.references);
      const affectedRequirements = resolveAuthorizedRequirements(refs, sharedUniqueAuthorized);
      recordRequirements(affectedRequirements);
      const scenario = headEntry?.outline.name ?? previousEntry?.outline.name;
      diagnostics.push({
        code: 'incomplete_mapping',
        scope: 'outline',
        outlineId: outlineMap.id,
        previousPath: outlineMap.previous.path,
        headPath: outlineMap.head.path,
        previousOutlineLine: outlineMap.previous.line,
        headOutlineLine: outlineMap.head.line,
        ...(scenario ? { scenario } : {}),
        affectedRequirements,
        message: 'Outline correspondence references a missing outline in one revision.',
        evidenceLevel: 'model_inferred',
      });
      continue;
    }

    const outlineRefs = combineRefs(previousEntry.outline.references, headEntry.outline.references);
    const outlineAffected = resolveAuthorizedRequirements(outlineRefs, sharedUniqueAuthorized);

    // Emit ambiguous_target diagnostics for outline-level ambiguous references.
    for (const ref of outlineRefs) {
      const rKey = refKey(ref);
      const inPrev = previousAmbiguousRefs.has(rKey);
      const inHead = headAmbiguousRefs.has(rKey);
      if (inPrev || inHead) {
        diagnostics.push({
          code: 'ambiguous_target',
          scope: 'outline',
          stage: inPrev && inHead ? 'both' : inPrev ? 'previous' : 'head',
          outlineId: outlineMap.id,
          previousPath: previousEntry.outline.path,
          headPath: headEntry.outline.path,
          previousOutlineLine: previousEntry.outline.line,
          headOutlineLine: headEntry.outline.line,
          scenario: headEntry.outline.name,
          affectedRequirements: [],
          message:
            'Requirement target matched multiple authorized entries and cannot be attributed uniquely.',
          evidenceLevel: 'model_inferred',
        });
      }
      const prevUnknown = !input.previous.inventoryComplete && previousUnknownRefs.has(rKey);
      const headUnknown = !input.head.inventoryComplete && headUnknownRefs.has(rKey);
      if (prevUnknown || headUnknown) {
        diagnostics.push({
          code: 'incomplete_inventory',
          scope: 'outline',
          stage: prevUnknown && headUnknown ? 'both' : prevUnknown ? 'previous' : 'head',
          outlineId: outlineMap.id,
          previousPath: previousEntry.outline.path,
          headPath: headEntry.outline.path,
          previousOutlineLine: previousEntry.outline.line,
          headOutlineLine: headEntry.outline.line,
          scenario: headEntry.outline.name,
          affectedRequirements: [],
          message: 'Authorized requirement inventory is incomplete for a referenced target.',
          evidenceLevel: 'model_inferred',
        });
      }
    }

    // Check resolved step outcomes and expansion completeness across both revisions.
    const previousStatus = previousStatusById.get(previousEntry.outline.id);
    const headStatus = headStatusById.get(headEntry.outline.id);
    const expansionReasons = new Set<
      GherkinInconclusiveReason | 'unsupported_step_argument' | 'no_steps' | 'no_outcome_steps'
    >();

    if (previousStatus) {
      for (const reason of previousStatus.reasons) expansionReasons.add(reason);
    }
    if (headStatus) {
      for (const reason of headStatus.reasons) expansionReasons.add(reason);
    }
    if (previousEntry.hasUnsupportedArgument || headEntry.hasUnsupportedArgument) {
      expansionReasons.add('unsupported_step_argument');
    }
    if (previousEntry.outline.steps.length === 0 || headEntry.outline.steps.length === 0) {
      expansionReasons.add('no_steps');
    } else if (
      (previousStatus && previousStatus.status === 'no_outcome') ||
      (headStatus && headStatus.status === 'no_outcome')
    ) {
      expansionReasons.add('no_outcome_steps');
    }

    if (expansionReasons.size > 0) {
      recordRequirements(outlineAffected);
      diagnostics.push({
        code: 'incomplete_expansion',
        scope: 'outline',
        outlineId: outlineMap.id,
        previousPath: previousEntry.outline.path,
        headPath: headEntry.outline.path,
        previousOutlineLine: previousEntry.outline.line,
        headOutlineLine: headEntry.outline.line,
        scenario: headEntry.outline.name,
        reasons: [...expansionReasons].sort(compare),
        affectedRequirements: outlineAffected,
        message:
          'Outline cannot be reliably expanded for outcome-collapse comparison due to incomplete parse, dialect, dynamic expansion, unresolved step phase, unsupported step argument, or missing outcome steps.',
        evidenceLevel: 'model_inferred',
      });
      continue;
    }

    if (
      previousBindingInfo.noExamplesOutlines.has(pOutlineKey) ||
      headBindingInfo.noExamplesOutlines.has(hOutlineKey)
    ) {
      recordRequirements(outlineAffected);
      diagnostics.push({
        code: 'binding_blocked',
        scope: 'outline',
        outlineId: outlineMap.id,
        previousPath: previousEntry.outline.path,
        headPath: headEntry.outline.path,
        previousOutlineLine: previousEntry.outline.line,
        headOutlineLine: headEntry.outline.line,
        scenario: headEntry.outline.name,
        bindingCodes: ['no_examples'],
        affectedRequirements: outlineAffected,
        message: 'Scenario Outline has no Examples blocks in one or both revisions.',
        evidenceLevel: 'model_inferred',
      });
      continue;
    }

    comparedOutlineCount += 1;

    // Group retained rows per uniquely authorized requirement within this outline.
    const rowsByRequirement = new Map<
      string,
      {
        readonly requirement: AuthorizedRequirementTraceTarget;
        readonly rows: {
          readonly coord: GherkinOutcomeCollapseRowCoordinate;
          readonly inputKey: string;
          readonly previousOutcomeKey: string;
          readonly headOutcomeKey: string;
        }[];
      }
    >();

    const outlineBlockMappings = blocksByOutline.get(outlineMap.id) ?? [];
    const mappedPreviousBlocks = new Set<number>();
    const mappedHeadBlocks = new Set<number>();

    for (const blockMap of outlineBlockMappings) {
      mappedPreviousBlocks.add(blockMap.previousExamplesLine);
      mappedHeadBlocks.add(blockMap.headExamplesLine);

      const previousBlockEntry = previousEntry.blocksByLine.get(blockMap.previousExamplesLine);
      const headBlockEntry = headEntry.blocksByLine.get(blockMap.headExamplesLine);

      if (!previousBlockEntry || !headBlockEntry) {
        const refs = combineRefs(
          outlineRefs,
          previousBlockEntry?.block.references,
          headBlockEntry?.block.references,
        );
        const affectedRequirements = resolveAuthorizedRequirements(refs, sharedUniqueAuthorized);
        recordRequirements(affectedRequirements);
        diagnostics.push({
          code: 'incomplete_mapping',
          scope: 'block',
          outlineId: outlineMap.id,
          blockId: blockMap.id,
          previousPath: previousEntry.outline.path,
          headPath: headEntry.outline.path,
          previousOutlineLine: previousEntry.outline.line,
          headOutlineLine: headEntry.outline.line,
          previousExamplesLine: blockMap.previousExamplesLine,
          headExamplesLine: blockMap.headExamplesLine,
          scenario: headEntry.outline.name,
          affectedRequirements,
          message: 'Examples block correspondence references a missing block in one revision.',
          evidenceLevel: 'model_inferred',
        });
        continue;
      }

      const blockRefs = combineRefs(
        outlineRefs,
        previousBlockEntry.block.references,
        headBlockEntry.block.references,
      );
      const blockAffected = resolveAuthorizedRequirements(blockRefs, sharedUniqueAuthorized);
      const examplesName = headBlockEntry.block.name ?? previousBlockEntry.block.name;

      // Check block-level binding blockers from gherkin-example-bindings.
      const prevBlocked = previousBindingInfo.blockedBlocks.get(
        blockKey(
          previousEntry.outline.path,
          previousEntry.outline.line,
          previousBlockEntry.block.line,
        ),
      );
      const headBlocked = headBindingInfo.blockedBlocks.get(
        blockKey(headEntry.outline.path, headEntry.outline.line, headBlockEntry.block.line),
      );
      if (prevBlocked || headBlocked) {
        const bindingCodes = new Set<GherkinExampleBindingDiagnosticCode>();
        if (prevBlocked) for (const code of prevBlocked) bindingCodes.add(code);
        if (headBlocked) for (const code of headBlocked) bindingCodes.add(code);
        recordRequirements(blockAffected);
        diagnostics.push({
          code: 'binding_blocked',
          scope: 'block',
          outlineId: outlineMap.id,
          blockId: blockMap.id,
          previousPath: previousEntry.outline.path,
          headPath: headEntry.outline.path,
          previousOutlineLine: previousEntry.outline.line,
          headOutlineLine: headEntry.outline.line,
          previousExamplesLine: previousBlockEntry.block.line,
          headExamplesLine: headBlockEntry.block.line,
          scenario: headEntry.outline.name,
          ...(examplesName ? { examplesName } : {}),
          bindingCodes: [...bindingCodes].sort(compare),
          affectedRequirements: blockAffected,
          message:
            'Examples block cannot be compared for outcome collapse due to binding issues in one or both revisions.',
          evidenceLevel: 'model_inferred',
        });
        continue;
      }

      const blockRowMappings = rowsByBlock.get(blockMap.id) ?? [];
      const mappedPreviousRows = new Set<number>();
      const mappedHeadRows = new Set<number>();

      for (const rowMap of blockRowMappings) {
        mappedPreviousRows.add(rowMap.previousRowLine);
        mappedHeadRows.add(rowMap.headRowLine);

        const previousCells = previousBlockEntry.cellsByRowLine.get(rowMap.previousRowLine);
        const headCells = headBlockEntry.cellsByRowLine.get(rowMap.headRowLine);

        if (!previousCells || !headCells) {
          recordRequirements(blockAffected);
          diagnostics.push({
            code: 'incomplete_mapping',
            scope: 'row',
            outlineId: outlineMap.id,
            blockId: blockMap.id,
            rowId: rowMap.id,
            previousPath: previousEntry.outline.path,
            headPath: headEntry.outline.path,
            previousOutlineLine: previousEntry.outline.line,
            headOutlineLine: headEntry.outline.line,
            previousExamplesLine: previousBlockEntry.block.line,
            headExamplesLine: headBlockEntry.block.line,
            previousRowLine: rowMap.previousRowLine,
            headRowLine: rowMap.headRowLine,
            scenario: headEntry.outline.name,
            ...(examplesName ? { examplesName } : {}),
            affectedRequirements: blockAffected,
            message: 'Example row correspondence references a missing row in one revision.',
            evidenceLevel: 'model_inferred',
          });
          continue;
        }

        const prevRagged = previousBindingInfo.raggedRows.has(
          rowKey(
            previousEntry.outline.path,
            previousEntry.outline.line,
            previousBlockEntry.block.line,
            rowMap.previousRowLine,
          ),
        );
        const headRagged = headBindingInfo.raggedRows.has(
          rowKey(
            headEntry.outline.path,
            headEntry.outline.line,
            headBlockEntry.block.line,
            rowMap.headRowLine,
          ),
        );
        if (prevRagged || headRagged) {
          recordRequirements(blockAffected);
          diagnostics.push({
            code: 'binding_blocked',
            scope: 'row',
            outlineId: outlineMap.id,
            blockId: blockMap.id,
            rowId: rowMap.id,
            previousPath: previousEntry.outline.path,
            headPath: headEntry.outline.path,
            previousOutlineLine: previousEntry.outline.line,
            headOutlineLine: headEntry.outline.line,
            previousExamplesLine: previousBlockEntry.block.line,
            headExamplesLine: headBlockEntry.block.line,
            previousRowLine: rowMap.previousRowLine,
            headRowLine: rowMap.headRowLine,
            scenario: headEntry.outline.name,
            ...(examplesName ? { examplesName } : {}),
            bindingCodes: ['ragged_row'],
            affectedRequirements: blockAffected,
            message: 'Example row excluded from outcome-collapse comparison because it is ragged.',
            evidenceLevel: 'model_inferred',
          });
          continue;
        }

        const previousExpanded = expandRowPhases(
          previousEntry,
          previousBlockEntry.block,
          previousCells,
          budget,
        );
        const headExpanded = expandRowPhases(headEntry, headBlockEntry.block, headCells, budget);

        comparedRowCount += 1;

        if (previousExpanded.inputKey !== headExpanded.inputKey) {
          recordRequirements(blockAffected);
          diagnostics.push({
            code: 'input_changed',
            scope: 'row',
            outlineId: outlineMap.id,
            blockId: blockMap.id,
            rowId: rowMap.id,
            previousPath: previousEntry.outline.path,
            headPath: headEntry.outline.path,
            previousOutlineLine: previousEntry.outline.line,
            headOutlineLine: headEntry.outline.line,
            previousExamplesLine: previousBlockEntry.block.line,
            headExamplesLine: headBlockEntry.block.line,
            previousRowLine: rowMap.previousRowLine,
            headRowLine: rowMap.headRowLine,
            scenario: headEntry.outline.name,
            ...(examplesName ? { examplesName } : {}),
            affectedRequirements: blockAffected,
            message:
              'Retained example row changed its non-outcome input expansion between revisions and was excluded from outcome-collapse attribution.',
            evidenceLevel: 'model_inferred',
          });
          continue;
        }

        const coord: GherkinOutcomeCollapseRowCoordinate = {
          rowId: rowMap.id,
          blockId: blockMap.id,
          previousExamplesLine: previousBlockEntry.block.line,
          headExamplesLine: headBlockEntry.block.line,
          previousRowLine: rowMap.previousRowLine,
          headRowLine: rowMap.headRowLine,
          ...(examplesName ? { examplesName } : {}),
        };

        for (const requirement of blockAffected) {
          const reqId = targetIdentity(requirement);
          let entry = rowsByRequirement.get(reqId);
          if (!entry) {
            entry = { requirement, rows: [] };
            rowsByRequirement.set(reqId, entry);
          }
          entry.rows.push({
            coord,
            inputKey: previousExpanded.inputKey,
            previousOutcomeKey: previousExpanded.outcomeKey,
            headOutcomeKey: headExpanded.outcomeKey,
          });
        }
      }

      for (const row of previousBlockEntry.block.rows) {
        if (!mappedPreviousRows.has(row.line)) {
          recordRequirements(blockAffected);
          diagnostics.push({
            code: 'incomplete_mapping',
            scope: 'row',
            stage: 'previous',
            outlineId: outlineMap.id,
            blockId: blockMap.id,
            previousPath: previousEntry.outline.path,
            headPath: headEntry.outline.path,
            previousOutlineLine: previousEntry.outline.line,
            headOutlineLine: headEntry.outline.line,
            previousExamplesLine: previousBlockEntry.block.line,
            headExamplesLine: headBlockEntry.block.line,
            previousRowLine: row.line,
            scenario: headEntry.outline.name,
            ...(examplesName ? { examplesName } : {}),
            affectedRequirements: blockAffected,
            message: 'Previous-revision example row has no explicit correspondence.',
            evidenceLevel: 'model_inferred',
          });
        }
      }

      for (const row of headBlockEntry.block.rows) {
        if (!mappedHeadRows.has(row.line)) {
          recordRequirements(blockAffected);
          diagnostics.push({
            code: 'incomplete_mapping',
            scope: 'row',
            stage: 'head',
            outlineId: outlineMap.id,
            blockId: blockMap.id,
            previousPath: previousEntry.outline.path,
            headPath: headEntry.outline.path,
            previousOutlineLine: previousEntry.outline.line,
            headOutlineLine: headEntry.outline.line,
            previousExamplesLine: previousBlockEntry.block.line,
            headExamplesLine: headBlockEntry.block.line,
            headRowLine: row.line,
            scenario: headEntry.outline.name,
            ...(examplesName ? { examplesName } : {}),
            affectedRequirements: blockAffected,
            message: 'Head-revision example row has no explicit correspondence.',
            evidenceLevel: 'model_inferred',
          });
        }
      }
    }

    for (const block of previousEntry.outline.examples) {
      if (!mappedPreviousBlocks.has(block.line)) {
        const refs = combineRefs(outlineRefs, block.references);
        const affectedRequirements = resolveAuthorizedRequirements(refs, sharedUniqueAuthorized);
        recordRequirements(affectedRequirements);
        diagnostics.push({
          code: 'incomplete_mapping',
          scope: 'block',
          stage: 'previous',
          outlineId: outlineMap.id,
          previousPath: previousEntry.outline.path,
          headPath: headEntry.outline.path,
          previousOutlineLine: previousEntry.outline.line,
          headOutlineLine: headEntry.outline.line,
          previousExamplesLine: block.line,
          scenario: headEntry.outline.name,
          ...(block.name ? { examplesName: block.name } : {}),
          affectedRequirements,
          message: 'Previous-revision Examples block has no explicit correspondence.',
          evidenceLevel: 'model_inferred',
        });
      }
    }

    for (const block of headEntry.outline.examples) {
      if (!mappedHeadBlocks.has(block.line)) {
        const refs = combineRefs(outlineRefs, block.references);
        const affectedRequirements = resolveAuthorizedRequirements(refs, sharedUniqueAuthorized);
        recordRequirements(affectedRequirements);
        diagnostics.push({
          code: 'incomplete_mapping',
          scope: 'block',
          stage: 'head',
          outlineId: outlineMap.id,
          previousPath: previousEntry.outline.path,
          headPath: headEntry.outline.path,
          previousOutlineLine: previousEntry.outline.line,
          headOutlineLine: headEntry.outline.line,
          headExamplesLine: block.line,
          scenario: headEntry.outline.name,
          ...(block.name ? { examplesName: block.name } : {}),
          affectedRequirements,
          message: 'Head-revision Examples block has no explicit correspondence.',
          evidenceLevel: 'model_inferred',
        });
      }
    }

    // Detect head-outcome collapse groups for each uniquely authorized requirement.
    for (const { requirement, rows } of rowsByRequirement.values()) {
      const buckets = new Map<
        string,
        {
          readonly coords: GherkinOutcomeCollapseRowCoordinate[];
          readonly inputKeys: Set<string>;
          readonly previousOutcomeKeys: Set<string>;
        }
      >();

      for (const row of rows) {
        let bucket = buckets.get(row.headOutcomeKey);
        if (!bucket) {
          bucket = {
            coords: [],
            inputKeys: new Set<string>(),
            previousOutcomeKeys: new Set<string>(),
          };
          buckets.set(row.headOutcomeKey, bucket);
        }
        bucket.coords.push(row.coord);
        bucket.inputKeys.add(row.inputKey);
        bucket.previousOutcomeKeys.add(row.previousOutcomeKey);
      }

      for (const bucket of buckets.values()) {
        if (
          bucket.coords.length >= 2 &&
          bucket.inputKeys.size >= 2 &&
          bucket.previousOutcomeKeys.size >= 2
        ) {
          recordRequirements([requirement]);
          const sortedRows = [...bucket.coords].sort(
            (a, b) =>
              a.previousExamplesLine - b.previousExamplesLine ||
              a.headExamplesLine - b.headExamplesLine ||
              a.previousRowLine - b.previousRowLine ||
              a.headRowLine - b.headRowLine ||
              compare(a.rowId, b.rowId),
          );
          collapses.push({
            code: 'outcome_collapse',
            outlineId: outlineMap.id,
            scenario: headEntry.outline.name,
            previousPath: previousEntry.outline.path,
            previousOutlineLine: previousEntry.outline.line,
            headPath: headEntry.outline.path,
            headOutlineLine: headEntry.outline.line,
            requirement,
            rows: sortedRows,
            rowCount: sortedRows.length,
            previousDistinctOutcomeCount: bucket.previousOutcomeKeys.size,
            headDistinctOutcomeCount: 1,
            evidenceLevel: 'model_inferred',
          });
        }
      }
    }
  }

  for (const outline of input.previous.outlines) {
    if (!mappedPreviousOutlines.has(outlineKey(outline.path, outline.line))) {
      const affectedRequirements = resolveAuthorizedRequirements(
        outline.references,
        sharedUniqueAuthorized,
      );
      recordRequirements(affectedRequirements);
      diagnostics.push({
        code: 'incomplete_mapping',
        scope: 'outline',
        stage: 'previous',
        previousPath: outline.path,
        previousOutlineLine: outline.line,
        scenario: outline.name,
        affectedRequirements,
        message: 'Previous-revision Scenario Outline has no explicit correspondence.',
        evidenceLevel: 'model_inferred',
      });
    }
  }

  for (const outline of input.head.outlines) {
    if (!mappedHeadOutlines.has(outlineKey(outline.path, outline.line))) {
      const affectedRequirements = resolveAuthorizedRequirements(
        outline.references,
        sharedUniqueAuthorized,
      );
      recordRequirements(affectedRequirements);
      diagnostics.push({
        code: 'incomplete_mapping',
        scope: 'outline',
        stage: 'head',
        headPath: outline.path,
        headOutlineLine: outline.line,
        scenario: outline.name,
        affectedRequirements,
        message: 'Head-revision Scenario Outline has no explicit correspondence.',
        evidenceLevel: 'model_inferred',
      });
    }
  }

  collapses.sort(
    (a, b) =>
      compare(a.outlineId, b.outlineId) ||
      compareTargets(a.requirement, b.requirement) ||
      compare(a.previousPath, b.previousPath) ||
      a.previousOutlineLine - b.previousOutlineLine ||
      compare(a.headPath, b.headPath) ||
      a.headOutlineLine - b.headOutlineLine ||
      (a.rows[0]?.previousRowLine ?? 0) - (b.rows[0]?.previousRowLine ?? 0) ||
      (a.rows[0]?.headRowLine ?? 0) - (b.rows[0]?.headRowLine ?? 0),
  );

  diagnostics.sort(
    (a, b) =>
      DIAG_CODE_ORDER[a.code] - DIAG_CODE_ORDER[b.code] ||
      SCOPE_ORDER[a.scope] - SCOPE_ORDER[b.scope] ||
      compare(a.stage ?? '', b.stage ?? '') ||
      compare(a.outlineId ?? '', b.outlineId ?? '') ||
      compare(a.blockId ?? '', b.blockId ?? '') ||
      compare(a.rowId ?? '', b.rowId ?? '') ||
      compare(a.previousPath ?? '', b.previousPath ?? '') ||
      compare(a.headPath ?? '', b.headPath ?? '') ||
      (a.previousOutlineLine ?? -1) - (b.previousOutlineLine ?? -1) ||
      (a.headOutlineLine ?? -1) - (b.headOutlineLine ?? -1) ||
      (a.previousExamplesLine ?? -1) - (b.previousExamplesLine ?? -1) ||
      (a.headExamplesLine ?? -1) - (b.headExamplesLine ?? -1) ||
      (a.previousRowLine ?? -1) - (b.previousRowLine ?? -1) ||
      (a.headRowLine ?? -1) - (b.headRowLine ?? -1) ||
      compare(a.scenario ?? '', b.scenario ?? ''),
  );

  const affectedRequirements = [...allAffectedRequirements.values()].sort(compareTargets);

  return {
    version: GHERKIN_OUTLINE_OUTCOME_COLLAPSE_VERSION,
    evidenceLevel: 'model_inferred',
    representsTestExecution: false,
    collapses,
    diagnostics,
    affectedRequirements,
    summary: {
      comparedOutlineCount,
      comparedRowCount,
      collapseCount: collapses.length,
      diagnosticCount: diagnostics.length,
      evidenceLevel: 'model_inferred',
    },
  };
}
