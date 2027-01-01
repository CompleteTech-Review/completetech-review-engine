import type {
  GherkinDocStringPlaceholder,
  GherkinDocStringUnavailableReason,
} from './gherkin-docstring-bindings.js';
import {
  correlateRequirementTraceLinks,
  type AuthorizedRequirementTraceTarget,
  type RequirementTraceReference,
  type RequirementTraceTargetKind,
} from './requirement-trace-links.js';

/** Offline comparison of declared Gherkin doc string media labels across traced steps. */
export const GHERKIN_DOCSTRING_MEDIA_DRIFT_VERSION = '1.0.0';

export const GHERKIN_DOCSTRING_MEDIA_DRIFT_LIMITS = {
  maxScenarios: 1000,
  maxSteps: 10000,
  maxPlaceholders: 10000,
  maxReferences: 10000,
  maxTargets: 10000,
  maxCorrespondences: 10000,
  maxMediaTypeLength: 128,
  maxDrifts: 1000,
  maxUnassessed: 1000,
  maxAffectedRequirementsPerDrift: 256,
  maxCandidatesPerAmbiguousTarget: 64,
} as const;

export type GherkinDocStringMediaChangeKind = 'added' | 'removed' | 'changed';

export type GherkinDocStringMediaUnassessedReason =
  | 'incomplete_pair'
  | 'doc_string_unavailable'
  | 'ambiguous_correspondence'
  | 'ambiguous_scenario_match'
  | 'ambiguous_step_match'
  | 'partial_step_inventory'
  | 'incomplete_parse'
  | 'ambiguous_trace_target'
  | 'incomplete_inventory';

export type GherkinDocStringMediaAttachment =
  | {
      readonly status: 'parsed';
      /** 1-based opening delimiter line number of the doc string. */
      readonly line: number;
      /** Optional 1-based closing delimiter line number of the doc string. */
      readonly endLine?: number;
      /**
       * Exact caller-declared content-type / media label from the opening delimiter.
       * Omitted, null, or empty string means no media label was declared.
       */
      readonly mediaType?: string | null;
      /** Optional caller-identified placeholder locations (never parsed or copied). */
      readonly placeholders?: readonly GherkinDocStringPlaceholder[];
    }
  | {
      readonly status: 'unavailable';
      /** Optional 1-based opening delimiter line number if known. */
      readonly line?: number;
      /** Why doc string metadata was unavailable. */
      readonly reason?: GherkinDocStringUnavailableReason;
    };

export interface GherkinMediaStep {
  /** Caller-supplied stable step identifier (unique within a scenario). */
  readonly id: string;
  /** 1-based line number of the step within the feature file. */
  readonly line: number;
  /** Optional caller-parsed doc string attachment for this step. */
  readonly docString?: GherkinDocStringMediaAttachment;
}

export interface GherkinMediaScenario {
  /** Caller-supplied stable scenario identifier independent of order, line, or title. */
  readonly id: string;
  readonly path: string;
  readonly line: number;
  readonly name: string;
  /** Optional enclosing Gherkin Rule label to distinguish identical step text across rules. */
  readonly rule?: string;
  readonly references: readonly RequirementTraceReference[];
  readonly steps: readonly GherkinMediaStep[];
  /** Whether this scenario's step inventory is complete (defaults to true). */
  readonly stepInventoryComplete?: boolean;
  /** Whether this scenario parsed completely (defaults to true). */
  readonly parseComplete?: boolean;
}

export interface GherkinMediaRevisionInput {
  readonly scenarios: readonly GherkinMediaScenario[];
  readonly authorizedTargets: readonly AuthorizedRequirementTraceTarget[];
  readonly inventoryComplete: boolean;
  readonly parseComplete?: boolean;
}

export interface GherkinDocStringStepCorrespondence {
  /** Stable scenario identifier in the before snapshot. */
  readonly beforeScenarioId: string;
  /** Stable step identifier in the before snapshot. */
  readonly beforeStepId: string;
  /** Stable scenario identifier in the after snapshot. */
  readonly afterScenarioId: string;
  /** Stable step identifier in the after snapshot. */
  readonly afterStepId: string;
}

export interface GherkinMediaRequirementRef {
  readonly kind: RequirementTraceTargetKind;
  readonly identifier: string;
  readonly source?: string;
}

export interface GherkinMediaStepLocation {
  readonly scenarioId: string;
  readonly stepId: string;
  readonly path: string;
  readonly scenarioLine: number;
  readonly scenarioName: string;
  readonly rule?: string;
  readonly stepLine: number;
  readonly docStringLine: number;
  readonly docStringEndLine?: number;
}

export interface GherkinDocStringMediaDrift {
  readonly changeKind: GherkinDocStringMediaChangeKind;
  readonly beforeMediaType: string | null;
  readonly afterMediaType: string | null;
  readonly beforeLocation: GherkinMediaStepLocation;
  readonly afterLocation: GherkinMediaStepLocation;
  readonly affectedRequirements: readonly GherkinMediaRequirementRef[];
  readonly evidenceLevel: 'model_inferred';
}

export interface GherkinDocStringMediaUnassessed {
  readonly reason: GherkinDocStringMediaUnassessedReason;
  readonly stage?: 'before' | 'after';
  readonly beforeScenarioId?: string;
  readonly beforeStepId?: string;
  readonly afterScenarioId?: string;
  readonly afterStepId?: string;
  readonly path?: string;
  readonly scenarioLine?: number;
  readonly scenarioName?: string;
  readonly rule?: string;
  readonly stepLine?: number;
  readonly docStringLine?: number;
  readonly unavailableReason?: GherkinDocStringUnavailableReason;
  readonly kind?: RequirementTraceTargetKind;
  readonly identifier?: string;
  readonly candidates?: readonly GherkinMediaRequirementRef[];
}

export interface GherkinDocStringMediaDriftResult {
  readonly version: typeof GHERKIN_DOCSTRING_MEDIA_DRIFT_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly representsTestExecution: false;
  readonly comparisonStatus: 'complete' | 'incomplete';
  readonly unchangedPairCount: number;
  readonly drifts: readonly GherkinDocStringMediaDrift[];
  readonly unassessed: readonly GherkinDocStringMediaUnassessed[];
  readonly totalDrifts: number;
  readonly totalUnassessed: number;
  readonly truncated: boolean;
}

const INVALID_INPUT = 'Invalid gherkin doc string media drift input';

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
const validUnavailableReason = (value: unknown): value is GherkinDocStringUnavailableReason =>
  value === 'missing_placeholders' ||
  value === 'unparsed_argument' ||
  value === 'parser_unavailable';
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const refKey = (ref: { readonly kind: RequirementTraceTargetKind; readonly identifier: string }) =>
  JSON.stringify([ref.kind, ref.identifier]);
const targetIdentity = (target: GherkinMediaRequirementRef) =>
  JSON.stringify([target.kind, target.identifier, target.source ?? null]);
const locationJoinKey = (loc: {
  readonly path: string;
  readonly line: number;
  readonly name: string;
}) => JSON.stringify([loc.path, loc.line, loc.name]);
const stepPairKey = (scenarioId: string, stepId: string) => JSON.stringify([scenarioId, stepId]);

const CHANGE_ORDER: Record<GherkinDocStringMediaChangeKind, number> = {
  removed: 0,
  changed: 1,
  added: 2,
};

function normalizeMediaType(value: unknown): string | null {
  if (value === undefined || value === null || value === '') return null;
  if (
    typeof value !== 'string' ||
    value.length > GHERKIN_DOCSTRING_MEDIA_DRIFT_LIMITS.maxMediaTypeLength ||
    /[\0\r\n]/.test(value)
  ) {
    throw new Error(INVALID_INPUT);
  }
  return value;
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

function projectMediaAttachment(
  docString: unknown,
  counter: { placeholders: number },
): SanitizedMediaAttachment {
  if (!docString || typeof docString !== 'object') throw new Error(INVALID_INPUT);
  const candidate = docString as Partial<GherkinDocStringMediaAttachment>;
  if (candidate.status === 'parsed') {
    if (
      !validLine(candidate.line) ||
      (candidate.endLine !== undefined &&
        (!validLine(candidate.endLine) || candidate.endLine < candidate.line))
    ) {
      throw new Error(INVALID_INPUT);
    }
    const mediaType = normalizeMediaType(candidate.mediaType);
    if (candidate.placeholders !== undefined) {
      if (!Array.isArray(candidate.placeholders)) throw new Error(INVALID_INPUT);
      counter.placeholders += candidate.placeholders.length;
      if (counter.placeholders > GHERKIN_DOCSTRING_MEDIA_DRIFT_LIMITS.maxPlaceholders) {
        throw new Error(INVALID_INPUT);
      }
      for (const placeholder of candidate.placeholders) {
        if (
          !placeholder ||
          typeof placeholder !== 'object' ||
          !text(placeholder.name, 128) ||
          !validLine(placeholder.line) ||
          placeholder.line < candidate.line ||
          (candidate.endLine !== undefined && placeholder.line > candidate.endLine)
        ) {
          throw new Error(INVALID_INPUT);
        }
      }
    }
    return {
      status: 'parsed',
      line: candidate.line,
      ...(candidate.endLine === undefined ? {} : { endLine: candidate.endLine }),
      mediaType,
    };
  }
  if (candidate.status === 'unavailable') {
    if (
      (candidate.line !== undefined && !validLine(candidate.line)) ||
      (candidate.reason !== undefined && !validUnavailableReason(candidate.reason))
    ) {
      throw new Error(INVALID_INPUT);
    }
    return {
      status: 'unavailable',
      ...(candidate.line === undefined ? {} : { line: candidate.line }),
      ...(candidate.reason === undefined ? {} : { reason: candidate.reason }),
    };
  }
  throw new Error(INVALID_INPUT);
}

type SanitizedMediaAttachment =
  | {
      readonly status: 'parsed';
      readonly line: number;
      readonly endLine?: number;
      readonly mediaType: string | null;
    }
  | {
      readonly status: 'unavailable';
      readonly line?: number;
      readonly reason?: GherkinDocStringUnavailableReason;
    };

interface SanitizedStep {
  readonly id: string;
  readonly line: number;
  readonly docString?: SanitizedMediaAttachment;
}

interface AnalyzedScenario {
  readonly id: string;
  readonly path: string;
  readonly line: number;
  readonly name: string;
  readonly rule?: string;
  readonly stepInventoryComplete: boolean;
  readonly parseComplete: boolean;
  readonly duplicateLocation: boolean;
  readonly stepById: Map<string, SanitizedStep>;
  readonly duplicateStepIds: Set<string>;
}

interface AnalyzedRevision {
  readonly byId: Map<string, AnalyzedScenario>;
  readonly duplicateScenarioIds: Set<string>;
  readonly resolvedByScenarioId: Map<string, Map<string, GherkinMediaRequirementRef>>;
  readonly unassessed: readonly GherkinDocStringMediaUnassessed[];
}

function analyzeRevision(
  input: GherkinMediaRevisionInput,
  stage: 'before' | 'after',
): AnalyzedRevision {
  if (
    !input ||
    typeof input !== 'object' ||
    !Array.isArray(input.scenarios) ||
    !Array.isArray(input.authorizedTargets) ||
    typeof input.inventoryComplete !== 'boolean' ||
    (input.parseComplete !== undefined && typeof input.parseComplete !== 'boolean') ||
    input.scenarios.length > GHERKIN_DOCSTRING_MEDIA_DRIFT_LIMITS.maxScenarios ||
    input.authorizedTargets.length > GHERKIN_DOCSTRING_MEDIA_DRIFT_LIMITS.maxTargets
  ) {
    throw new Error(INVALID_INPUT);
  }

  const projectedTargets = input.authorizedTargets.map(projectAuthorizedTarget);
  const targetsByRef = new Map<string, Map<string, GherkinMediaRequirementRef>>();
  for (const target of projectedTargets) {
    const key = refKey(target);
    const matches = targetsByRef.get(key) ?? new Map<string, GherkinMediaRequirementRef>();
    matches.set(targetIdentity(target), target);
    targetsByRef.set(key, matches);
  }

  const idCounts = new Map<string, number>();
  const locationCounts = new Map<string, number>();
  const counter = { placeholders: 0 };
  let stepCount = 0;
  let referenceCount = 0;

  const validatedScenarios: {
    readonly id: string;
    readonly path: string;
    readonly line: number;
    readonly name: string;
    readonly rule?: string;
    readonly references: readonly RequirementTraceReference[];
    readonly steps: readonly SanitizedStep[];
    readonly stepInventoryComplete: boolean;
    readonly parseComplete: boolean;
  }[] = [];

  for (const scenario of input.scenarios) {
    if (
      !scenario ||
      typeof scenario !== 'object' ||
      !text(scenario.id, 256) ||
      !pathValid(scenario.path) ||
      !validLine(scenario.line) ||
      !text(scenario.name, 256) ||
      (scenario.rule !== undefined && !text(scenario.rule, 256)) ||
      !Array.isArray(scenario.references) ||
      !Array.isArray(scenario.steps) ||
      (scenario.stepInventoryComplete !== undefined &&
        typeof scenario.stepInventoryComplete !== 'boolean') ||
      (scenario.parseComplete !== undefined && typeof scenario.parseComplete !== 'boolean')
    ) {
      throw new Error(INVALID_INPUT);
    }

    stepCount += scenario.steps.length;
    referenceCount += scenario.references.length;
    if (
      stepCount > GHERKIN_DOCSTRING_MEDIA_DRIFT_LIMITS.maxSteps ||
      referenceCount > GHERKIN_DOCSTRING_MEDIA_DRIFT_LIMITS.maxReferences
    ) {
      throw new Error(INVALID_INPUT);
    }

    const references = scenario.references.map(projectReference);
    const steps: SanitizedStep[] = [];
    for (const step of scenario.steps) {
      if (!step || typeof step !== 'object' || !text(step.id, 256) || !validLine(step.line)) {
        throw new Error(INVALID_INPUT);
      }
      steps.push({
        id: step.id,
        line: step.line,
        ...(step.docString === undefined
          ? {}
          : { docString: projectMediaAttachment(step.docString, counter) }),
      });
    }

    idCounts.set(scenario.id, (idCounts.get(scenario.id) ?? 0) + 1);
    const locKey = locationJoinKey(scenario);
    locationCounts.set(locKey, (locationCounts.get(locKey) ?? 0) + 1);

    validatedScenarios.push({
      id: scenario.id,
      path: scenario.path,
      line: scenario.line,
      name: scenario.name,
      ...(scenario.rule === undefined ? {} : { rule: scenario.rule }),
      references,
      steps,
      stepInventoryComplete: scenario.stepInventoryComplete !== false,
      parseComplete: input.parseComplete !== false && scenario.parseComplete !== false,
    });
  }

  const byId = new Map<string, AnalyzedScenario>();
  const duplicateScenarioIds = new Set<string>();
  const idByUniqueLocation = new Map<string, string>();
  const correlationScenarios: {
    readonly path: string;
    readonly line: number;
    readonly name: string;
    readonly references: readonly RequirementTraceReference[];
  }[] = [];
  const unassessed: GherkinDocStringMediaUnassessed[] = [];

  for (const scenario of validatedScenarios) {
    const isDuplicateId = (idCounts.get(scenario.id) ?? 0) > 1;
    const locKey = locationJoinKey(scenario);
    const isDuplicateLocation = (locationCounts.get(locKey) ?? 0) > 1;

    if (isDuplicateId) {
      duplicateScenarioIds.add(scenario.id);
      unassessed.push({
        reason: 'ambiguous_scenario_match',
        stage,
        ...(stage === 'before'
          ? { beforeScenarioId: scenario.id }
          : { afterScenarioId: scenario.id }),
        path: scenario.path,
        scenarioLine: scenario.line,
        scenarioName: scenario.name,
        ...(scenario.rule === undefined ? {} : { rule: scenario.rule }),
      });
      continue;
    }

    if (isDuplicateLocation) {
      unassessed.push({
        reason: 'ambiguous_scenario_match',
        stage,
        ...(stage === 'before'
          ? { beforeScenarioId: scenario.id }
          : { afterScenarioId: scenario.id }),
        path: scenario.path,
        scenarioLine: scenario.line,
        scenarioName: scenario.name,
        ...(scenario.rule === undefined ? {} : { rule: scenario.rule }),
      });
    } else {
      idByUniqueLocation.set(locKey, scenario.id);
      correlationScenarios.push({
        path: scenario.path,
        line: scenario.line,
        name: scenario.name,
        references: scenario.references,
      });
    }

    const stepCounts = new Map<string, number>();
    for (const step of scenario.steps) {
      stepCounts.set(step.id, (stepCounts.get(step.id) ?? 0) + 1);
    }
    const duplicateStepIds = new Set<string>();
    const stepById = new Map<string, SanitizedStep>();
    for (const step of scenario.steps) {
      if ((stepCounts.get(step.id) ?? 0) > 1) {
        duplicateStepIds.add(step.id);
      } else {
        stepById.set(step.id, step);
      }
    }

    byId.set(scenario.id, {
      id: scenario.id,
      path: scenario.path,
      line: scenario.line,
      name: scenario.name,
      ...(scenario.rule === undefined ? {} : { rule: scenario.rule }),
      stepInventoryComplete: scenario.stepInventoryComplete,
      parseComplete: scenario.parseComplete,
      duplicateLocation: isDuplicateLocation,
      stepById,
      duplicateStepIds,
    });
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

  const resolvedByScenarioId = new Map<string, Map<string, GherkinMediaRequirementRef>>();

  for (const entry of correlation.resolved) {
    const scenarioId = idByUniqueLocation.get(
      locationJoinKey({ path: entry.path, line: entry.line, name: entry.scenario }),
    );
    if (!scenarioId) continue;
    const matches = targetsByRef.get(refKey(entry));
    const single = matches && matches.size === 1 ? [...matches.values()][0] : undefined;
    if (!single) continue;
    const map =
      resolvedByScenarioId.get(scenarioId) ?? new Map<string, GherkinMediaRequirementRef>();
    map.set(targetIdentity(single), single);
    resolvedByScenarioId.set(scenarioId, map);
  }

  for (const entry of correlation.ambiguous) {
    const scenarioId = idByUniqueLocation.get(
      locationJoinKey({ path: entry.path, line: entry.line, name: entry.scenario }),
    );
    const scenario = scenarioId ? byId.get(scenarioId) : undefined;
    const sortedCandidates = [...entry.candidates]
      .sort((a, b) => compare(targetIdentity(a), targetIdentity(b)))
      .slice(0, GHERKIN_DOCSTRING_MEDIA_DRIFT_LIMITS.maxCandidatesPerAmbiguousTarget);
    unassessed.push({
      reason: 'ambiguous_trace_target',
      stage,
      ...(scenarioId === undefined
        ? {}
        : stage === 'before'
          ? { beforeScenarioId: scenarioId }
          : { afterScenarioId: scenarioId }),
      path: entry.path,
      scenarioLine: entry.line,
      scenarioName: entry.scenario,
      ...(scenario?.rule === undefined ? {} : { rule: scenario.rule }),
      kind: entry.kind,
      identifier: entry.identifier,
      candidates: sortedCandidates,
    });
  }

  for (const entry of correlation.missing) {
    if (entry.status !== 'unknown') continue;
    const scenarioId = idByUniqueLocation.get(
      locationJoinKey({ path: entry.path, line: entry.line, name: entry.scenario }),
    );
    const scenario = scenarioId ? byId.get(scenarioId) : undefined;
    unassessed.push({
      reason: 'incomplete_inventory',
      stage,
      ...(scenarioId === undefined
        ? {}
        : stage === 'before'
          ? { beforeScenarioId: scenarioId }
          : { afterScenarioId: scenarioId }),
      path: entry.path,
      scenarioLine: entry.line,
      scenarioName: entry.scenario,
      ...(scenario?.rule === undefined ? {} : { rule: scenario.rule }),
      kind: entry.kind,
      identifier: entry.identifier,
    });
  }

  return { byId, duplicateScenarioIds, resolvedByScenarioId, unassessed };
}

function buildLocation(
  scenario: AnalyzedScenario,
  step: SanitizedStep,
  docString: Extract<SanitizedMediaAttachment, { status: 'parsed' }>,
): GherkinMediaStepLocation {
  return {
    scenarioId: scenario.id,
    stepId: step.id,
    path: scenario.path,
    scenarioLine: scenario.line,
    scenarioName: scenario.name,
    ...(scenario.rule === undefined ? {} : { rule: scenario.rule }),
    stepLine: step.line,
    docStringLine: docString.line,
    ...(docString.endLine === undefined ? {} : { docStringEndLine: docString.endLine }),
  };
}

function sortRequirements(
  beforeMap: Map<string, GherkinMediaRequirementRef> | undefined,
  afterMap: Map<string, GherkinMediaRequirementRef> | undefined,
): { readonly items: GherkinMediaRequirementRef[]; readonly truncated: boolean } {
  const combined = new Map<string, GherkinMediaRequirementRef>();
  if (beforeMap) {
    for (const [key, ref] of beforeMap) combined.set(key, ref);
  }
  if (afterMap) {
    for (const [key, ref] of afterMap) combined.set(key, ref);
  }
  const sorted = [...combined.values()].sort(
    (a, b) =>
      compare(a.kind, b.kind) ||
      compare(a.identifier, b.identifier) ||
      compare(a.source ?? '', b.source ?? ''),
  );
  const limit = GHERKIN_DOCSTRING_MEDIA_DRIFT_LIMITS.maxAffectedRequirementsPerDrift;
  return {
    items: sorted.slice(0, limit),
    truncated: sorted.length > limit,
  };
}

/**
 * Compares exact caller-declared Gherkin doc string media labels across explicitly
 * corresponded scenario/step pairs. Never parses feature files or doc string bodies,
 * never executes scenarios, and keeps all outputs at `model_inferred`.
 *
 * A removed media declaration (`parsed` with `mediaType: null` / omitted) is distinct
 * from an unavailable attachment (`status: 'unavailable'`).
 */
export function analyzeGherkinDocStringMediaDrift(input: {
  readonly before: GherkinMediaRevisionInput;
  readonly after: GherkinMediaRevisionInput;
  readonly correspondences: readonly GherkinDocStringStepCorrespondence[];
}): GherkinDocStringMediaDriftResult {
  if (
    !input ||
    typeof input !== 'object' ||
    !Array.isArray(input.correspondences) ||
    input.correspondences.length > GHERKIN_DOCSTRING_MEDIA_DRIFT_LIMITS.maxCorrespondences
  ) {
    throw new Error(INVALID_INPUT);
  }

  const beforeRev = analyzeRevision(input.before, 'before');
  const afterRev = analyzeRevision(input.after, 'after');

  const uniqueCorrespondences = new Map<string, GherkinDocStringStepCorrespondence>();
  for (const corr of input.correspondences) {
    if (
      !corr ||
      typeof corr !== 'object' ||
      !text(corr.beforeScenarioId, 256) ||
      !text(corr.beforeStepId, 256) ||
      !text(corr.afterScenarioId, 256) ||
      !text(corr.afterStepId, 256)
    ) {
      throw new Error(INVALID_INPUT);
    }
    const key = JSON.stringify([
      corr.beforeScenarioId,
      corr.beforeStepId,
      corr.afterScenarioId,
      corr.afterStepId,
    ]);
    uniqueCorrespondences.set(key, {
      beforeScenarioId: corr.beforeScenarioId,
      beforeStepId: corr.beforeStepId,
      afterScenarioId: corr.afterScenarioId,
      afterStepId: corr.afterStepId,
    });
  }

  const beforeTargets = new Map<string, Set<string>>();
  const afterTargets = new Map<string, Set<string>>();
  for (const corr of uniqueCorrespondences.values()) {
    const bKey = stepPairKey(corr.beforeScenarioId, corr.beforeStepId);
    const aKey = stepPairKey(corr.afterScenarioId, corr.afterStepId);
    const bSet = beforeTargets.get(bKey) ?? new Set<string>();
    bSet.add(aKey);
    beforeTargets.set(bKey, bSet);
    const aSet = afterTargets.get(aKey) ?? new Set<string>();
    aSet.add(bKey);
    afterTargets.set(aKey, aSet);
  }

  const drifts: GherkinDocStringMediaDrift[] = [];
  const unassessed: GherkinDocStringMediaUnassessed[] = [
    ...beforeRev.unassessed,
    ...afterRev.unassessed,
  ];
  let unchangedPairCount = 0;
  let truncated = false;

  const sortedCorrespondences = [...uniqueCorrespondences.values()].sort(
    (a, b) =>
      compare(a.beforeScenarioId, b.beforeScenarioId) ||
      compare(a.beforeStepId, b.beforeStepId) ||
      compare(a.afterScenarioId, b.afterScenarioId) ||
      compare(a.afterStepId, b.afterStepId),
  );

  for (const corr of sortedCorrespondences) {
    const bKey = stepPairKey(corr.beforeScenarioId, corr.beforeStepId);
    const aKey = stepPairKey(corr.afterScenarioId, corr.afterStepId);
    const baseCorr = {
      beforeScenarioId: corr.beforeScenarioId,
      beforeStepId: corr.beforeStepId,
      afterScenarioId: corr.afterScenarioId,
      afterStepId: corr.afterStepId,
    };

    if ((beforeTargets.get(bKey)?.size ?? 0) > 1 || (afterTargets.get(aKey)?.size ?? 0) > 1) {
      unassessed.push({ reason: 'ambiguous_correspondence', ...baseCorr });
      continue;
    }

    if (beforeRev.duplicateScenarioIds.has(corr.beforeScenarioId)) {
      unassessed.push({ reason: 'ambiguous_scenario_match', stage: 'before', ...baseCorr });
      continue;
    }
    if (afterRev.duplicateScenarioIds.has(corr.afterScenarioId)) {
      unassessed.push({ reason: 'ambiguous_scenario_match', stage: 'after', ...baseCorr });
      continue;
    }

    const beforeScenario = beforeRev.byId.get(corr.beforeScenarioId);
    if (!beforeScenario) {
      unassessed.push({ reason: 'incomplete_pair', stage: 'before', ...baseCorr });
      continue;
    }
    const afterScenario = afterRev.byId.get(corr.afterScenarioId);
    if (!afterScenario) {
      unassessed.push({ reason: 'incomplete_pair', stage: 'after', ...baseCorr });
      continue;
    }

    if (beforeScenario.duplicateStepIds.has(corr.beforeStepId)) {
      unassessed.push({
        reason: 'ambiguous_step_match',
        stage: 'before',
        ...baseCorr,
        path: beforeScenario.path,
        scenarioLine: beforeScenario.line,
        scenarioName: beforeScenario.name,
        ...(beforeScenario.rule === undefined ? {} : { rule: beforeScenario.rule }),
      });
      continue;
    }
    if (afterScenario.duplicateStepIds.has(corr.afterStepId)) {
      unassessed.push({
        reason: 'ambiguous_step_match',
        stage: 'after',
        ...baseCorr,
        path: afterScenario.path,
        scenarioLine: afterScenario.line,
        scenarioName: afterScenario.name,
        ...(afterScenario.rule === undefined ? {} : { rule: afterScenario.rule }),
      });
      continue;
    }

    if (!beforeScenario.parseComplete) {
      unassessed.push({ reason: 'incomplete_parse', stage: 'before', ...baseCorr });
      continue;
    }
    if (!afterScenario.parseComplete) {
      unassessed.push({ reason: 'incomplete_parse', stage: 'after', ...baseCorr });
      continue;
    }
    if (!beforeScenario.stepInventoryComplete) {
      unassessed.push({ reason: 'partial_step_inventory', stage: 'before', ...baseCorr });
      continue;
    }
    if (!afterScenario.stepInventoryComplete) {
      unassessed.push({ reason: 'partial_step_inventory', stage: 'after', ...baseCorr });
      continue;
    }

    const beforeStep = beforeScenario.stepById.get(corr.beforeStepId);
    if (!beforeStep) {
      unassessed.push({ reason: 'incomplete_pair', stage: 'before', ...baseCorr });
      continue;
    }
    const afterStep = afterScenario.stepById.get(corr.afterStepId);
    if (!afterStep) {
      unassessed.push({ reason: 'incomplete_pair', stage: 'after', ...baseCorr });
      continue;
    }

    if (!beforeStep.docString) {
      unassessed.push({
        reason: 'incomplete_pair',
        stage: 'before',
        ...baseCorr,
        path: beforeScenario.path,
        scenarioLine: beforeScenario.line,
        scenarioName: beforeScenario.name,
        ...(beforeScenario.rule === undefined ? {} : { rule: beforeScenario.rule }),
        stepLine: beforeStep.line,
      });
      continue;
    }
    if (!afterStep.docString) {
      unassessed.push({
        reason: 'incomplete_pair',
        stage: 'after',
        ...baseCorr,
        path: afterScenario.path,
        scenarioLine: afterScenario.line,
        scenarioName: afterScenario.name,
        ...(afterScenario.rule === undefined ? {} : { rule: afterScenario.rule }),
        stepLine: afterStep.line,
      });
      continue;
    }

    if (beforeStep.docString.status === 'unavailable') {
      unassessed.push({
        reason: 'doc_string_unavailable',
        stage: 'before',
        ...baseCorr,
        path: beforeScenario.path,
        scenarioLine: beforeScenario.line,
        scenarioName: beforeScenario.name,
        ...(beforeScenario.rule === undefined ? {} : { rule: beforeScenario.rule }),
        stepLine: beforeStep.line,
        ...(beforeStep.docString.line === undefined
          ? {}
          : { docStringLine: beforeStep.docString.line }),
        ...(beforeStep.docString.reason === undefined
          ? {}
          : { unavailableReason: beforeStep.docString.reason }),
      });
      continue;
    }
    if (afterStep.docString.status === 'unavailable') {
      unassessed.push({
        reason: 'doc_string_unavailable',
        stage: 'after',
        ...baseCorr,
        path: afterScenario.path,
        scenarioLine: afterScenario.line,
        scenarioName: afterScenario.name,
        ...(afterScenario.rule === undefined ? {} : { rule: afterScenario.rule }),
        stepLine: afterStep.line,
        ...(afterStep.docString.line === undefined
          ? {}
          : { docStringLine: afterStep.docString.line }),
        ...(afterStep.docString.reason === undefined
          ? {}
          : { unavailableReason: afterStep.docString.reason }),
      });
      continue;
    }

    const beforeMedia = beforeStep.docString.mediaType;
    const afterMedia = afterStep.docString.mediaType;
    if (beforeMedia === afterMedia) {
      unchangedPairCount += 1;
      continue;
    }

    const changeKind: GherkinDocStringMediaChangeKind =
      beforeMedia === null ? 'added' : afterMedia === null ? 'removed' : 'changed';

    const reqResult = sortRequirements(
      beforeRev.resolvedByScenarioId.get(beforeScenario.id),
      afterRev.resolvedByScenarioId.get(afterScenario.id),
    );
    if (reqResult.truncated) truncated = true;

    drifts.push({
      changeKind,
      beforeMediaType: beforeMedia,
      afterMediaType: afterMedia,
      beforeLocation: buildLocation(beforeScenario, beforeStep, beforeStep.docString),
      afterLocation: buildLocation(afterScenario, afterStep, afterStep.docString),
      affectedRequirements: reqResult.items,
      evidenceLevel: 'model_inferred',
    });
  }

  drifts.sort(
    (a, b) =>
      compare(a.beforeLocation.path, b.beforeLocation.path) ||
      a.beforeLocation.scenarioLine - b.beforeLocation.scenarioLine ||
      compare(a.beforeLocation.scenarioId, b.beforeLocation.scenarioId) ||
      compare(a.beforeLocation.stepId, b.beforeLocation.stepId) ||
      compare(a.afterLocation.path, b.afterLocation.path) ||
      a.afterLocation.scenarioLine - b.afterLocation.scenarioLine ||
      CHANGE_ORDER[a.changeKind] - CHANGE_ORDER[b.changeKind] ||
      compare(a.beforeMediaType ?? '', b.beforeMediaType ?? '') ||
      compare(a.afterMediaType ?? '', b.afterMediaType ?? ''),
  );

  unassessed.sort(
    (a, b) =>
      compare(a.reason, b.reason) ||
      compare(a.stage ?? '', b.stage ?? '') ||
      compare(a.beforeScenarioId ?? '', b.beforeScenarioId ?? '') ||
      compare(a.beforeStepId ?? '', b.beforeStepId ?? '') ||
      compare(a.afterScenarioId ?? '', b.afterScenarioId ?? '') ||
      compare(a.afterStepId ?? '', b.afterStepId ?? '') ||
      compare(a.path ?? '', b.path ?? '') ||
      (a.scenarioLine ?? -1) - (b.scenarioLine ?? -1) ||
      compare(a.kind ?? '', b.kind ?? '') ||
      compare(a.identifier ?? '', b.identifier ?? ''),
  );

  const totalDrifts = drifts.length;
  const totalUnassessed = unassessed.length;
  const cappedDrifts = drifts.slice(0, GHERKIN_DOCSTRING_MEDIA_DRIFT_LIMITS.maxDrifts);
  const cappedUnassessed = unassessed.slice(0, GHERKIN_DOCSTRING_MEDIA_DRIFT_LIMITS.maxUnassessed);
  if (totalDrifts > cappedDrifts.length || totalUnassessed > cappedUnassessed.length) {
    truncated = true;
  }

  return {
    version: GHERKIN_DOCSTRING_MEDIA_DRIFT_VERSION,
    evidenceLevel: 'model_inferred',
    representsTestExecution: false,
    comparisonStatus: totalUnassessed > 0 ? 'incomplete' : 'complete',
    unchangedPairCount,
    drifts: cappedDrifts,
    unassessed: cappedUnassessed,
    totalDrifts,
    totalUnassessed,
    truncated,
  };
}
