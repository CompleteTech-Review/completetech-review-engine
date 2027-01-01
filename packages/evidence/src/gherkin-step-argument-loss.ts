import {
  correlateRequirementTraceLinks,
  type AuthorizedRequirementTraceTarget,
  type RequirementTraceReference,
  type RequirementTraceTargetKind,
} from './requirement-trace-links.js';

/** Offline detection of argument loss on retained Gherkin steps across revisions. */
export const GHERKIN_STEP_ARGUMENT_LOSS_VERSION = '1.0.0';

export const GHERKIN_STEP_ARGUMENT_LOSS_LIMITS = {
  maxSteps: 1000,
  maxTargets: 1000,
  maxTotalReferences: 10000,
  maxOutputFindings: 1000,
  maxOutputUnassessed: 1000,
} as const;

const MAX_LINE = 1_000_000;
const MAX_COUNT = 1_000_000;
const INVALID_INPUT = 'Invalid gherkin step argument loss input';

export type GherkinStepArgumentKind = 'none' | 'data_table' | 'doc_string';

export type GherkinStepArgumentLossKind =
  'argument_removed' | 'argument_kind_switched' | 'data_table_emptied';

export type GherkinStepArgumentUnassessedReason =
  | 'ambiguous_step_identity'
  | 'ambiguous_step_location'
  | 'incomplete_extraction'
  | 'incomplete_inventory'
  | 'ambiguous_link'
  | 'unstable_requirement_scope'
  | 'step_text_changed';

export type GherkinStepArgument =
  | { readonly kind: 'none' }
  | {
      readonly kind: 'data_table';
      /** 1-based starting line number of the table in the feature file. */
      readonly line: number;
      /** Optional 1-based ending line number of the table. */
      readonly endLine?: number;
      /** Total rows in the table (including header row when present). */
      readonly rowCount: number;
      /** Number of data rows excluding any header row (0 for header-only tables). */
      readonly dataRowCount: number;
      /** Optional column count of the table. */
      readonly columnCount?: number;
    }
  | {
      readonly kind: 'doc_string';
      /** 1-based opening delimiter line number of the doc string. */
      readonly line: number;
      /** Optional 1-based closing delimiter line number of the doc string. */
      readonly endLine?: number;
      /** Optional count of lines inside the doc string (excluding delimiters). */
      readonly lineCount?: number;
    };

export type GherkinStepArgumentSummary = GherkinStepArgument;

export interface GherkinStepLocation {
  readonly id: string;
  readonly path: string;
  readonly line: number;
  readonly scenarioId: string;
  readonly scenarioName: string;
  readonly scenarioLine: number;
  readonly ruleId?: string;
}

export interface GherkinStepRequirementRef {
  readonly kind: RequirementTraceTargetKind;
  readonly identifier: string;
  readonly source?: string;
}

export interface GherkinStepArgumentRecord {
  /** Caller-supplied stable step identity independent of line edits. */
  readonly id: string;
  /** Caller-supplied stable scenario identity containing this step. */
  readonly scenarioId: string;
  /** Optional caller-supplied stable rule identity when inside a Gherkin Rule. */
  readonly ruleId?: string;
  readonly path: string;
  /** 1-based line number of the step in the feature file. */
  readonly line: number;
  readonly scenarioName: string;
  /** 1-based line number of the containing scenario. */
  readonly scenarioLine: number;
  /** Caller-normalized step text, used solely to verify unchanged text and never emitted. */
  readonly stepText: string;
  readonly argument: GherkinStepArgument;
  /** Whether argument extraction for this step completed (defaults to true). */
  readonly extractionComplete?: boolean;
  readonly references: readonly RequirementTraceReference[];
}

export interface GherkinStepArgumentRevisionInput {
  readonly steps: readonly GherkinStepArgumentRecord[];
  readonly authorizedTargets: readonly AuthorizedRequirementTraceTarget[];
  readonly inventoryComplete: boolean;
  /** Whether argument extraction for this revision completed (defaults to true). */
  readonly extractionComplete?: boolean;
}

export interface GherkinStepArgumentFinding {
  readonly stepId: string;
  readonly lossKind: GherkinStepArgumentLossKind;
  readonly previousLocation: GherkinStepLocation;
  readonly headLocation: GherkinStepLocation;
  readonly previousArgument: GherkinStepArgumentSummary;
  readonly headArgument: GherkinStepArgumentSummary;
  readonly affectedRequirements: readonly GherkinStepRequirementRef[];
  readonly evidenceLevel: 'model_inferred';
  readonly representsTestExecution: false;
}

export interface GherkinStepArgumentUnassessed {
  readonly stepId: string;
  readonly reason: GherkinStepArgumentUnassessedReason;
  readonly stage: 'previous' | 'head' | 'pair';
  readonly location: GherkinStepLocation;
  readonly kind?: RequirementTraceTargetKind;
  readonly identifier?: string;
}

export interface GherkinStepArgumentLossCounts {
  readonly assessed: number;
  readonly totalFindings: number;
  readonly argumentRemoved: number;
  readonly argumentKindSwitched: number;
  readonly dataTableEmptied: number;
  readonly totalUnassessed: number;
}

export interface GherkinStepArgumentLossResult {
  readonly version: typeof GHERKIN_STEP_ARGUMENT_LOSS_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly representsTestExecution: false;
  readonly assessedStepIds: readonly string[];
  readonly findings: readonly GherkinStepArgumentFinding[];
  readonly unassessed: readonly GherkinStepArgumentUnassessed[];
  readonly counts: GherkinStepArgumentLossCounts;
  readonly truncated: boolean;
}

const text = (value: unknown, max: number): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= max;
const pathValid = (value: unknown): value is string =>
  text(value, 512) && /^(?!\/)(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9_./-]+$/.test(value);
const validLine = (value: unknown): value is number =>
  Number.isSafeInteger(value) && (value as number) >= 1 && (value as number) <= MAX_LINE;
const validCount = (value: unknown): value is number =>
  Number.isSafeInteger(value) && (value as number) >= 0 && (value as number) <= MAX_COUNT;
const validKind = (value: unknown): value is RequirementTraceTargetKind =>
  value === 'issue' || value === 'project_requirement';
const validIdentifier = (value: unknown): value is string =>
  text(value, 256) && /^[A-Za-z0-9][A-Za-z0-9_.:/#-]*$/.test(value) && value.includes('/');
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const refKey = (ref: { readonly kind: RequirementTraceTargetKind; readonly identifier: string }) =>
  JSON.stringify([ref.kind, ref.identifier]);
const targetIdentity = (target: AuthorizedRequirementTraceTarget) =>
  JSON.stringify([target.kind, target.identifier, target.source ?? null]);
const locationKey = (loc: {
  readonly path: string;
  readonly line: number;
  readonly scenarioId: string;
  readonly ruleId?: string;
}) => JSON.stringify([loc.path, loc.line, loc.scenarioId, loc.ruleId ?? null]);

function projectArgument(value: unknown): GherkinStepArgumentSummary {
  if (!value || typeof value !== 'object') throw new Error(INVALID_INPUT);
  const candidate = value as Record<string, unknown>;
  if (candidate.kind === 'none') {
    return { kind: 'none' };
  }
  if (candidate.kind === 'data_table') {
    if (
      !validLine(candidate.line) ||
      (candidate.endLine !== undefined &&
        (!validLine(candidate.endLine) || candidate.endLine < candidate.line)) ||
      !validCount(candidate.rowCount) ||
      !validCount(candidate.dataRowCount) ||
      candidate.dataRowCount > candidate.rowCount ||
      (candidate.columnCount !== undefined && !validCount(candidate.columnCount))
    ) {
      throw new Error(INVALID_INPUT);
    }
    return {
      kind: 'data_table',
      line: candidate.line,
      ...(candidate.endLine === undefined ? {} : { endLine: candidate.endLine }),
      rowCount: candidate.rowCount,
      dataRowCount: candidate.dataRowCount,
      ...(candidate.columnCount === undefined ? {} : { columnCount: candidate.columnCount }),
    };
  }
  if (candidate.kind === 'doc_string') {
    if (
      !validLine(candidate.line) ||
      (candidate.endLine !== undefined &&
        (!validLine(candidate.endLine) || candidate.endLine < candidate.line)) ||
      (candidate.lineCount !== undefined && !validCount(candidate.lineCount))
    ) {
      throw new Error(INVALID_INPUT);
    }
    return {
      kind: 'doc_string',
      line: candidate.line,
      ...(candidate.endLine === undefined ? {} : { endLine: candidate.endLine }),
      ...(candidate.lineCount === undefined ? {} : { lineCount: candidate.lineCount }),
    };
  }
  throw new Error(INVALID_INPUT);
}

function projectReference(value: unknown): RequirementTraceReference {
  if (!value || typeof value !== 'object') throw new Error(INVALID_INPUT);
  const candidate = value as Partial<RequirementTraceReference>;
  if (!validKind(candidate.kind) || !validIdentifier(candidate.identifier)) {
    throw new Error(INVALID_INPUT);
  }
  return { kind: candidate.kind, identifier: candidate.identifier };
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

interface AnalyzedStep {
  readonly location: GherkinStepLocation;
  readonly stepText: string;
  readonly argument: GherkinStepArgumentSummary;
  readonly reasons: readonly GherkinStepArgumentUnassessedReason[];
  readonly referenceKeys: readonly RequirementTraceReference[];
}

interface AnalyzedRevision {
  readonly byId: Map<string, AnalyzedStep>;
  readonly ambiguousIdEntries: readonly {
    readonly stepId: string;
    readonly location: GherkinStepLocation;
  }[];
  readonly resolvedByStepId: Map<string, Map<string, GherkinStepRequirementRef>>;
  readonly ambiguousByStepId: Map<
    string,
    Map<string, { readonly kind: RequirementTraceTargetKind; readonly identifier: string }>
  >;
  readonly incompleteInventoryEntries: readonly {
    readonly stepId: string;
    readonly location: GherkinStepLocation;
    readonly kind: RequirementTraceTargetKind;
    readonly identifier: string;
  }[];
}

function analyzeRevision(input: GherkinStepArgumentRevisionInput): AnalyzedRevision {
  if (
    !input ||
    typeof input !== 'object' ||
    !Array.isArray(input.steps) ||
    !Array.isArray(input.authorizedTargets) ||
    input.steps.length > GHERKIN_STEP_ARGUMENT_LOSS_LIMITS.maxSteps ||
    input.authorizedTargets.length > GHERKIN_STEP_ARGUMENT_LOSS_LIMITS.maxTargets ||
    typeof input.inventoryComplete !== 'boolean' ||
    (input.extractionComplete !== undefined && typeof input.extractionComplete !== 'boolean')
  ) {
    throw new Error(INVALID_INPUT);
  }

  const projectedTargets = input.authorizedTargets.map(projectAuthorizedTarget);

  let totalReferences = 0;
  const idCounts = new Map<string, number>();
  const locCounts = new Map<string, number>();
  const validatedSteps: {
    readonly location: GherkinStepLocation;
    readonly stepText: string;
    readonly argument: GherkinStepArgumentSummary;
    readonly extractionComplete: boolean;
    readonly references: readonly RequirementTraceReference[];
  }[] = [];

  for (const step of input.steps) {
    if (
      !step ||
      typeof step !== 'object' ||
      !text(step.id, 256) ||
      !text(step.scenarioId, 256) ||
      (step.ruleId !== undefined && !text(step.ruleId, 128)) ||
      !pathValid(step.path) ||
      !validLine(step.line) ||
      !text(step.scenarioName, 256) ||
      !validLine(step.scenarioLine) ||
      !text(step.stepText, 1024) ||
      !Array.isArray(step.references) ||
      (step.extractionComplete !== undefined && typeof step.extractionComplete !== 'boolean')
    ) {
      throw new Error(INVALID_INPUT);
    }

    totalReferences += step.references.length;
    if (totalReferences > GHERKIN_STEP_ARGUMENT_LOSS_LIMITS.maxTotalReferences) {
      throw new Error(INVALID_INPUT);
    }

    const projectedRefs = step.references.map(projectReference);
    const argument = projectArgument(step.argument);
    const location: GherkinStepLocation = {
      id: step.id,
      path: step.path,
      line: step.line,
      scenarioId: step.scenarioId,
      scenarioName: step.scenarioName,
      scenarioLine: step.scenarioLine,
      ...(step.ruleId === undefined ? {} : { ruleId: step.ruleId }),
    };

    idCounts.set(step.id, (idCounts.get(step.id) ?? 0) + 1);
    const locKey = locationKey(location);
    locCounts.set(locKey, (locCounts.get(locKey) ?? 0) + 1);

    validatedSteps.push({
      location,
      stepText: step.stepText,
      argument,
      extractionComplete: step.extractionComplete ?? true,
      references: projectedRefs,
    });
  }

  const byId = new Map<string, AnalyzedStep>();
  const ambiguousIdEntries: {
    readonly stepId: string;
    readonly location: GherkinStepLocation;
  }[] = [];

  // Use a unique synthetic line index when delegating to correlateRequirementTraceLinks
  // so distinct steps sharing a file/scenario/name never collide during join-back.
  const stepIdBySyntheticLine = new Map<number, string>();
  const correlationScenarios: {
    readonly path: string;
    readonly line: number;
    readonly name: string;
    readonly references: readonly RequirementTraceReference[];
  }[] = [];

  for (let i = 0; i < validatedSteps.length; i += 1) {
    const step = validatedSteps[i]!;
    const isDuplicateId = (idCounts.get(step.location.id) ?? 0) > 1;
    if (isDuplicateId) {
      ambiguousIdEntries.push({ stepId: step.location.id, location: step.location });
      continue;
    }

    const isDuplicateLocation = (locCounts.get(locationKey(step.location)) ?? 0) > 1;
    const reasons: GherkinStepArgumentUnassessedReason[] = [];
    if (isDuplicateLocation) {
      reasons.push('ambiguous_step_location');
    }
    if (input.extractionComplete === false || !step.extractionComplete) {
      reasons.push('incomplete_extraction');
    }

    byId.set(step.location.id, {
      location: step.location,
      stepText: step.stepText,
      argument: step.argument,
      reasons,
      referenceKeys: step.references,
    });

    if (!isDuplicateLocation) {
      const syntheticLine = i + 1;
      stepIdBySyntheticLine.set(syntheticLine, step.location.id);
      correlationScenarios.push({
        path: step.location.path,
        line: syntheticLine,
        name: step.location.scenarioName,
        references: step.references,
      });
    }
  }

  let correlation: ReturnType<typeof correlateRequirementTraceLinks>;
  try {
    correlation = correlateRequirementTraceLinks({
      scenarios: correlationScenarios,
      linkedTargets: projectedTargets,
      inventoryComplete: input.inventoryComplete,
    });
  } catch {
    throw new Error(INVALID_INPUT);
  }

  const targetsByRef = new Map<string, Map<string, AuthorizedRequirementTraceTarget>>();
  for (const target of projectedTargets) {
    const key = refKey(target);
    const matches = targetsByRef.get(key) ?? new Map<string, AuthorizedRequirementTraceTarget>();
    matches.set(targetIdentity(target), target);
    targetsByRef.set(key, matches);
  }
  const uniqueTargetByRef = new Map<string, AuthorizedRequirementTraceTarget>();
  for (const [key, matches] of targetsByRef) {
    if (matches.size === 1) {
      const [only] = matches.values();
      if (only) uniqueTargetByRef.set(key, only);
    }
  }

  const resolvedByStepId = new Map<string, Map<string, GherkinStepRequirementRef>>();
  for (const row of correlation.resolved) {
    const stepId = stepIdBySyntheticLine.get(row.line);
    if (!stepId) continue;
    const key = refKey(row);
    const authorized = uniqueTargetByRef.get(key);
    if (!authorized) continue;
    const refs = resolvedByStepId.get(stepId) ?? new Map<string, GherkinStepRequirementRef>();
    refs.set(key, {
      kind: row.kind,
      identifier: row.identifier,
      ...(authorized.source === undefined ? {} : { source: authorized.source }),
    });
    resolvedByStepId.set(stepId, refs);
  }

  const ambiguousByStepId = new Map<
    string,
    Map<string, { readonly kind: RequirementTraceTargetKind; readonly identifier: string }>
  >();
  for (const row of correlation.ambiguous) {
    const stepId = stepIdBySyntheticLine.get(row.line);
    if (!stepId) continue;
    const refs =
      ambiguousByStepId.get(stepId) ??
      new Map<string, { readonly kind: RequirementTraceTargetKind; readonly identifier: string }>();
    refs.set(refKey(row), { kind: row.kind, identifier: row.identifier });
    ambiguousByStepId.set(stepId, refs);
  }

  const incompleteInventoryEntries: {
    readonly stepId: string;
    readonly location: GherkinStepLocation;
    readonly kind: RequirementTraceTargetKind;
    readonly identifier: string;
  }[] = [];
  if (!input.inventoryComplete) {
    for (const scenario of correlationScenarios) {
      const stepId = stepIdBySyntheticLine.get(scenario.line);
      if (!stepId) continue;
      const analyzedStep = byId.get(stepId);
      if (!analyzedStep) continue;
      for (const ref of scenario.references) {
        incompleteInventoryEntries.push({
          stepId,
          location: analyzedStep.location,
          kind: ref.kind,
          identifier: ref.identifier,
        });
      }
    }
  }

  return {
    byId,
    ambiguousIdEntries,
    resolvedByStepId,
    ambiguousByStepId,
    incompleteInventoryEntries,
  };
}

function classifyLoss(
  previous: GherkinStepArgumentSummary,
  head: GherkinStepArgumentSummary,
): GherkinStepArgumentLossKind | null {
  if (previous.kind === 'none') return null;
  if (head.kind === 'none') return 'argument_removed';
  if (previous.kind !== head.kind) return 'argument_kind_switched';
  if (previous.kind === 'data_table' && head.kind === 'data_table') {
    if (previous.dataRowCount > 0 && head.dataRowCount === 0) {
      return 'data_table_emptied';
    }
  }
  return null;
}

function hasSameRequirementScope(
  previousRefs: Map<string, GherkinStepRequirementRef> | undefined,
  headRefs: Map<string, GherkinStepRequirementRef> | undefined,
): boolean {
  const prevSize = previousRefs?.size ?? 0;
  const headSize = headRefs?.size ?? 0;
  if (prevSize !== headSize) return false;
  if (!previousRefs || !headRefs) return true;
  for (const [key, prevRef] of previousRefs) {
    const headRef = headRefs.get(key);
    if (!headRef || prevRef.source !== headRef.source) return false;
  }
  return true;
}

/**
 * Compares attached data tables and doc strings on retained Gherkin steps
 * across two caller-supplied revisions (`previous` and `head`).
 *
 * Steps are matched strictly by caller-supplied stable `id`. Requirement
 * references are authorized through `correlateRequirementTraceLinks`. Outputs
 * contain only locations and counts — never table contents or document text —
 * and are capped at `model_inferred` without implying test execution.
 */
export function detectGherkinStepArgumentLoss(input: {
  readonly previous: GherkinStepArgumentRevisionInput;
  readonly head: GherkinStepArgumentRevisionInput;
}): GherkinStepArgumentLossResult {
  if (!input || typeof input !== 'object' || !input.previous || !input.head) {
    throw new Error(INVALID_INPUT);
  }

  const previous = analyzeRevision(input.previous);
  const head = analyzeRevision(input.head);

  const allUnassessed: GherkinStepArgumentUnassessed[] = [];
  const seenUnassessed = new Set<string>();
  const pushUnassessed = (entry: GherkinStepArgumentUnassessed) => {
    const key = JSON.stringify([
      entry.stage,
      entry.stepId,
      entry.reason,
      entry.kind ?? null,
      entry.identifier ?? null,
      entry.location.path,
      entry.location.line,
      entry.location.scenarioId,
      entry.location.scenarioName,
      entry.location.scenarioLine,
      entry.location.ruleId ?? null,
    ]);
    if (seenUnassessed.has(key)) return;
    seenUnassessed.add(key);
    allUnassessed.push(entry);
  };

  for (const entry of previous.ambiguousIdEntries) {
    pushUnassessed({
      stepId: entry.stepId,
      reason: 'ambiguous_step_identity',
      stage: 'previous',
      location: entry.location,
    });
  }
  for (const entry of head.ambiguousIdEntries) {
    pushUnassessed({
      stepId: entry.stepId,
      reason: 'ambiguous_step_identity',
      stage: 'head',
      location: entry.location,
    });
  }

  for (const [stage, analyzed] of [['previous', previous] as const, ['head', head] as const]) {
    for (const [stepId, step] of analyzed.byId) {
      for (const reason of step.reasons) {
        pushUnassessed({
          stepId,
          reason,
          stage,
          location: step.location,
        });
      }
      const ambiguousRefs = analyzed.ambiguousByStepId.get(stepId);
      if (ambiguousRefs) {
        for (const ref of ambiguousRefs.values()) {
          pushUnassessed({
            stepId,
            reason: 'ambiguous_link',
            stage,
            location: step.location,
            kind: ref.kind,
            identifier: ref.identifier,
          });
        }
      }
    }
    for (const row of analyzed.incompleteInventoryEntries) {
      pushUnassessed({
        stepId: row.stepId,
        reason: 'incomplete_inventory',
        stage,
        location: row.location,
        kind: row.kind,
        identifier: row.identifier,
      });
    }
  }

  const incompleteInventoryStepIds = new Set(
    [...previous.incompleteInventoryEntries, ...head.incompleteInventoryEntries].map(
      (row) => row.stepId,
    ),
  );

  const assessedStepIds: string[] = [];
  const allFindings: GherkinStepArgumentFinding[] = [];
  let argumentRemoved = 0;
  let argumentKindSwitched = 0;
  let dataTableEmptied = 0;

  const sharedStepIds = [...previous.byId.keys()].filter((id) => head.byId.has(id)).sort(compare);

  for (const stepId of sharedStepIds) {
    const prevStep = previous.byId.get(stepId)!;
    const headStep = head.byId.get(stepId)!;

    if (prevStep.reasons.length > 0 || headStep.reasons.length > 0) {
      continue;
    }

    if (
      previous.ambiguousByStepId.get(stepId)?.size ||
      head.ambiguousByStepId.get(stepId)?.size ||
      incompleteInventoryStepIds.has(stepId)
    ) {
      continue;
    }

    const prevRefs = previous.resolvedByStepId.get(stepId);
    const headRefs = head.resolvedByStepId.get(stepId);
    if (!hasSameRequirementScope(prevRefs, headRefs)) {
      pushUnassessed({
        stepId,
        reason: 'unstable_requirement_scope',
        stage: 'pair',
        location: headStep.location,
      });
      continue;
    }

    if (prevStep.stepText !== headStep.stepText) {
      pushUnassessed({
        stepId,
        reason: 'step_text_changed',
        stage: 'pair',
        location: headStep.location,
      });
      continue;
    }

    assessedStepIds.push(stepId);

    const affectedRequirements: GherkinStepRequirementRef[] = prevRefs
      ? [...prevRefs.values()].sort(
          (a, b) =>
            compare(a.kind, b.kind) ||
            compare(a.identifier, b.identifier) ||
            compare(a.source ?? '', b.source ?? ''),
        )
      : [];

    if (affectedRequirements.length === 0) {
      continue;
    }

    const lossKind = classifyLoss(prevStep.argument, headStep.argument);
    if (!lossKind) continue;

    if (lossKind === 'argument_removed') argumentRemoved += 1;
    else if (lossKind === 'argument_kind_switched') argumentKindSwitched += 1;
    else if (lossKind === 'data_table_emptied') dataTableEmptied += 1;

    allFindings.push({
      stepId,
      lossKind,
      previousLocation: prevStep.location,
      headLocation: headStep.location,
      previousArgument: prevStep.argument,
      headArgument: headStep.argument,
      affectedRequirements,
      evidenceLevel: 'model_inferred',
      representsTestExecution: false,
    });
  }

  allFindings.sort(
    (a, b) =>
      compare(a.headLocation.path, b.headLocation.path) ||
      a.headLocation.line - b.headLocation.line ||
      compare(a.stepId, b.stepId) ||
      compare(a.lossKind, b.lossKind),
  );

  allUnassessed.sort(
    (a, b) =>
      compare(a.stage, b.stage) ||
      compare(a.stepId, b.stepId) ||
      compare(a.reason, b.reason) ||
      compare(a.kind ?? '', b.kind ?? '') ||
      compare(a.identifier ?? '', b.identifier ?? '') ||
      compare(a.location.path, b.location.path) ||
      a.location.line - b.location.line ||
      compare(a.location.scenarioId, b.location.scenarioId),
  );

  const totalFindings = allFindings.length;
  const totalUnassessed = allUnassessed.length;
  const findings = allFindings.slice(0, GHERKIN_STEP_ARGUMENT_LOSS_LIMITS.maxOutputFindings);
  const unassessed = allUnassessed.slice(0, GHERKIN_STEP_ARGUMENT_LOSS_LIMITS.maxOutputUnassessed);
  const truncated = totalFindings > findings.length || totalUnassessed > unassessed.length;

  return {
    version: GHERKIN_STEP_ARGUMENT_LOSS_VERSION,
    evidenceLevel: 'model_inferred',
    representsTestExecution: false,
    assessedStepIds,
    findings,
    unassessed,
    counts: {
      assessed: assessedStepIds.length,
      totalFindings,
      argumentRemoved,
      argumentKindSwitched,
      dataTableEmptied,
      totalUnassessed,
    },
    truncated,
  };
}
