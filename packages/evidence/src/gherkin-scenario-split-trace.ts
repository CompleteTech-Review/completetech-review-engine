/** Offline detection of lost Gherkin requirement co-occurrence across snapshots; no parser or I/O is used. */
export const GHERKIN_SCENARIO_SPLIT_TRACE_VERSION = '1.0.0';
export const DEFAULT_MAX_PAIRS = 10_000;
export const MAX_TOTAL_PAIRS = 10_000;
export const GHERKIN_SCENARIO_SPLIT_NOTE =
  'Co-occurrence in a prior scenario does not imply the specification requires joint implementation; this trace is model_inferred review evidence only.';

const LIMIT = 10_000;
const MAX_LINE = 1_000_000;
const MAX_REQUIREMENT_REFS = 10_000;
const INVALID_INPUT = 'Invalid Gherkin scenario split trace input';

export interface GherkinScenarioSplitLocation {
  readonly path: string;
  readonly line: number;
  readonly scenarioId: string;
  readonly name: string;
  readonly ruleId?: string;
}

export interface GherkinScenarioSplitScenario extends GherkinScenarioSplitLocation {
  /** Effective requirement IDs for this scenario (including inherited tags/rules). */
  readonly requirementIds: readonly string[];
  /** Optional caller-resolved tags associated with this scenario. */
  readonly effectiveTags?: readonly string[];
  /** Defaults to true; inactive scenarios are validated but excluded from coverage sets. */
  readonly active?: boolean;
}

export interface GherkinScenarioSplitSnapshot {
  readonly scenarios: readonly GherkinScenarioSplitScenario[];
  /** Caller assertion that the feature inventory and scenario-to-requirement mapping are complete. */
  readonly complete: boolean;
}

export interface GherkinScenarioSplitRecord {
  readonly pair: readonly [string, string];
  readonly originalScenarios: readonly GherkinScenarioSplitLocation[];
  readonly currentWitnesses: {
    readonly first: readonly GherkinScenarioSplitLocation[];
    readonly second: readonly GherkinScenarioSplitLocation[];
  };
  readonly evidenceLevel: 'model_inferred';
}

export interface GherkinScenarioSplitSummary {
  readonly beforeActiveScenarios: number;
  readonly afterActiveScenarios: number;
  readonly pairsEvaluated: number;
  readonly truncated: boolean;
  readonly splitCount: number;
  readonly excludedPairCount: number;
}

export type GherkinScenarioSplitTraceResult =
  | {
      readonly version: typeof GHERKIN_SCENARIO_SPLIT_TRACE_VERSION;
      readonly status: 'complete';
      readonly evidenceLevel: 'model_inferred';
      readonly note: typeof GHERKIN_SCENARIO_SPLIT_NOTE;
      readonly splits: readonly GherkinScenarioSplitRecord[];
      readonly excludedRemovedRequirements: readonly string[];
      readonly summary: GherkinScenarioSplitSummary;
    }
  | {
      readonly version: typeof GHERKIN_SCENARIO_SPLIT_TRACE_VERSION;
      readonly status: 'inconclusive';
      readonly reason: 'incomplete_inventory' | 'pair_limit_exceeded';
      readonly evidenceLevel: 'model_inferred';
      readonly note: typeof GHERKIN_SCENARIO_SPLIT_NOTE;
      readonly splits: readonly [];
      readonly excludedRemovedRequirements: readonly string[];
      readonly summary: GherkinScenarioSplitSummary;
    };

interface NormalizedScenario {
  readonly location: GherkinScenarioSplitLocation;
  readonly requirementIds: readonly string[];
}

const validText = (value: unknown, max: number): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= max;
const validLine = (value: unknown): value is number =>
  Number.isSafeInteger(value) && (value as number) > 0 && (value as number) <= MAX_LINE;
const validPath = (value: unknown): value is string =>
  validText(value, 512) && /^(?!\/)(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9_./-]+$/.test(value);
const validIdentifier = (value: unknown): value is string =>
  validText(value, 256) && /^[A-Za-z0-9][A-Za-z0-9_.:/#-]*$/.test(value) && value.includes('/');
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

function compareLocations(
  a: GherkinScenarioSplitLocation,
  b: GherkinScenarioSplitLocation,
): number {
  return (
    compare(a.path, b.path) ||
    a.line - b.line ||
    compare(a.name, b.name) ||
    compare(a.scenarioId, b.scenarioId) ||
    compare(a.ruleId ?? '', b.ruleId ?? '')
  );
}

function normalizeSnapshot(snapshot: GherkinScenarioSplitSnapshot): NormalizedScenario[] {
  if (
    !snapshot ||
    typeof snapshot !== 'object' ||
    !Array.isArray(snapshot.scenarios) ||
    snapshot.scenarios.length > LIMIT ||
    typeof snapshot.complete !== 'boolean'
  ) {
    throw new Error(INVALID_INPUT);
  }

  const seenScenarioIds = new Set<string>();
  const activeScenarios: NormalizedScenario[] = [];
  let totalRefs = 0;

  for (const scenario of snapshot.scenarios) {
    if (
      !scenario ||
      typeof scenario !== 'object' ||
      !validPath(scenario.path) ||
      !validLine(scenario.line) ||
      !validText(scenario.scenarioId, 128) ||
      seenScenarioIds.has(scenario.scenarioId) ||
      !validText(scenario.name, 256) ||
      (scenario.ruleId !== undefined && !validText(scenario.ruleId, 128)) ||
      (scenario.active !== undefined && typeof scenario.active !== 'boolean') ||
      !Array.isArray(scenario.requirementIds) ||
      scenario.requirementIds.length > LIMIT
    ) {
      throw new Error(INVALID_INPUT);
    }
    if (scenario.effectiveTags !== undefined) {
      if (!Array.isArray(scenario.effectiveTags) || scenario.effectiveTags.length > LIMIT) {
        throw new Error(INVALID_INPUT);
      }
      for (const tag of scenario.effectiveTags) {
        if (!validText(tag, 128)) throw new Error(INVALID_INPUT);
      }
    }

    seenScenarioIds.add(scenario.scenarioId);
    totalRefs += scenario.requirementIds.length;
    if (totalRefs > MAX_REQUIREMENT_REFS) throw new Error(INVALID_INPUT);

    const uniqueIds = new Set<string>();
    for (const id of scenario.requirementIds) {
      if (!validIdentifier(id)) throw new Error(INVALID_INPUT);
      uniqueIds.add(id);
    }

    if (scenario.active === false) continue;

    const location: GherkinScenarioSplitLocation = {
      path: scenario.path,
      line: scenario.line,
      scenarioId: scenario.scenarioId,
      name: scenario.name,
      ...(scenario.ruleId === undefined ? {} : { ruleId: scenario.ruleId }),
    };

    activeScenarios.push({
      location,
      requirementIds: [...uniqueIds].sort(compare),
    });
  }

  activeScenarios.sort((a, b) => compareLocations(a.location, b.location));
  return activeScenarios;
}

function indexByRequirement(
  scenarios: readonly NormalizedScenario[],
): Map<string, NormalizedScenario[]> {
  const byReq = new Map<string, NormalizedScenario[]>();
  for (const scenario of scenarios) {
    for (const id of scenario.requirementIds) {
      const list = byReq.get(id);
      if (list) list.push(scenario);
      else byReq.set(id, [scenario]);
    }
  }
  return byReq;
}

function shareAfterScenario(
  firstScenarios: readonly NormalizedScenario[],
  secondScenarios: readonly NormalizedScenario[],
): boolean {
  const [smaller, larger] =
    firstScenarios.length <= secondScenarios.length
      ? [firstScenarios, secondScenarios]
      : [secondScenarios, firstScenarios];
  const smallerIds = new Set(smaller.map((entry) => entry.location.scenarioId));
  for (const entry of larger) {
    if (smallerIds.has(entry.location.scenarioId)) return true;
  }
  return false;
}

/**
 * Detects requirement pairs that co-occurred in an active before scenario but no
 * longer share any active after scenario, while both requirements remain
 * individually covered in the after snapshot.
 */
export function detectGherkinScenarioSplits(input: {
  readonly before: GherkinScenarioSplitSnapshot;
  readonly after: GherkinScenarioSplitSnapshot;
  readonly maxPairs?: number;
}): GherkinScenarioSplitTraceResult {
  if (!input || typeof input !== 'object') {
    throw new Error(INVALID_INPUT);
  }
  const maxPairs = input.maxPairs ?? DEFAULT_MAX_PAIRS;
  if (!Number.isSafeInteger(maxPairs) || maxPairs < 1 || maxPairs > MAX_TOTAL_PAIRS) {
    throw new Error(INVALID_INPUT);
  }

  const beforeActive = normalizeSnapshot(input.before);
  const afterActive = normalizeSnapshot(input.after);

  if (!input.before.complete || !input.after.complete) {
    return {
      version: GHERKIN_SCENARIO_SPLIT_TRACE_VERSION,
      status: 'inconclusive',
      reason: 'incomplete_inventory',
      evidenceLevel: 'model_inferred',
      note: GHERKIN_SCENARIO_SPLIT_NOTE,
      splits: [],
      excludedRemovedRequirements: [],
      summary: {
        beforeActiveScenarios: beforeActive.length,
        afterActiveScenarios: afterActive.length,
        pairsEvaluated: 0,
        truncated: false,
        splitCount: 0,
        excludedPairCount: 0,
      },
    };
  }

  const beforeReqs = new Set<string>();
  for (const scenario of beforeActive) {
    for (const id of scenario.requirementIds) beforeReqs.add(id);
  }

  const afterByReq = indexByRequirement(afterActive);
  const excludedRemovedRequirements = [...beforeReqs]
    .filter((id) => !afterByReq.has(id))
    .sort(compare);

  const beforePairs = new Map<
    string,
    { pair: [string, string]; scenarios: NormalizedScenario[] }
  >();

  for (const scenario of beforeActive) {
    const ids = scenario.requirementIds;
    for (let i = 0; i < ids.length; i++) {
      const first = ids[i]!;
      for (let j = i + 1; j < ids.length; j++) {
        const second = ids[j]!;
        const key = JSON.stringify([first, second]);
        const existing = beforePairs.get(key);
        if (existing) {
          existing.scenarios.push(scenario);
          continue;
        }
        if (beforePairs.size >= maxPairs) {
          return {
            version: GHERKIN_SCENARIO_SPLIT_TRACE_VERSION,
            status: 'inconclusive',
            reason: 'pair_limit_exceeded',
            evidenceLevel: 'model_inferred',
            note: GHERKIN_SCENARIO_SPLIT_NOTE,
            splits: [],
            excludedRemovedRequirements,
            summary: {
              beforeActiveScenarios: beforeActive.length,
              afterActiveScenarios: afterActive.length,
              pairsEvaluated: maxPairs,
              truncated: true,
              splitCount: 0,
              excludedPairCount: 0,
            },
          };
        }
        beforePairs.set(key, { pair: [first, second], scenarios: [scenario] });
      }
    }
  }

  const splits: GherkinScenarioSplitRecord[] = [];
  let excludedPairCount = 0;

  const sortedEntries = [...beforePairs.values()].sort(
    (a, b) => compare(a.pair[0], b.pair[0]) || compare(a.pair[1], b.pair[1]),
  );

  for (const { pair, scenarios } of sortedEntries) {
    const [first, second] = pair;
    const firstAfter = afterByReq.get(first);
    const secondAfter = afterByReq.get(second);

    if (!firstAfter || !secondAfter) {
      excludedPairCount += 1;
      continue;
    }

    if (shareAfterScenario(firstAfter, secondAfter)) {
      continue;
    }

    const originalScenarios = scenarios.map((entry) => entry.location).sort(compareLocations);

    splits.push({
      pair,
      originalScenarios,
      currentWitnesses: {
        first: firstAfter.map((entry) => entry.location),
        second: secondAfter.map((entry) => entry.location),
      },
      evidenceLevel: 'model_inferred',
    });
  }

  return {
    version: GHERKIN_SCENARIO_SPLIT_TRACE_VERSION,
    status: 'complete',
    evidenceLevel: 'model_inferred',
    note: GHERKIN_SCENARIO_SPLIT_NOTE,
    splits,
    excludedRemovedRequirements,
    summary: {
      beforeActiveScenarios: beforeActive.length,
      afterActiveScenarios: afterActive.length,
      pairsEvaluated: beforePairs.size,
      truncated: false,
      splitCount: splits.length,
      excludedPairCount,
    },
  };
}
