import {
  analyzeGherkinExampleBindings,
  type GherkinExampleBindingBlock,
  type GherkinExampleBindingOutline,
  type GherkinOutlineStep,
} from './gherkin-example-bindings.js';
import type {
  AuthorizedRequirementTraceTarget,
  RequirementTraceReference,
} from './requirement-trace-links.js';

/** Offline detection of differing Gherkin Scenario Outline rows collapsing to the same steps. */
export const GHERKIN_OUTLINE_ROW_COLLAPSE_VERSION = '1.0.0';

/** Maximum total placeholder spans allowed across all input outlines. */
export const MAX_SPAN_COUNT = 10000;
/** Maximum total `(usable row × step)` expansions allowed per call. */
export const MAX_EXPANDED_STEPS = 10000;
/** Maximum length (UTF-16 code units) of a single expanded step string. */
export const MAX_SINGLE_STEP_CHARS = 8192;
/** Maximum cumulative length (UTF-16 code units) of all expanded steps per call. */
export const MAX_EXPANDED_CHARS = 250000;

export type GherkinStepArgumentKind = 'none' | 'data_table' | 'doc_string' | 'unknown';

export interface GherkinPlaceholderSpan {
  /** Inclusive 0-based UTF-16 code unit start offset in `step.text`. */
  readonly start: number;
  /** Exclusive 0-based UTF-16 code unit end offset in `step.text`. */
  readonly end: number;
  /** Placeholder name matching `step.text.slice(start, end) === "<name>"`. */
  readonly name: string;
}

export interface GherkinRowCollapseStep extends GherkinOutlineStep {
  /**
   * Explicit, non-overlapping spans in `step.text` where caller-parsed
   * placeholders occur. Angle brackets outside these spans stay literal.
   */
  readonly placeholderSpans: readonly GherkinPlaceholderSpan[];
  /**
   * Step argument classification supplied by the caller.
   * Only `'none'` marks a complete text-only step eligible for comparison.
   */
  readonly argumentKind: GherkinStepArgumentKind;
}

export interface GherkinRowCollapseOutline extends GherkinExampleBindingOutline {
  readonly steps: readonly GherkinRowCollapseStep[];
}

export type GherkinRowCollapseSkipReason = 'no_steps' | 'unsupported_step_argument';

export interface GherkinRowCollapseSkippedOutline {
  readonly path: string;
  readonly outlineLine: number;
  readonly scenario: string;
  readonly reason: GherkinRowCollapseSkipReason;
  readonly stepLines: readonly number[];
  readonly evidenceLevel: 'model_inferred';
}

export interface GherkinCollapsedRowCoordinate {
  readonly path: string;
  readonly outlineLine: number;
  readonly examplesLine: number;
  readonly rowLine: number;
  readonly scenario: string;
  readonly examplesName?: string;
}

export interface GherkinRowCollapseGroup {
  readonly path: string;
  readonly outlineLine: number;
  readonly scenario: string;
  readonly references: readonly RequirementTraceReference[];
  readonly rows: readonly GherkinCollapsedRowCoordinate[];
  readonly evidenceLevel: 'model_inferred';
}

const INVALID_INPUT = 'Invalid gherkin outline row collapse input';

const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const text = (value: unknown, max: number): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= max;
const validArgumentKind = (value: unknown): value is GherkinStepArgumentKind =>
  value === 'none' || value === 'data_table' || value === 'doc_string' || value === 'unknown';
const validOffset = (value: unknown): value is number =>
  Number.isSafeInteger(value) && (value as number) >= 0;

const outlineKey = (path: string, line: number, name: string) => JSON.stringify([path, line, name]);

function validateAndSortSpans(
  step: GherkinRowCollapseStep,
  counter: { spanCount: number },
): GherkinPlaceholderSpan[] {
  if (!Array.isArray(step.placeholderSpans)) throw new Error(INVALID_INPUT);
  if (!Array.isArray(step.placeholders)) throw new Error(INVALID_INPUT);
  if (typeof step.text !== 'string') throw new Error(INVALID_INPUT);

  counter.spanCount += step.placeholderSpans.length;
  if (counter.spanCount > MAX_SPAN_COUNT) throw new Error(INVALID_INPUT);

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

/**
 * Detects when different usable `Examples` rows for the same traced
 * `Scenario Outline` and effective requirement scope expand into the exact
 * same step sequence even though their input cells differ.
 *
 * Reuses `analyzeGherkinExampleBindings` for binding validation, ragged-row
 * filtering, target authorization projection, and requirement attribution.
 * Only row coordinates are emitted; substituted values, raw cell contents,
 * and expanded step text are never returned. All outputs remain capped at
 * `model_inferred` and never imply execution.
 */
export function analyzeGherkinOutlineRowCollapse(input: {
  readonly outlines: readonly GherkinRowCollapseOutline[];
  readonly authorizedTargets: readonly AuthorizedRequirementTraceTarget[];
  readonly inventoryComplete: boolean;
}) {
  if (!input || !Array.isArray(input.outlines)) {
    throw new Error(INVALID_INPUT);
  }

  const spanCounter = { spanCount: 0 };
  const outlineIndex = new Map<
    string,
    {
      readonly outline: GherkinRowCollapseOutline;
      readonly spansByStep: readonly (readonly GherkinPlaceholderSpan[])[];
      readonly blocksByLine: Map<
        number,
        {
          readonly block: GherkinExampleBindingBlock;
          readonly cellsByRowLine: Map<number, readonly string[]>;
        }
      >;
      readonly skipReason: GherkinRowCollapseSkipReason | null;
      readonly skipStepLines: readonly number[];
    }
  >();

  const skippedOutlines: GherkinRowCollapseSkippedOutline[] = [];

  for (const outline of input.outlines) {
    if (!outline || typeof outline !== 'object' || !Array.isArray(outline.steps)) {
      throw new Error(INVALID_INPUT);
    }

    const key = outlineKey(outline.path, outline.line, outline.name);
    if (outlineIndex.has(key)) {
      throw new Error(INVALID_INPUT);
    }

    const spansByStep: (readonly GherkinPlaceholderSpan[])[] = [];
    const unsupportedStepLines: number[] = [];

    for (const step of outline.steps) {
      if (!step || typeof step !== 'object' || !validArgumentKind(step.argumentKind)) {
        throw new Error(INVALID_INPUT);
      }
      if (step.argumentKind !== 'none') {
        unsupportedStepLines.push(step.line);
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

    if (!Array.isArray(outline.examples)) {
      throw new Error(INVALID_INPUT);
    }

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

    let skipReason: GherkinRowCollapseSkipReason | null = null;
    let skipStepLines: readonly number[] = [];

    if (outline.steps.length === 0) {
      skipReason = 'no_steps';
    } else if (unsupportedStepLines.length > 0) {
      skipReason = 'unsupported_step_argument';
      skipStepLines = [...unsupportedStepLines].sort((a, b) => a - b);
    }

    if (skipReason !== null) {
      skippedOutlines.push({
        path: outline.path,
        outlineLine: outline.line,
        scenario: outline.name,
        reason: skipReason,
        stepLines: skipStepLines,
        evidenceLevel: 'model_inferred',
      });
    }

    outlineIndex.set(key, {
      outline,
      spansByStep,
      blocksByLine,
      skipReason,
      skipStepLines,
    });
  }

  const bindings = analyzeGherkinExampleBindings({
    outlines: input.outlines,
    authorizedTargets: input.authorizedTargets,
    inventoryComplete: input.inventoryComplete,
  });

  const budget = { expandedSteps: 0, expandedChars: 0 };
  const groups = new Map<
    string,
    {
      readonly path: string;
      readonly outlineLine: number;
      readonly scenario: string;
      readonly references: readonly RequirementTraceReference[];
      readonly rows: GherkinCollapsedRowCoordinate[];
      readonly cellSignatures: Set<string>;
    }
  >();

  for (const usable of bindings.usableRows) {
    const entry = outlineIndex.get(outlineKey(usable.path, usable.outlineLine, usable.scenario));
    if (!entry || entry.skipReason !== null) {
      continue;
    }

    const blockEntry = entry.blocksByLine.get(usable.examplesLine);
    if (!blockEntry) {
      continue;
    }

    const cells = blockEntry.cellsByRowLine.get(usable.rowLine);
    if (!cells) {
      continue;
    }

    const rowByHeader = new Map<string, string>();
    const canonicalCells: [string, string][] = [];
    for (let i = 0; i < blockEntry.block.headers.length; i += 1) {
      const header = blockEntry.block.headers[i]!;
      const value = cells[i]!;
      rowByHeader.set(header, value);
      canonicalCells.push([header, value]);
    }
    canonicalCells.sort(([a], [b]) => compare(a, b));

    const expandedSteps: string[] = [];
    for (let i = 0; i < entry.outline.steps.length; i += 1) {
      const step = entry.outline.steps[i]!;
      const spans = entry.spansByStep[i]!;
      expandedSteps.push(expandStepSinglePass(step.text, spans, rowByHeader, budget));
    }

    const refScopeKey = JSON.stringify(usable.references.map((r) => [r.kind, r.identifier]));
    const expandedStepsKey = JSON.stringify(expandedSteps);
    const groupKey = JSON.stringify([
      usable.path,
      usable.outlineLine,
      usable.scenario,
      refScopeKey,
      expandedStepsKey,
    ]);

    let group = groups.get(groupKey);
    if (!group) {
      group = {
        path: usable.path,
        outlineLine: usable.outlineLine,
        scenario: usable.scenario,
        references: usable.references,
        rows: [],
        cellSignatures: new Set<string>(),
      };
      groups.set(groupKey, group);
    }

    group.cellSignatures.add(JSON.stringify(canonicalCells));
    group.rows.push({
      path: usable.path,
      outlineLine: usable.outlineLine,
      examplesLine: usable.examplesLine,
      rowLine: usable.rowLine,
      scenario: usable.scenario,
      ...(usable.examplesName ? { examplesName: usable.examplesName } : {}),
    });
  }

  const collapseGroups: GherkinRowCollapseGroup[] = [...groups.values()]
    .filter((group) => group.rows.length >= 2 && group.cellSignatures.size >= 2)
    .map((group) => ({
      path: group.path,
      outlineLine: group.outlineLine,
      scenario: group.scenario,
      references: group.references,
      rows: [...group.rows].sort(
        (a, b) =>
          a.examplesLine - b.examplesLine ||
          a.rowLine - b.rowLine ||
          compare(a.examplesName ?? '', b.examplesName ?? ''),
      ),
      evidenceLevel: 'model_inferred' as const,
    }))
    .sort(
      (a, b) =>
        compare(a.path, b.path) ||
        a.outlineLine - b.outlineLine ||
        compare(a.scenario, b.scenario) ||
        (a.rows[0]?.examplesLine ?? 0) - (b.rows[0]?.examplesLine ?? 0) ||
        (a.rows[0]?.rowLine ?? 0) - (b.rows[0]?.rowLine ?? 0) ||
        compare(JSON.stringify(a.references), JSON.stringify(b.references)),
    );

  skippedOutlines.sort(
    (a, b) =>
      compare(a.path, b.path) ||
      a.outlineLine - b.outlineLine ||
      compare(a.scenario, b.scenario) ||
      compare(a.reason, b.reason),
  );

  return {
    version: GHERKIN_OUTLINE_ROW_COLLAPSE_VERSION,
    collapseGroups,
    skippedOutlines,
    bindings,
  };
}
