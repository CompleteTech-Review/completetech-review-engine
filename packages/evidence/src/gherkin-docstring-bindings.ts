import {
  analyzeGherkinExampleBindings,
  type GherkinExampleBindingBlock,
  type GherkinExampleBindingDiagnostic,
  type GherkinExampleBindingDiagnosticCode,
  type GherkinExampleBindingOutline,
  type GherkinOutlineStep,
  type GherkinRequirementBindingGap,
} from './gherkin-example-bindings.js';
import type {
  AuthorizedRequirementTraceTarget,
  RequirementTraceReference,
  RequirementTraceTargetKind,
} from './requirement-trace-links.js';
import type { RequirementScenarioLocation } from './requirement-scenario-coverage.js';

/** Offline adaptation of caller-parsed Gherkin doc string placeholder locations. */
export const GHERKIN_DOCSTRING_BINDINGS_VERSION = '1.0.0';

export type GherkinPlaceholderSource = 'step' | 'doc_string';

export type GherkinDocStringUnavailableReason =
  'missing_placeholders' | 'unparsed_argument' | 'parser_unavailable';

export interface GherkinDocStringPlaceholder {
  /** Caller-identified placeholder name inside a parsed doc string. */
  readonly name: string;
  /** 1-based line number of the placeholder within the feature file. */
  readonly line: number;
}

export type GherkinDocStringArgument =
  | {
      readonly status: 'parsed';
      /** 1-based opening delimiter line number of the doc string. */
      readonly line: number;
      /** Optional 1-based closing delimiter line number of the doc string. */
      readonly endLine?: number;
      /** Caller-identified placeholder locations; literal angle brackets are omitted. */
      readonly placeholders: readonly GherkinDocStringPlaceholder[];
    }
  | {
      readonly status: 'unavailable';
      /** Optional 1-based opening delimiter line number if known. */
      readonly line?: number;
      /** Why doc string placeholder parse information was unavailable. */
      readonly reason?: GherkinDocStringUnavailableReason;
    };

export interface GherkinDocStringStep {
  readonly line: number;
  /** Optional caller-identified placeholder names in step text. */
  readonly placeholders?: readonly string[];
  /** Optional caller-parsed doc string metadata attached to this step. */
  readonly docString?: GherkinDocStringArgument;
}

export interface GherkinDocStringBindingOutline {
  readonly path: string;
  readonly line: number;
  readonly name: string;
  readonly references: readonly RequirementTraceReference[];
  readonly steps: readonly GherkinDocStringStep[];
  readonly examples: readonly GherkinExampleBindingBlock[];
}

export type GherkinDocStringBindingDiagnosticCode =
  GherkinExampleBindingDiagnosticCode | 'doc_string_parse_unavailable';

export interface GherkinDocStringBindingDiagnostic extends Omit<
  GherkinExampleBindingDiagnostic,
  'code'
> {
  readonly code: GherkinDocStringBindingDiagnosticCode;
  readonly docStringLine?: number;
  readonly docStringLines?: readonly number[];
  readonly placeholderSources?: readonly GherkinPlaceholderSource[];
  readonly reason?: GherkinDocStringUnavailableReason;
}

export interface GherkinBlockUnboundPlaceholder {
  readonly name: string;
  readonly stepLines: readonly number[];
  readonly docStringLines: readonly number[];
  readonly sources: readonly GherkinPlaceholderSource[];
}

export interface GherkinBlockUnboundPlaceholders {
  readonly path: string;
  readonly outlineLine: number;
  readonly examplesLine: number;
  readonly scenario: string;
  readonly examplesName?: string;
  readonly unbound: readonly GherkinBlockUnboundPlaceholder[];
  readonly evidenceLevel: 'model_inferred';
}

export interface GherkinDocStringCoverageTarget extends AuthorizedRequirementTraceTarget {
  readonly status:
    'referenced' | 'uninstantiable' | 'unavailable' | 'unreferenced' | 'unknown' | 'ambiguous';
  readonly scenarios: readonly RequirementScenarioLocation[];
  readonly gaps: readonly GherkinRequirementBindingGap[];
  readonly candidates?: readonly AuthorizedRequirementTraceTarget[];
}

const LIMIT = 10000;
const INVALID_INPUT = 'Invalid gherkin doc string bindings input';

const text = (value: unknown, max: number): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= max;
const boundedString = (value: unknown, max: number): value is string =>
  typeof value === 'string' && value.length <= max;
const pathValid = (value: unknown): value is string =>
  text(value, 512) && /^(?!\/)(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9_./-]+$/.test(value);
const validLine = (value: unknown): value is number =>
  Number.isSafeInteger(value) && (value as number) >= 1;
const validKind = (value: unknown): value is RequirementTraceTargetKind =>
  value === 'issue' || value === 'project_requirement';
const validIdentifier = (value: unknown): value is string =>
  text(value, 256) && /^[A-Za-z0-9][A-Za-z0-9_.:/#-]*$/.test(value) && value.includes('/');
const validUnavailableReason = (value: unknown): value is GherkinDocStringUnavailableReason =>
  value === 'missing_placeholders' ||
  value === 'unparsed_argument' ||
  value === 'parser_unavailable';
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const refKey = (ref: RequirementTraceReference) => JSON.stringify([ref.kind, ref.identifier]);
const outlineKey = (path: string, line: number, name: string) => JSON.stringify([path, line, name]);

const CODE_ORDER: Record<GherkinDocStringBindingDiagnosticCode, number> = {
  doc_string_parse_unavailable: -1,
  no_examples: 0,
  empty_examples: 1,
  duplicate_column: 2,
  missing_placeholder_binding: 3,
  ragged_row: 4,
};

const SOURCE_ORDER: Record<GherkinPlaceholderSource, number> = {
  step: 0,
  doc_string: 1,
};

interface PlaceholderMetadata {
  readonly stepLines: Set<number>;
  readonly docStringLines: Set<number>;
  readonly sources: Set<GherkinPlaceholderSource>;
}

function projectReference(value: unknown): RequirementTraceReference {
  if (!value || typeof value !== 'object') throw new Error(INVALID_INPUT);
  const candidate = value as Partial<RequirementTraceReference>;
  if (!validKind(candidate.kind) || !validIdentifier(candidate.identifier))
    throw new Error(INVALID_INPUT);
  return { kind: candidate.kind, identifier: candidate.identifier };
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

function collectUniqueReferences(
  references: readonly RequirementTraceReference[],
  counter: { rawReferences: number },
): Map<string, RequirementTraceReference> {
  if (!Array.isArray(references)) throw new Error(INVALID_INPUT);
  counter.rawReferences += references.length;
  if (counter.rawReferences > LIMIT) throw new Error(INVALID_INPUT);

  const unique = new Map<string, RequirementTraceReference>();
  for (const reference of references) {
    const projected = projectReference(reference);
    unique.set(refKey(projected), projected);
  }
  return unique;
}

function sortedReferences(
  outlineRefs: Map<string, RequirementTraceReference>,
  blockRefs?: Map<string, RequirementTraceReference>,
): RequirementTraceReference[] {
  const combined = new Map<string, RequirementTraceReference>(outlineRefs);
  if (blockRefs) {
    for (const [key, ref] of blockRefs) combined.set(key, ref);
  }
  return [...combined].sort(([a], [b]) => compare(a, b)).map(([, ref]) => ref);
}

/**
 * Adapts caller-supplied Gherkin step doc string placeholder locations to
 * `analyzeGherkinExampleBindings`, preserving block and row attribution while
 * never emitting step text, doc string content, or example cell values.
 *
 * Outlines with unavailable doc string parse information emit a
 * `doc_string_parse_unavailable` diagnostic, contribute no usable rows, and mark
 * otherwise-unbound targets as `unavailable` so missing parse info stays
 * distinct from a successful binding.
 */
export function analyzeGherkinDocStringBindings(input: {
  readonly outlines: readonly GherkinDocStringBindingOutline[];
  readonly authorizedTargets: readonly AuthorizedRequirementTraceTarget[];
  readonly inventoryComplete: boolean;
}) {
  if (
    !input ||
    !Array.isArray(input.outlines) ||
    !Array.isArray(input.authorizedTargets) ||
    input.outlines.length > LIMIT ||
    input.authorizedTargets.length > LIMIT ||
    typeof input.inventoryComplete !== 'boolean'
  )
    throw new Error(INVALID_INPUT);

  const counter = { rawReferences: 0 };
  let stepCount = 0;
  let placeholderCount = 0;
  let examplesCount = 0;
  let headerCount = 0;
  let rowCount = 0;
  let cellCount = 0;

  const projectedTargets = input.authorizedTargets.map(projectAuthorizedTarget);

  const adaptedOutlines: GherkinExampleBindingOutline[] = [];
  const placeholderMetaByOutline = new Map<string, Map<string, PlaceholderMetadata>>();
  const unavailableDiagnostics: GherkinDocStringBindingDiagnostic[] = [];
  const unavailableTargetKeys = new Set<string>();

  for (const outline of input.outlines) {
    if (
      !outline ||
      typeof outline !== 'object' ||
      !pathValid(outline.path) ||
      !validLine(outline.line) ||
      !text(outline.name, 256) ||
      !Array.isArray(outline.steps) ||
      !Array.isArray(outline.examples)
    )
      throw new Error(INVALID_INPUT);

    stepCount += outline.steps.length;
    examplesCount += outline.examples.length;
    if (stepCount > LIMIT || examplesCount > LIMIT) throw new Error(INVALID_INPUT);

    const outlineRefs = collectUniqueReferences(outline.references, counter);
    const allOutlineRefMap = new Map<string, RequirementTraceReference>(outlineRefs);
    const metaMap = new Map<string, PlaceholderMetadata>();
    const adaptedSteps: GherkinOutlineStep[] = [];
    const outlineUnavailableItems: Array<{
      readonly stepLine: number;
      readonly docStringLine?: number;
      readonly reason?: GherkinDocStringUnavailableReason;
    }> = [];

    const recordPlaceholder = (
      name: string,
      stepLine: number,
      source: GherkinPlaceholderSource,
      docStringLine?: number,
    ) => {
      let meta = metaMap.get(name);
      if (!meta) {
        meta = {
          stepLines: new Set<number>(),
          docStringLines: new Set<number>(),
          sources: new Set<GherkinPlaceholderSource>(),
        };
        metaMap.set(name, meta);
      }
      meta.stepLines.add(stepLine);
      meta.sources.add(source);
      if (docStringLine !== undefined) meta.docStringLines.add(docStringLine);
    };

    for (const step of outline.steps) {
      if (!step || typeof step !== 'object' || !validLine(step.line))
        throw new Error(INVALID_INPUT);

      const stepPlaceholders = step.placeholders ?? [];
      if (!Array.isArray(stepPlaceholders)) throw new Error(INVALID_INPUT);
      placeholderCount += stepPlaceholders.length;
      if (placeholderCount > LIMIT) throw new Error(INVALID_INPUT);

      const combinedPlaceholders: string[] = [];

      for (const name of stepPlaceholders) {
        if (!text(name, 128)) throw new Error(INVALID_INPUT);
        recordPlaceholder(name, step.line, 'step');
        combinedPlaceholders.push(name);
      }

      if (step.docString !== undefined) {
        const docString = step.docString;
        if (!docString || typeof docString !== 'object') throw new Error(INVALID_INPUT);

        if (docString.status === 'parsed') {
          if (
            !validLine(docString.line) ||
            (docString.endLine !== undefined &&
              (!validLine(docString.endLine) || docString.endLine < docString.line)) ||
            !Array.isArray(docString.placeholders)
          )
            throw new Error(INVALID_INPUT);

          placeholderCount += docString.placeholders.length;
          if (placeholderCount > LIMIT) throw new Error(INVALID_INPUT);

          for (const placeholder of docString.placeholders) {
            if (
              !placeholder ||
              typeof placeholder !== 'object' ||
              !text(placeholder.name, 128) ||
              !validLine(placeholder.line) ||
              placeholder.line < docString.line ||
              (docString.endLine !== undefined && placeholder.line > docString.endLine)
            )
              throw new Error(INVALID_INPUT);

            recordPlaceholder(placeholder.name, step.line, 'doc_string', placeholder.line);
            combinedPlaceholders.push(placeholder.name);
          }
        } else if (docString.status === 'unavailable') {
          if (
            (docString.line !== undefined && !validLine(docString.line)) ||
            (docString.reason !== undefined && !validUnavailableReason(docString.reason))
          )
            throw new Error(INVALID_INPUT);

          outlineUnavailableItems.push({
            stepLine: step.line,
            ...(docString.line === undefined ? {} : { docStringLine: docString.line }),
            ...(docString.reason === undefined ? {} : { reason: docString.reason }),
          });
        } else {
          throw new Error(INVALID_INPUT);
        }
      }

      adaptedSteps.push({
        line: step.line,
        // Never pass caller step text or doc string content downstream.
        text: `step:${step.line}`,
        placeholders: combinedPlaceholders,
      });
    }

    const adaptedExamples: GherkinExampleBindingBlock[] = [];
    for (const block of outline.examples) {
      if (
        !block ||
        typeof block !== 'object' ||
        !validLine(block.line) ||
        (block.name !== undefined && !boundedString(block.name, 256)) ||
        !Array.isArray(block.headers) ||
        !Array.isArray(block.rows)
      )
        throw new Error(INVALID_INPUT);

      headerCount += block.headers.length;
      rowCount += block.rows.length;
      if (headerCount > LIMIT || rowCount > LIMIT) throw new Error(INVALID_INPUT);

      const blockRefs = collectUniqueReferences(block.references ?? [], counter);
      for (const [key, ref] of blockRefs) allOutlineRefMap.set(key, ref);

      for (const header of block.headers) {
        if (!text(header, 128)) throw new Error(INVALID_INPUT);
      }

      const sanitizedRows: Array<{ readonly line: number; readonly cells: readonly string[] }> = [];
      for (const row of block.rows) {
        if (!row || typeof row !== 'object' || !validLine(row.line) || !Array.isArray(row.cells))
          throw new Error(INVALID_INPUT);
        cellCount += row.cells.length;
        if (cellCount > LIMIT) throw new Error(INVALID_INPUT);
        for (const cell of row.cells) {
          if (!boundedString(cell, 512)) throw new Error(INVALID_INPUT);
        }
        // Preserve cell count for ragged-row checks without forwarding example values.
        sanitizedRows.push({
          line: row.line,
          cells: row.cells.map(() => ''),
        });
      }

      adaptedExamples.push({
        line: block.line,
        ...(block.name === undefined ? {} : { name: block.name }),
        references: sortedReferences(blockRefs),
        headers: [...block.headers],
        rows: sanitizedRows,
      });
    }

    if (outlineUnavailableItems.length > 0) {
      const references = sortedReferences(allOutlineRefMap);
      for (const key of allOutlineRefMap.keys()) unavailableTargetKeys.add(key);

      for (const item of outlineUnavailableItems) {
        unavailableDiagnostics.push({
          code: 'doc_string_parse_unavailable',
          path: outline.path,
          outlineLine: outline.line,
          examplesLine: null,
          rowLine: null,
          scenario: outline.name,
          references,
          stepLines: [item.stepLine],
          ...(item.docStringLine === undefined ? {} : { docStringLine: item.docStringLine }),
          ...(item.reason === undefined ? {} : { reason: item.reason }),
          message: 'Doc string placeholder parse information is unavailable for this step.',
          evidenceLevel: 'model_inferred',
        });
      }
      continue;
    }

    placeholderMetaByOutline.set(outlineKey(outline.path, outline.line, outline.name), metaMap);
    adaptedOutlines.push({
      path: outline.path,
      line: outline.line,
      name: outline.name,
      references: sortedReferences(outlineRefs),
      steps: adaptedSteps,
      examples: adaptedExamples,
    });
  }

  const base = analyzeGherkinExampleBindings({
    outlines: adaptedOutlines,
    authorizedTargets: projectedTargets,
    inventoryComplete: input.inventoryComplete,
  });

  const enrichedDiagnostics: GherkinDocStringBindingDiagnostic[] = base.diagnostics.map((diag) => {
    if (diag.code !== 'missing_placeholder_binding' || diag.placeholder === undefined) {
      return diag;
    }
    const meta = placeholderMetaByOutline
      .get(outlineKey(diag.path, diag.outlineLine, diag.scenario))
      ?.get(diag.placeholder);
    if (!meta) return diag;

    const docStringLines = [...meta.docStringLines].sort((a, b) => a - b);
    const placeholderSources = [...meta.sources].sort((a, b) => SOURCE_ORDER[a] - SOURCE_ORDER[b]);
    return {
      ...diag,
      ...(docStringLines.length > 0 ? { docStringLines } : {}),
      placeholderSources,
    };
  });

  const diagnostics: GherkinDocStringBindingDiagnostic[] = [
    ...unavailableDiagnostics,
    ...enrichedDiagnostics,
  ].sort(
    (a, b) =>
      compare(a.path, b.path) ||
      a.outlineLine - b.outlineLine ||
      (a.examplesLine ?? -1) - (b.examplesLine ?? -1) ||
      CODE_ORDER[a.code] - CODE_ORDER[b.code] ||
      (a.rowLine ?? -1) - (b.rowLine ?? -1) ||
      (a.stepLines?.[0] ?? -1) - (b.stepLines?.[0] ?? -1) ||
      (a.docStringLine ?? -1) - (b.docStringLine ?? -1) ||
      compare(a.placeholder ?? '', b.placeholder ?? '') ||
      compare(a.column ?? '', b.column ?? '') ||
      compare(a.scenario, b.scenario) ||
      compare(a.examplesName ?? '', b.examplesName ?? ''),
  );

  const unboundBlockMap = new Map<
    string,
    {
      readonly path: string;
      readonly outlineLine: number;
      readonly examplesLine: number;
      readonly scenario: string;
      readonly examplesName?: string;
      readonly unbound: GherkinBlockUnboundPlaceholder[];
    }
  >();

  for (const diag of diagnostics) {
    if (
      diag.code !== 'missing_placeholder_binding' ||
      diag.examplesLine === null ||
      diag.placeholder === undefined
    )
      continue;

    const key = JSON.stringify([
      diag.path,
      diag.outlineLine,
      diag.examplesLine,
      diag.scenario,
      diag.examplesName ?? '',
    ]);
    let entry = unboundBlockMap.get(key);
    if (!entry) {
      entry = {
        path: diag.path,
        outlineLine: diag.outlineLine,
        examplesLine: diag.examplesLine,
        scenario: diag.scenario,
        ...(diag.examplesName === undefined ? {} : { examplesName: diag.examplesName }),
        unbound: [],
      };
      unboundBlockMap.set(key, entry);
    }
    entry.unbound.push({
      name: diag.placeholder,
      stepLines: diag.stepLines ? [...diag.stepLines] : [],
      docStringLines: diag.docStringLines ? [...diag.docStringLines] : [],
      sources: diag.placeholderSources ? [...diag.placeholderSources] : ['step'],
    });
  }

  const unboundByBlock: GherkinBlockUnboundPlaceholders[] = [...unboundBlockMap.values()]
    .map((entry) => ({
      ...entry,
      unbound: [...entry.unbound].sort((a, b) => compare(a.name, b.name)),
      evidenceLevel: 'model_inferred' as const,
    }))
    .sort(
      (a, b) =>
        compare(a.path, b.path) ||
        a.outlineLine - b.outlineLine ||
        a.examplesLine - b.examplesLine ||
        compare(a.scenario, b.scenario) ||
        compare(a.examplesName ?? '', b.examplesName ?? ''),
    );

  const targets: GherkinDocStringCoverageTarget[] = base.coverage.targets.map((target) => {
    if (
      target.status !== 'referenced' &&
      target.status !== 'ambiguous' &&
      unavailableTargetKeys.has(refKey(target))
    ) {
      return {
        ...target,
        status: 'unavailable',
      };
    }
    return target;
  });

  const bindingStatus: 'complete' | 'unavailable' =
    unavailableDiagnostics.length > 0 ? 'unavailable' : 'complete';

  return {
    version: GHERKIN_DOCSTRING_BINDINGS_VERSION,
    bindingStatus,
    usableRows: base.usableRows,
    diagnostics,
    unboundByBlock,
    gaps: base.gaps,
    coverage: {
      version: GHERKIN_DOCSTRING_BINDINGS_VERSION,
      targets,
    },
    correlation: base.correlation,
  };
}
