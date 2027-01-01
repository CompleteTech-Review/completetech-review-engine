import {
  correlateRequirementTraceLinks,
  type AuthorizedRequirementTraceTarget,
  type RequirementTraceReference,
  type RequirementTraceTargetKind,
} from './requirement-trace-links.js';

/** Offline check for requirement outcome coverage lost when Gherkin scenarios merge. */
export const GHERKIN_TRACE_MERGE_VERSION = '1.0.0';

export const GHERKIN_TRACE_MERGE_LIMITS = {
  maxScenariosPerRevision: 1_000,
  maxMappings: 1_000,
  maxPredecessorsPerMapping: 100,
  maxTotalMappingEdges: 10_000,
  maxLinkedTargets: 1_000,
  maxOutcomesPerScenario: 500,
  maxTotalOutcomesPerRevision: 10_000,
  maxTotalReferencesPerRevision: 10_000,
  maxLine: 1_000_000,
  maxIdLength: 256,
  maxNameLength: 256,
  maxPathLength: 512,
  maxFeatureTitleLength: 256,
  maxOutputFindings: 1_000,
  maxOutputUnassessed: 1_000,
} as const;

export type GherkinTraceMergeUnassessedReason =
  'partial_step_inventory' | 'ambiguous_link' | 'incomplete_inventory' | 'incomplete_mapping';

export interface GherkinNormalizedOutcomeStep {
  /** Caller-normalized Then step identity independent of formatting or line shifts. */
  readonly id: string;
  /** 1-based source line of the former or retained assertion step. */
  readonly line: number;
}

export interface GherkinMergeScenario {
  /** Stable caller-supplied scenario identity within its revision. */
  readonly id: string;
  /** Relative POSIX feature file path. */
  readonly path: string;
  /** Optional feature title preserved for explanation; never used as identity. */
  readonly featureTitle?: string;
  /** 1-based source line of the scenario declaration. */
  readonly line: number;
  /** Scenario title. */
  readonly name: string;
  /** Caller-normalized requirement trace references attached to this scenario. */
  readonly references: readonly RequirementTraceReference[];
  /** Caller-normalized Then step identities and source lines for this scenario. */
  readonly outcomes: readonly GherkinNormalizedOutcomeStep[];
  /** Whether this scenario's Then-step inventory is complete (defaults to true). */
  readonly stepInventoryComplete?: boolean;
}

export interface GherkinMergeRevisionInput {
  readonly scenarios: readonly GherkinMergeScenario[];
  /** Whether step inventories across this revision are complete (defaults to true). */
  readonly stepInventoryComplete?: boolean;
}

export interface GherkinPredecessorMapping {
  /** Scenario ID in `head` replacing or retaining the listed predecessors. */
  readonly successorId: string;
  /** Explicit scenario IDs in `previous` mapped to `successorId` (2+ denotes a merge). */
  readonly predecessorIds: readonly string[];
  /** Whether this successor's predecessor mapping is complete (defaults to true). */
  readonly mappingComplete?: boolean;
}

export interface GherkinTraceMergeInput {
  readonly previous: GherkinMergeRevisionInput;
  readonly head: GherkinMergeRevisionInput;
  readonly mappings: readonly GherkinPredecessorMapping[];
  /** Caller-authenticated and authorized requirement targets bound to this snapshot. */
  readonly linkedTargets: readonly AuthorizedRequirementTraceTarget[];
  /** Whether `linkedTargets` is a complete authorized target inventory. */
  readonly inventoryComplete: boolean;
  /** Whether `mappings` covers all mapped successor scenarios for this comparison (defaults to true). */
  readonly mappingsComplete?: boolean;
}

export interface GherkinTraceMergeRequirement {
  readonly kind: RequirementTraceTargetKind;
  readonly identifier: string;
  readonly source?: string;
}

export interface GherkinMergeScenarioLocation {
  readonly scenarioId: string;
  readonly path: string;
  readonly featureTitle?: string;
  readonly line: number;
  readonly name: string;
}

export interface GherkinFormerAssertionLocation {
  readonly scenarioId: string;
  readonly path: string;
  readonly featureTitle?: string;
  readonly scenarioLine: number;
  readonly scenarioName: string;
  readonly assertionLine: number;
}

export interface GherkinMergedOutcomeLoss {
  readonly requirement: GherkinTraceMergeRequirement;
  readonly missingOutcomeId: string;
  readonly formerAssertions: readonly GherkinFormerAssertionLocation[];
  readonly retainedScenario: GherkinMergeScenarioLocation;
  /** True when the merged successor scenario still carries an authorized link to this requirement. */
  readonly successorRetainsRequirementLink: boolean;
  readonly evidenceLevel: 'model_inferred';
}

export interface GherkinTraceMergeUnassessed {
  readonly stage: 'previous' | 'head' | 'merge';
  readonly reason: GherkinTraceMergeUnassessedReason;
  readonly scenario: GherkinMergeScenarioLocation;
  readonly requirement?: {
    readonly kind: RequirementTraceTargetKind;
    readonly identifier: string;
  };
  readonly evidenceLevel: 'model_inferred';
}

export interface GherkinTraceMergeResult {
  readonly version: typeof GHERKIN_TRACE_MERGE_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly representsTestExecution: false;
  readonly findings: readonly GherkinMergedOutcomeLoss[];
  readonly unassessed: readonly GherkinTraceMergeUnassessed[];
  readonly totalFindings: number;
  readonly totalUnassessed: number;
  readonly truncated: boolean;
  readonly correlation: {
    readonly previous: ReturnType<typeof correlateRequirementTraceLinks>;
    readonly head: ReturnType<typeof correlateRequirementTraceLinks>;
  };
}

const INVALID_INPUT = 'Invalid gherkin trace merge input';
const CONTROL_CHAR_RE = /[\p{Cc}]/u;
const SAFE_PATH_RE = /^(?!\/)(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9_./-]+$/;

const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

const validText = (value: unknown, max: number): value is string =>
  typeof value === 'string' &&
  value.length > 0 &&
  value.length <= max &&
  value.trim().length > 0 &&
  !CONTROL_CHAR_RE.test(value);

const validPath = (value: unknown): value is string =>
  validText(value, GHERKIN_TRACE_MERGE_LIMITS.maxPathLength) && SAFE_PATH_RE.test(value);

const validLine = (value: unknown): value is number =>
  Number.isSafeInteger(value) &&
  (value as number) >= 1 &&
  (value as number) <= GHERKIN_TRACE_MERGE_LIMITS.maxLine;

const refKey = (ref: { readonly kind: RequirementTraceTargetKind; readonly identifier: string }) =>
  JSON.stringify([ref.kind, ref.identifier]);

const locationJoinKey = (loc: {
  readonly path: string;
  readonly line: number;
  readonly name: string;
}) => JSON.stringify([loc.path, loc.line, loc.name]);

const targetIdentity = (target: AuthorizedRequirementTraceTarget) =>
  JSON.stringify([target.kind, target.identifier, target.source ?? null]);

interface AnalyzedScenario {
  readonly location: GherkinMergeScenarioLocation;
  readonly outcomes: readonly GherkinNormalizedOutcomeStep[];
  readonly stepInventoryComplete: boolean;
}

interface AnalyzedRevision {
  readonly byId: Map<string, AnalyzedScenario>;
  readonly correlation: ReturnType<typeof correlateRequirementTraceLinks>;
  readonly resolvedByScenarioId: Map<string, Map<string, GherkinTraceMergeRequirement>>;
  readonly ambiguousByScenarioId: Map<
    string,
    Map<string, { readonly kind: RequirementTraceTargetKind; readonly identifier: string }>
  >;
  readonly unknownByScenarioId: Map<
    string,
    Map<string, { readonly kind: RequirementTraceTargetKind; readonly identifier: string }>
  >;
}

function buildUniqueTargetsByRef(
  linkedTargets: readonly AuthorizedRequirementTraceTarget[],
): Map<string, AuthorizedRequirementTraceTarget> {
  const grouped = new Map<string, Map<string, AuthorizedRequirementTraceTarget>>();
  for (const target of linkedTargets) {
    if (
      !target ||
      typeof target !== 'object' ||
      (target.source !== undefined && !validText(target.source, 64))
    ) {
      throw new Error(INVALID_INPUT);
    }
    const key = refKey(target);
    const matches = grouped.get(key) ?? new Map();
    matches.set(targetIdentity(target), {
      kind: target.kind,
      identifier: target.identifier,
      ...(target.source === undefined ? {} : { source: target.source }),
    });
    grouped.set(key, matches);
  }
  const unique = new Map<string, AuthorizedRequirementTraceTarget>();
  for (const [key, matches] of grouped) {
    if (matches.size === 1) {
      const [only] = matches.values();
      if (only) unique.set(key, only);
    }
  }
  return unique;
}

function analyzeRevision(
  revision: GherkinMergeRevisionInput,
  linkedTargets: readonly AuthorizedRequirementTraceTarget[],
  inventoryComplete: boolean,
  uniqueTargetByRef: Map<string, AuthorizedRequirementTraceTarget>,
): AnalyzedRevision {
  if (
    !revision ||
    typeof revision !== 'object' ||
    !Array.isArray(revision.scenarios) ||
    revision.scenarios.length > GHERKIN_TRACE_MERGE_LIMITS.maxScenariosPerRevision ||
    (revision.stepInventoryComplete !== undefined &&
      typeof revision.stepInventoryComplete !== 'boolean')
  ) {
    throw new Error(INVALID_INPUT);
  }

  const revisionComplete = revision.stepInventoryComplete ?? true;
  const byId = new Map<string, AnalyzedScenario>();
  const idByLocation = new Map<string, string>();
  const correlationScenarios = [];
  let totalOutcomes = 0;
  let totalReferences = 0;

  for (const scenario of revision.scenarios) {
    if (
      !scenario ||
      typeof scenario !== 'object' ||
      !validText(scenario.id, GHERKIN_TRACE_MERGE_LIMITS.maxIdLength) ||
      !validPath(scenario.path) ||
      (scenario.featureTitle !== undefined &&
        !validText(scenario.featureTitle, GHERKIN_TRACE_MERGE_LIMITS.maxFeatureTitleLength)) ||
      !validLine(scenario.line) ||
      !validText(scenario.name, GHERKIN_TRACE_MERGE_LIMITS.maxNameLength) ||
      !Array.isArray(scenario.references) ||
      !Array.isArray(scenario.outcomes) ||
      (scenario.stepInventoryComplete !== undefined &&
        typeof scenario.stepInventoryComplete !== 'boolean') ||
      scenario.outcomes.length > GHERKIN_TRACE_MERGE_LIMITS.maxOutcomesPerScenario ||
      (totalOutcomes += scenario.outcomes.length) >
        GHERKIN_TRACE_MERGE_LIMITS.maxTotalOutcomesPerRevision ||
      (totalReferences += scenario.references.length) >
        GHERKIN_TRACE_MERGE_LIMITS.maxTotalReferencesPerRevision
    ) {
      throw new Error(INVALID_INPUT);
    }

    const joinKey = locationJoinKey(scenario);
    if (byId.has(scenario.id) || idByLocation.has(joinKey)) {
      throw new Error(INVALID_INPUT);
    }

    const validatedOutcomes: GherkinNormalizedOutcomeStep[] = [];
    for (const step of scenario.outcomes) {
      if (
        !step ||
        typeof step !== 'object' ||
        !validText(step.id, GHERKIN_TRACE_MERGE_LIMITS.maxIdLength) ||
        !validLine(step.line)
      ) {
        throw new Error(INVALID_INPUT);
      }
      validatedOutcomes.push({ id: step.id, line: step.line });
    }

    const location: GherkinMergeScenarioLocation = {
      scenarioId: scenario.id,
      path: scenario.path,
      ...(scenario.featureTitle === undefined ? {} : { featureTitle: scenario.featureTitle }),
      line: scenario.line,
      name: scenario.name,
    };

    byId.set(scenario.id, {
      location,
      outcomes: validatedOutcomes,
      stepInventoryComplete: revisionComplete && (scenario.stepInventoryComplete ?? true),
    });
    idByLocation.set(joinKey, scenario.id);
    correlationScenarios.push({
      path: scenario.path,
      line: scenario.line,
      name: scenario.name,
      references: scenario.references,
    });
  }

  let correlation: ReturnType<typeof correlateRequirementTraceLinks>;
  try {
    correlation = correlateRequirementTraceLinks({
      scenarios: correlationScenarios,
      linkedTargets,
      inventoryComplete,
    });
  } catch {
    throw new Error(INVALID_INPUT);
  }

  const resolvedByScenarioId = new Map<string, Map<string, GherkinTraceMergeRequirement>>();
  for (const row of correlation.resolved) {
    const scenarioId = idByLocation.get(
      locationJoinKey({ path: row.path, line: row.line, name: row.scenario }),
    );
    if (!scenarioId) continue;
    const key = refKey(row);
    const authorized = uniqueTargetByRef.get(key);
    if (!authorized) continue;
    const refs = resolvedByScenarioId.get(scenarioId) ?? new Map();
    refs.set(key, {
      kind: row.kind,
      identifier: row.identifier,
      ...(authorized.source === undefined ? {} : { source: authorized.source }),
    });
    resolvedByScenarioId.set(scenarioId, refs);
  }

  const ambiguousByScenarioId = new Map<
    string,
    Map<string, { readonly kind: RequirementTraceTargetKind; readonly identifier: string }>
  >();
  for (const row of correlation.ambiguous) {
    const scenarioId = idByLocation.get(
      locationJoinKey({ path: row.path, line: row.line, name: row.scenario }),
    );
    if (!scenarioId) continue;
    const refs = ambiguousByScenarioId.get(scenarioId) ?? new Map();
    refs.set(refKey(row), { kind: row.kind, identifier: row.identifier });
    ambiguousByScenarioId.set(scenarioId, refs);
  }

  const unknownByScenarioId = new Map<
    string,
    Map<string, { readonly kind: RequirementTraceTargetKind; readonly identifier: string }>
  >();
  for (const row of correlation.missing) {
    if (row.status !== 'unknown') continue;
    const scenarioId = idByLocation.get(
      locationJoinKey({ path: row.path, line: row.line, name: row.scenario }),
    );
    if (!scenarioId) continue;
    const refs = unknownByScenarioId.get(scenarioId) ?? new Map();
    refs.set(refKey(row), { kind: row.kind, identifier: row.identifier });
    unknownByScenarioId.set(scenarioId, refs);
  }

  return {
    byId,
    correlation,
    resolvedByScenarioId,
    ambiguousByScenarioId,
    unknownByScenarioId,
  };
}

/**
 * Compares per-requirement normalized Then outcome sets across explicit
 * predecessor-to-successor Gherkin scenario merges using
 * `correlateRequirementTraceLinks`.
 *
 * Callers must authenticate and authorize `linkedTargets`, supply normalized
 * Then step identities, and bind both snapshots and mappings to the intended
 * revision pair. This module never parses or runs feature files, keeps
 * uncertain cases unassessed, and caps all evidence at `model_inferred`.
 */
export function analyzeGherkinTraceMerge(input: GherkinTraceMergeInput): GherkinTraceMergeResult {
  if (
    !input ||
    typeof input !== 'object' ||
    !Array.isArray(input.mappings) ||
    !Array.isArray(input.linkedTargets) ||
    input.mappings.length > GHERKIN_TRACE_MERGE_LIMITS.maxMappings ||
    input.linkedTargets.length > GHERKIN_TRACE_MERGE_LIMITS.maxLinkedTargets ||
    typeof input.inventoryComplete !== 'boolean' ||
    (input.mappingsComplete !== undefined && typeof input.mappingsComplete !== 'boolean')
  ) {
    throw new Error(INVALID_INPUT);
  }

  const mappingsComplete = input.mappingsComplete ?? true;
  const uniqueTargetByRef = buildUniqueTargetsByRef(input.linkedTargets);
  const previous = analyzeRevision(
    input.previous,
    input.linkedTargets,
    input.inventoryComplete,
    uniqueTargetByRef,
  );
  const head = analyzeRevision(
    input.head,
    input.linkedTargets,
    input.inventoryComplete,
    uniqueTargetByRef,
  );

  const seenSuccessors = new Set<string>();
  const validatedMappings: {
    readonly successorId: string;
    readonly predecessorIds: readonly string[];
    readonly mappingComplete: boolean;
  }[] = [];
  let totalEdges = 0;

  for (const mapping of input.mappings) {
    if (
      !mapping ||
      typeof mapping !== 'object' ||
      !validText(mapping.successorId, GHERKIN_TRACE_MERGE_LIMITS.maxIdLength) ||
      !head.byId.has(mapping.successorId) ||
      seenSuccessors.has(mapping.successorId) ||
      !Array.isArray(mapping.predecessorIds) ||
      mapping.predecessorIds.length === 0 ||
      mapping.predecessorIds.length > GHERKIN_TRACE_MERGE_LIMITS.maxPredecessorsPerMapping ||
      (totalEdges += mapping.predecessorIds.length) >
        GHERKIN_TRACE_MERGE_LIMITS.maxTotalMappingEdges ||
      (mapping.mappingComplete !== undefined && typeof mapping.mappingComplete !== 'boolean')
    ) {
      throw new Error(INVALID_INPUT);
    }

    const seenPredecessorsInMapping = new Set<string>();
    const predecessorIds: string[] = [];
    for (const predecessorId of mapping.predecessorIds) {
      if (
        !validText(predecessorId, GHERKIN_TRACE_MERGE_LIMITS.maxIdLength) ||
        !previous.byId.has(predecessorId) ||
        seenPredecessorsInMapping.has(predecessorId)
      ) {
        throw new Error(INVALID_INPUT);
      }
      seenPredecessorsInMapping.add(predecessorId);
      predecessorIds.push(predecessorId);
    }

    seenSuccessors.add(mapping.successorId);
    validatedMappings.push({
      successorId: mapping.successorId,
      predecessorIds,
      mappingComplete: mapping.mappingComplete ?? true,
    });
  }

  const mergeMappings = validatedMappings.filter((mapping) => mapping.predecessorIds.length >= 2);
  const mergePredecessorIds = new Set<string>();
  for (const mapping of mergeMappings) {
    for (const predecessorId of mapping.predecessorIds) {
      mergePredecessorIds.add(predecessorId);
    }
  }
  const allMappedSuccessorIds = new Set(validatedMappings.map((mapping) => mapping.successorId));

  // Build retained outcome coverage per uniquely authorized requirement across all mapped successors.
  const retainedOutcomesByReq = new Map<string, Set<string>>();
  const partialMappedSuccessorsByReq = new Map<string, Set<string>>();

  for (const successorId of allMappedSuccessorIds) {
    const successor = head.byId.get(successorId)!;
    const resolvedRefs = head.resolvedByScenarioId.get(successorId);
    if (!resolvedRefs) continue;
    for (const rKey of resolvedRefs.keys()) {
      const outcomeSet = retainedOutcomesByReq.get(rKey) ?? new Set<string>();
      for (const step of successor.outcomes) {
        outcomeSet.add(step.id);
      }
      retainedOutcomesByReq.set(rKey, outcomeSet);

      if (!successor.stepInventoryComplete) {
        const partials = partialMappedSuccessorsByReq.get(rKey) ?? new Set<string>();
        partials.add(successorId);
        partialMappedSuccessorsByReq.set(rKey, partials);
      }
    }
  }

  const allUnassessed: GherkinTraceMergeUnassessed[] = [];
  const seenUnassessed = new Set<string>();
  const pushUnassessed = (entry: GherkinTraceMergeUnassessed) => {
    const key = JSON.stringify([
      entry.stage,
      entry.reason,
      entry.scenario.scenarioId,
      entry.requirement?.kind ?? null,
      entry.requirement?.identifier ?? null,
    ]);
    if (seenUnassessed.has(key)) return;
    seenUnassessed.add(key);
    allUnassessed.push(entry);
  };

  for (const predecessorId of mergePredecessorIds) {
    const scenario = previous.byId.get(predecessorId)!;
    if (!scenario.stepInventoryComplete) {
      pushUnassessed({
        stage: 'previous',
        reason: 'partial_step_inventory',
        scenario: scenario.location,
        evidenceLevel: 'model_inferred',
      });
    }
    const ambiguousRefs = previous.ambiguousByScenarioId.get(predecessorId);
    if (ambiguousRefs) {
      for (const ref of ambiguousRefs.values()) {
        pushUnassessed({
          stage: 'previous',
          reason: 'ambiguous_link',
          scenario: scenario.location,
          requirement: { kind: ref.kind, identifier: ref.identifier },
          evidenceLevel: 'model_inferred',
        });
      }
    }
    const unknownRefs = previous.unknownByScenarioId.get(predecessorId);
    if (unknownRefs) {
      for (const ref of unknownRefs.values()) {
        pushUnassessed({
          stage: 'previous',
          reason: 'incomplete_inventory',
          scenario: scenario.location,
          requirement: { kind: ref.kind, identifier: ref.identifier },
          evidenceLevel: 'model_inferred',
        });
      }
    }
  }

  for (const successorId of allMappedSuccessorIds) {
    const scenario = head.byId.get(successorId)!;
    if (!scenario.stepInventoryComplete) {
      pushUnassessed({
        stage: 'head',
        reason: 'partial_step_inventory',
        scenario: scenario.location,
        evidenceLevel: 'model_inferred',
      });
    }
    const ambiguousRefs = head.ambiguousByScenarioId.get(successorId);
    if (ambiguousRefs) {
      for (const ref of ambiguousRefs.values()) {
        pushUnassessed({
          stage: 'head',
          reason: 'ambiguous_link',
          scenario: scenario.location,
          requirement: { kind: ref.kind, identifier: ref.identifier },
          evidenceLevel: 'model_inferred',
        });
      }
    }
    const unknownRefs = head.unknownByScenarioId.get(successorId);
    if (unknownRefs) {
      for (const ref of unknownRefs.values()) {
        pushUnassessed({
          stage: 'head',
          reason: 'incomplete_inventory',
          scenario: scenario.location,
          requirement: { kind: ref.kind, identifier: ref.identifier },
          evidenceLevel: 'model_inferred',
        });
      }
    }
  }

  const allFindings: GherkinMergedOutcomeLoss[] = [];

  for (const mapping of mergeMappings) {
    const successor = head.byId.get(mapping.successorId)!;
    if (!mappingsComplete || !mapping.mappingComplete) {
      pushUnassessed({
        stage: 'merge',
        reason: 'incomplete_mapping',
        scenario: successor.location,
        evidenceLevel: 'model_inferred',
      });
      continue;
    }

    if (!successor.stepInventoryComplete) {
      continue;
    }

    const byRequirement = new Map<
      string,
      {
        readonly requirement: GherkinTraceMergeRequirement;
        readonly predecessors: AnalyzedScenario[];
        hasPartialPredecessor: boolean;
      }
    >();

    for (const predecessorId of mapping.predecessorIds) {
      const predecessor = previous.byId.get(predecessorId)!;
      const resolvedRefs = previous.resolvedByScenarioId.get(predecessorId);
      if (!resolvedRefs) continue;

      for (const [rKey, requirement] of resolvedRefs) {
        let bucket = byRequirement.get(rKey);
        if (!bucket) {
          bucket = {
            requirement,
            predecessors: [],
            hasPartialPredecessor: false,
          };
          byRequirement.set(rKey, bucket);
        }
        bucket.predecessors.push(predecessor);
        if (!predecessor.stepInventoryComplete) {
          bucket.hasPartialPredecessor = true;
        }
      }
    }

    for (const [rKey, bucket] of byRequirement) {
      if (bucket.hasPartialPredecessor) {
        continue;
      }

      const retainedOutcomes = retainedOutcomesByReq.get(rKey) ?? new Set<string>();
      const hasPartialMappedSuccessor = (partialMappedSuccessorsByReq.get(rKey)?.size ?? 0) > 0;
      const successorRetainsRequirementLink =
        head.resolvedByScenarioId.get(mapping.successorId)?.has(rKey) ?? false;

      const formerByOutcomeId = new Map<string, Map<string, GherkinFormerAssertionLocation>>();
      for (const predecessor of bucket.predecessors) {
        for (const step of predecessor.outcomes) {
          const assertions =
            formerByOutcomeId.get(step.id) ?? new Map<string, GherkinFormerAssertionLocation>();
          const assertionKey = JSON.stringify([predecessor.location.scenarioId, step.line]);
          assertions.set(assertionKey, {
            scenarioId: predecessor.location.scenarioId,
            path: predecessor.location.path,
            ...(predecessor.location.featureTitle === undefined
              ? {}
              : { featureTitle: predecessor.location.featureTitle }),
            scenarioLine: predecessor.location.line,
            scenarioName: predecessor.location.name,
            assertionLine: step.line,
          });
          formerByOutcomeId.set(step.id, assertions);
        }
      }

      for (const [outcomeId, assertionMap] of formerByOutcomeId) {
        if (retainedOutcomes.has(outcomeId)) {
          continue;
        }
        if (hasPartialMappedSuccessor) {
          continue;
        }

        const formerAssertions = [...assertionMap.values()].sort(
          (a, b) =>
            compare(a.path, b.path) ||
            a.scenarioLine - b.scenarioLine ||
            a.assertionLine - b.assertionLine ||
            compare(a.scenarioId, b.scenarioId) ||
            compare(a.scenarioName, b.scenarioName),
        );

        allFindings.push({
          requirement: bucket.requirement,
          missingOutcomeId: outcomeId,
          formerAssertions,
          retainedScenario: successor.location,
          successorRetainsRequirementLink,
          evidenceLevel: 'model_inferred',
        });
      }
    }
  }

  allFindings.sort(
    (a, b) =>
      compare(a.retainedScenario.path, b.retainedScenario.path) ||
      a.retainedScenario.line - b.retainedScenario.line ||
      compare(a.retainedScenario.scenarioId, b.retainedScenario.scenarioId) ||
      compare(a.requirement.kind, b.requirement.kind) ||
      compare(a.requirement.identifier, b.requirement.identifier) ||
      compare(a.requirement.source ?? '', b.requirement.source ?? '') ||
      compare(a.missingOutcomeId, b.missingOutcomeId),
  );

  allUnassessed.sort(
    (a, b) =>
      compare(a.stage, b.stage) ||
      compare(a.reason, b.reason) ||
      compare(a.scenario.path, b.scenario.path) ||
      a.scenario.line - b.scenario.line ||
      compare(a.scenario.scenarioId, b.scenario.scenarioId) ||
      compare(a.requirement?.kind ?? '', b.requirement?.kind ?? '') ||
      compare(a.requirement?.identifier ?? '', b.requirement?.identifier ?? ''),
  );

  const totalFindings = allFindings.length;
  const totalUnassessed = allUnassessed.length;
  const findings = allFindings.slice(0, GHERKIN_TRACE_MERGE_LIMITS.maxOutputFindings);
  const unassessed = allUnassessed.slice(0, GHERKIN_TRACE_MERGE_LIMITS.maxOutputUnassessed);
  const truncated = totalFindings > findings.length || totalUnassessed > unassessed.length;

  return {
    version: GHERKIN_TRACE_MERGE_VERSION,
    evidenceLevel: 'model_inferred',
    representsTestExecution: false,
    findings,
    unassessed,
    totalFindings,
    totalUnassessed,
    truncated,
    correlation: {
      previous: previous.correlation,
      head: head.correlation,
    },
  };
}
