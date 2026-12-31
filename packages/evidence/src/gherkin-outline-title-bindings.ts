import {
  analyzeGherkinExampleBindings,
  type GherkinExampleBindingDiagnostic,
  type GherkinExampleBindingDiagnosticCode,
  type GherkinExampleBindingOutline,
  type GherkinRequirementBindingGap,
  type GherkinUsableExampleRow,
} from './gherkin-example-bindings.js';
import {
  correlateRequirementTraceLinks,
  type AuthorizedRequirementTraceTarget,
  type RequirementTraceReference,
  type RequirementTraceScenario,
  type RequirementTraceTargetKind,
} from './requirement-trace-links.js';
import {
  correlateRequirementScenarioCoverage,
  type RequirementScenarioLocation,
} from './requirement-scenario-coverage.js';

/** Offline validation of caller-parsed Gherkin Scenario Outline title placeholder bindings. */
export const GHERKIN_OUTLINE_TITLE_BINDINGS_VERSION = '1.0.0';

export type GherkinOutlineTitlePlaceholderSource = 'title' | 'step';

export interface GherkinOutlineTitleBindingOutline extends GherkinExampleBindingOutline {
  /** Caller-parsed placeholder names referenced by the Scenario Outline title. */
  readonly titlePlaceholders: readonly string[];
}

export interface GherkinOutlineTitleDiagnostic extends GherkinExampleBindingDiagnostic {
  readonly sources?: readonly GherkinOutlineTitlePlaceholderSource[];
  readonly titleLine?: number;
  readonly affectedAuthorizedReferences?: readonly AuthorizedRequirementTraceTarget[];
}

export interface GherkinTitleBlockedExampleRow extends GherkinUsableExampleRow {
  readonly missingTitlePlaceholders: readonly string[];
  readonly affectedAuthorizedReferences: readonly AuthorizedRequirementTraceTarget[];
}

export interface GherkinOutlineTitleBindingGap extends GherkinRequirementBindingGap {
  readonly titleBlockedRowCount: number;
  readonly sources?: readonly GherkinOutlineTitlePlaceholderSource[];
}

export interface GherkinOutlineTitleCoverageTarget extends AuthorizedRequirementTraceTarget {
  readonly status: 'referenced' | 'uninstantiable' | 'unreferenced' | 'unknown' | 'ambiguous';
  readonly scenarios: readonly RequirementScenarioLocation[];
  readonly gaps: readonly GherkinOutlineTitleBindingGap[];
  readonly candidates?: readonly AuthorizedRequirementTraceTarget[];
}

const LIMIT = 10000;
const INVALID_INPUT = 'Invalid gherkin outline title bindings input';

const text = (value: unknown, max: number): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= max;
const validKind = (value: unknown): value is RequirementTraceTargetKind =>
  value === 'issue' || value === 'project_requirement';
const validIdentifier = (value: unknown): value is string =>
  text(value, 256) && /^[A-Za-z0-9][A-Za-z0-9_.:/#-]*$/.test(value) && value.includes('/');
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const refKey = (ref: RequirementTraceReference) => JSON.stringify([ref.kind, ref.identifier]);
const blockLocationKey = (
  path: string,
  outlineLine: number,
  scenario: string,
  examplesLine: number,
  examplesName: string | undefined,
) => JSON.stringify([path, outlineLine, scenario, examplesLine, examplesName ?? '']);

const CODE_ORDER: Record<GherkinExampleBindingDiagnosticCode, number> = {
  no_examples: 0,
  empty_examples: 1,
  duplicate_column: 2,
  missing_placeholder_binding: 3,
  ragged_row: 4,
};

const SOURCE_ORDER: Record<GherkinOutlineTitlePlaceholderSource, number> = {
  title: 0,
  step: 1,
};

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

function sortedUniqueSources(
  sources: Iterable<GherkinOutlineTitlePlaceholderSource>,
): GherkinOutlineTitlePlaceholderSource[] {
  return [...new Set(sources)].sort((a, b) => SOURCE_ORDER[a] - SOURCE_ORDER[b]);
}

function resolveAuthorizedReferences(
  references: readonly RequirementTraceReference[],
  authorizedByRefKey: ReadonlyMap<string, readonly AuthorizedRequirementTraceTarget[]>,
  counter: { emittedAuthorizedReferences: number },
): AuthorizedRequirementTraceTarget[] {
  const seen = new Set<string>();
  const resolved: AuthorizedRequirementTraceTarget[] = [];
  for (const ref of references) {
    const matches = authorizedByRefKey.get(refKey(ref));
    if (!matches) continue;
    for (const target of matches) {
      const id = JSON.stringify([target.kind, target.identifier, target.source ?? null]);
      if (seen.has(id)) continue;
      seen.add(id);
      counter.emittedAuthorizedReferences += 1;
      if (counter.emittedAuthorizedReferences > LIMIT) throw new Error(INVALID_INPUT);
      resolved.push(target);
    }
  }
  return resolved.sort(
    (a, b) =>
      compare(a.kind, b.kind) ||
      compare(a.identifier, b.identifier) ||
      compare(a.source ?? '', b.source ?? ''),
  );
}

interface TitleBlockCheck {
  readonly path: string;
  readonly outlineLine: number;
  readonly examplesLine: number;
  readonly scenario: string;
  readonly examplesName?: string;
  readonly missingTitlePlaceholders: readonly string[];
  readonly stepLinesByPlaceholder: ReadonlyMap<string, readonly number[]>;
  readonly blockReferences: readonly RequirementTraceReference[];
}

/**
 * Extends SpecTrace's Gherkin Scenario Outline example binding check to cover
 * caller-parsed placeholder references in outline titles.
 *
 * Reuses `analyzeGherkinExampleBindings` for row, header, duplicate-column,
 * empty-block, missing-block, and step-placeholder validation. Otherwise usable
 * rows whose Examples block lacks a title binding are moved to
 * `titleBlockedRows` with their outline/block locations and affected authorized
 * requirement references. Substituted cell values are never echoed, and all
 * outputs remain capped at `model_inferred` without implying test execution.
 */
export function analyzeGherkinOutlineTitleBindings(input: {
  readonly outlines: readonly GherkinOutlineTitleBindingOutline[];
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
  ) {
    throw new Error(INVALID_INPUT);
  }

  let titlePlaceholderCount = 0;
  const baseOutlines: GherkinExampleBindingOutline[] = [];
  const blockChecksByLocation = new Map<string, TitleBlockCheck[]>();

  for (const outline of input.outlines) {
    if (
      !outline ||
      typeof outline !== 'object' ||
      !Array.isArray(outline.titlePlaceholders) ||
      !Array.isArray(outline.steps) ||
      !Array.isArray(outline.examples)
    ) {
      throw new Error(INVALID_INPUT);
    }

    titlePlaceholderCount += outline.titlePlaceholders.length;
    if (titlePlaceholderCount > LIMIT) throw new Error(INVALID_INPUT);

    const titlePlaceholders = new Set<string>();
    for (const placeholder of outline.titlePlaceholders) {
      if (!text(placeholder, 128)) throw new Error(INVALID_INPUT);
      titlePlaceholders.add(placeholder);
    }

    const sortedTitlePlaceholders = [...titlePlaceholders].sort(compare);

    const stepLinesByPlaceholder = new Map<string, Set<number>>();
    for (const step of outline.steps) {
      if (!step || typeof step !== 'object' || !Array.isArray(step.placeholders)) {
        throw new Error(INVALID_INPUT);
      }
      for (const placeholder of step.placeholders) {
        if (typeof placeholder !== 'string') throw new Error(INVALID_INPUT);
        let lines = stepLinesByPlaceholder.get(placeholder);
        if (!lines) {
          lines = new Set<number>();
          stepLinesByPlaceholder.set(placeholder, lines);
        }
        lines.add(step.line);
      }
    }

    const normalizedStepLines = new Map<string, readonly number[]>();
    for (const [placeholder, lines] of stepLinesByPlaceholder) {
      normalizedStepLines.set(
        placeholder,
        [...lines].sort((a, b) => a - b),
      );
    }

    const outlineReferences: RequirementTraceReference[] = Array.isArray(outline.references)
      ? outline.references
      : [];

    for (const block of outline.examples) {
      if (
        !block ||
        typeof block !== 'object' ||
        !Array.isArray(block.headers) ||
        !Array.isArray(block.rows)
      ) {
        throw new Error(INVALID_INPUT);
      }
      const headerSet = new Set<string>();
      for (const header of block.headers) {
        if (typeof header === 'string') headerSet.add(header);
      }

      const missingTitlePlaceholders = sortedTitlePlaceholders.filter((p) => !headerSet.has(p));
      if (missingTitlePlaceholders.length === 0) continue;

      const examplesName = block.name ? block.name : undefined;
      const locKey = blockLocationKey(
        outline.path,
        outline.line,
        outline.name,
        block.line,
        examplesName,
      );
      const list = blockChecksByLocation.get(locKey) ?? [];
      list.push({
        path: outline.path,
        outlineLine: outline.line,
        examplesLine: block.line,
        scenario: outline.name,
        ...(examplesName ? { examplesName } : {}),
        missingTitlePlaceholders,
        stepLinesByPlaceholder: normalizedStepLines,
        blockReferences: [
          ...outlineReferences,
          ...(Array.isArray(block.references) ? block.references : []),
        ],
      });
      blockChecksByLocation.set(locKey, list);
    }

    baseOutlines.push({
      path: outline.path,
      line: outline.line,
      name: outline.name,
      references: outline.references,
      steps: outline.steps,
      examples: outline.examples,
    });
  }

  const projectedTargets = input.authorizedTargets.map(projectAuthorizedTarget);

  const authorizedByRefKey = new Map<string, AuthorizedRequirementTraceTarget[]>();
  const seenTargetIdentities = new Set<string>();
  for (const target of projectedTargets) {
    const id = JSON.stringify([target.kind, target.identifier, target.source ?? null]);
    if (seenTargetIdentities.has(id)) continue;
    seenTargetIdentities.add(id);
    const key = refKey(target);
    const list = authorizedByRefKey.get(key) ?? [];
    list.push(target);
    authorizedByRefKey.set(key, list);
  }
  for (const list of authorizedByRefKey.values()) {
    list.sort((a, b) => compare(a.source ?? '', b.source ?? ''));
  }

  const base = analyzeGherkinExampleBindings({
    outlines: baseOutlines,
    authorizedTargets: projectedTargets,
    inventoryComplete: input.inventoryComplete,
  });

  const counter = { emittedAuthorizedReferences: 0 };

  const usableRows: GherkinUsableExampleRow[] = [];
  const titleBlockedRows: GherkinTitleBlockedExampleRow[] = [];
  const blockedCountByLocation = new Map<string, number>();

  for (const row of base.usableRows) {
    const locKey = blockLocationKey(
      row.path,
      row.outlineLine,
      row.scenario,
      row.examplesLine,
      row.examplesName,
    );
    const checks = blockChecksByLocation.get(locKey);
    if (!checks || checks.length === 0) {
      usableRows.push(row);
      continue;
    }

    const missingSet = new Set<string>();
    for (const check of checks) {
      for (const placeholder of check.missingTitlePlaceholders) {
        missingSet.add(placeholder);
      }
    }
    const missingTitlePlaceholders = [...missingSet].sort(compare);
    const affectedAuthorizedReferences = resolveAuthorizedReferences(
      row.references,
      authorizedByRefKey,
      counter,
    );

    blockedCountByLocation.set(locKey, (blockedCountByLocation.get(locKey) ?? 0) + 1);
    titleBlockedRows.push({
      ...row,
      missingTitlePlaceholders,
      affectedAuthorizedReferences,
    });
  }

  const diagnosticsByKey = new Map<string, GherkinOutlineTitleDiagnostic>();
  const diagnosticSourcesByKey = new Map<string, Set<GherkinOutlineTitlePlaceholderSource>>();

  const diagnosticIdentity = (diag: GherkinExampleBindingDiagnostic) =>
    JSON.stringify([
      diag.path,
      diag.outlineLine,
      diag.examplesLine,
      diag.code,
      diag.rowLine,
      diag.placeholder ?? '',
      diag.column ?? '',
      diag.scenario,
      diag.examplesName ?? '',
    ]);

  for (const diag of base.diagnostics) {
    const key = diagnosticIdentity(diag);
    if (diag.code === 'missing_placeholder_binding' && diag.placeholder !== undefined) {
      const sources = diagnosticSourcesByKey.get(key) ?? new Set();
      sources.add('step');
      diagnosticSourcesByKey.set(key, sources);
      diagnosticsByKey.set(key, {
        ...diag,
        sources: sortedUniqueSources(sources),
      });
    } else {
      diagnosticsByKey.set(key, diag);
    }
  }

  const gapMap = new Map<
    string,
    {
      readonly kind: RequirementTraceTargetKind;
      readonly identifier: string;
      readonly path: string;
      readonly outlineLine: number;
      readonly examplesLine: number | null;
      readonly scenario: string;
      readonly examplesName?: string;
      readonly codes: Set<GherkinExampleBindingDiagnosticCode>;
      readonly sources: Set<GherkinOutlineTitlePlaceholderSource>;
      usableRowCount: number;
      titleBlockedRowCount: number;
    }
  >();

  const gapKey = (
    kind: RequirementTraceTargetKind,
    identifier: string,
    path: string,
    outlineLine: number,
    examplesLine: number | null,
    scenario: string,
    examplesName: string | undefined,
  ) =>
    JSON.stringify([
      kind,
      identifier,
      path,
      outlineLine,
      examplesLine,
      scenario,
      examplesName ?? '',
    ]);

  for (const gap of base.gaps) {
    const key = gapKey(
      gap.kind,
      gap.identifier,
      gap.path,
      gap.outlineLine,
      gap.examplesLine,
      gap.scenario,
      gap.examplesName,
    );
    const sources = new Set<GherkinOutlineTitlePlaceholderSource>();
    if (gap.codes.includes('missing_placeholder_binding')) {
      sources.add('step');
    }
    const locKey =
      gap.examplesLine === null
        ? null
        : blockLocationKey(
            gap.path,
            gap.outlineLine,
            gap.scenario,
            gap.examplesLine,
            gap.examplesName,
          );
    const blockedCount = locKey === null ? 0 : (blockedCountByLocation.get(locKey) ?? 0);

    gapMap.set(key, {
      kind: gap.kind,
      identifier: gap.identifier,
      path: gap.path,
      outlineLine: gap.outlineLine,
      examplesLine: gap.examplesLine,
      scenario: gap.scenario,
      ...(gap.examplesName ? { examplesName: gap.examplesName } : {}),
      codes: new Set(gap.codes),
      sources,
      usableRowCount: Math.max(0, gap.usableRowCount - blockedCount),
      titleBlockedRowCount: blockedCount,
    });
  }

  for (const [locKey, checks] of blockChecksByLocation) {
    const blockedCount = blockedCountByLocation.get(locKey) ?? 0;

    for (const check of checks) {
      const refMap = new Map<string, RequirementTraceReference>();
      for (const ref of check.blockReferences) {
        if (validKind(ref.kind) && validIdentifier(ref.identifier)) {
          refMap.set(refKey(ref), { kind: ref.kind, identifier: ref.identifier });
        }
      }
      const references = [...refMap].sort(([a], [b]) => compare(a, b)).map(([, ref]) => ref);
      const affectedAuthorizedReferences = resolveAuthorizedReferences(
        references,
        authorizedByRefKey,
        counter,
      );

      for (const placeholder of check.missingTitlePlaceholders) {
        const stepLines = check.stepLinesByPlaceholder.get(placeholder) ?? [];
        const baseDiag: GherkinExampleBindingDiagnostic = {
          code: 'missing_placeholder_binding',
          path: check.path,
          outlineLine: check.outlineLine,
          examplesLine: check.examplesLine,
          rowLine: null,
          scenario: check.scenario,
          ...(check.examplesName ? { examplesName: check.examplesName } : {}),
          references,
          placeholder,
          ...(stepLines.length > 0 ? { stepLines } : {}),
          message:
            stepLines.length > 0
              ? `Missing column binding for title and step placeholder "${placeholder}".`
              : `Missing column binding for title placeholder "${placeholder}".`,
          evidenceLevel: 'model_inferred',
        };
        const key = diagnosticIdentity(baseDiag);
        const existing = diagnosticsByKey.get(key);
        const sources = diagnosticSourcesByKey.get(key) ?? new Set();
        sources.add('title');
        if (stepLines.length > 0) sources.add('step');
        diagnosticSourcesByKey.set(key, sources);

        if (existing) {
          const mergedStepLines = [...new Set([...(existing.stepLines ?? []), ...stepLines])].sort(
            (a, b) => a - b,
          );
          const mergedRefMap = new Map<string, RequirementTraceReference>();
          for (const ref of [...existing.references, ...references]) {
            mergedRefMap.set(refKey(ref), ref);
          }
          const mergedRefs = [...mergedRefMap]
            .sort(([a], [b]) => compare(a, b))
            .map(([, ref]) => ref);
          const mergedAuthRefs = resolveAuthorizedReferences(
            mergedRefs,
            authorizedByRefKey,
            counter,
          );
          diagnosticsByKey.set(key, {
            ...existing,
            references: mergedRefs,
            ...(mergedStepLines.length > 0 ? { stepLines: mergedStepLines } : {}),
            sources: sortedUniqueSources(sources),
            titleLine: check.outlineLine,
            affectedAuthorizedReferences: mergedAuthRefs,
            message: `Missing column binding for title and step placeholder "${placeholder}".`,
          });
        } else {
          diagnosticsByKey.set(key, {
            ...baseDiag,
            sources: sortedUniqueSources(sources),
            titleLine: check.outlineLine,
            affectedAuthorizedReferences,
          });
        }
      }

      for (const ref of references) {
        const key = gapKey(
          ref.kind,
          ref.identifier,
          check.path,
          check.outlineLine,
          check.examplesLine,
          check.scenario,
          check.examplesName,
        );
        let entry = gapMap.get(key);
        if (!entry) {
          entry = {
            kind: ref.kind,
            identifier: ref.identifier,
            path: check.path,
            outlineLine: check.outlineLine,
            examplesLine: check.examplesLine,
            scenario: check.scenario,
            ...(check.examplesName ? { examplesName: check.examplesName } : {}),
            codes: new Set<GherkinExampleBindingDiagnosticCode>(),
            sources: new Set<GherkinOutlineTitlePlaceholderSource>(),
            usableRowCount: 0,
            titleBlockedRowCount: blockedCount,
          };
          gapMap.set(key, entry);
        }
        entry.codes.add('missing_placeholder_binding');
        entry.sources.add('title');
        entry.titleBlockedRowCount = Math.max(entry.titleBlockedRowCount, blockedCount);
        if (blockedCount > 0) {
          entry.usableRowCount = 0;
        }
      }
    }
  }

  const diagnostics = [...diagnosticsByKey.values()].sort(
    (a, b) =>
      compare(a.path, b.path) ||
      a.outlineLine - b.outlineLine ||
      (a.examplesLine ?? -1) - (b.examplesLine ?? -1) ||
      CODE_ORDER[a.code] - CODE_ORDER[b.code] ||
      (a.rowLine ?? -1) - (b.rowLine ?? -1) ||
      compare(a.placeholder ?? '', b.placeholder ?? '') ||
      compare(a.column ?? '', b.column ?? '') ||
      compare(a.scenario, b.scenario) ||
      compare(a.examplesName ?? '', b.examplesName ?? ''),
  );

  const gaps: GherkinOutlineTitleBindingGap[] = [...gapMap.values()]
    .map((entry) => ({
      kind: entry.kind,
      identifier: entry.identifier,
      path: entry.path,
      outlineLine: entry.outlineLine,
      examplesLine: entry.examplesLine,
      scenario: entry.scenario,
      ...(entry.examplesName ? { examplesName: entry.examplesName } : {}),
      codes: [...entry.codes].sort((a, b) => CODE_ORDER[a] - CODE_ORDER[b]),
      ...(entry.sources.size > 0 ? { sources: sortedUniqueSources(entry.sources) } : {}),
      usableRowCount: entry.usableRowCount,
      titleBlockedRowCount: entry.titleBlockedRowCount,
      evidenceLevel: 'model_inferred' as const,
    }))
    .sort(
      (a, b) =>
        compare(a.kind, b.kind) ||
        compare(a.identifier, b.identifier) ||
        compare(a.path, b.path) ||
        a.outlineLine - b.outlineLine ||
        (a.examplesLine ?? -1) - (b.examplesLine ?? -1) ||
        compare(a.scenario, b.scenario) ||
        compare(a.examplesName ?? '', b.examplesName ?? ''),
    );

  const gapsByRef = new Map<string, GherkinOutlineTitleBindingGap[]>();
  for (const gap of gaps) {
    const key = refKey(gap);
    const list = gapsByRef.get(key) ?? [];
    list.push(gap);
    gapsByRef.set(key, list);
  }

  const scenarios: RequirementTraceScenario[] = usableRows.map((row) => ({
    path: row.path,
    line: row.rowLine,
    name: row.scenario,
    references: row.references,
  }));

  const correlation = correlateRequirementTraceLinks({
    scenarios,
    linkedTargets: projectedTargets,
    inventoryComplete: input.inventoryComplete,
  });

  const baseCoverage = correlateRequirementScenarioCoverage({
    scenarios,
    authorizedTargets: projectedTargets,
    inventoryComplete: input.inventoryComplete,
  });

  const targets: GherkinOutlineTitleCoverageTarget[] = baseCoverage.targets.map((target) => {
    const targetGaps = gapsByRef.get(refKey(target)) ?? [];
    if (target.status === 'ambiguous' || target.status === 'referenced') {
      return {
        ...target,
        gaps: targetGaps,
      };
    }
    if (targetGaps.length > 0) {
      return {
        ...target,
        status: 'uninstantiable',
        gaps: targetGaps,
      };
    }
    return {
      ...target,
      gaps: [],
    };
  });

  return {
    version: GHERKIN_OUTLINE_TITLE_BINDINGS_VERSION,
    usableRows,
    titleBlockedRows,
    diagnostics,
    gaps,
    coverage: {
      version: GHERKIN_OUTLINE_TITLE_BINDINGS_VERSION,
      targets,
    },
    correlation: {
      resolved: correlation.resolved,
      ambiguous: correlation.ambiguous,
      missing: correlation.missing,
    },
  };
}
