import type {
  RequirementTraceReference,
  RequirementTraceTargetKind,
} from './requirement-trace-links.js';
import type { correlateScenarioTagTrace, ScenarioTagLocation } from './scenario-tag-trace.js';

/** Version of the internal Examples-block tag loss comparison output. */
export const GHERKIN_EXAMPLES_TAG_LOSS_VERSION = '1.0.0';

const LIMIT = 10_000;
const text = (value: unknown, max: number): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= max;
const pathValid = (value: unknown): value is string =>
  text(value, 512) && /^(?!\/)(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9_./-]+$/.test(value);
const locationValid = (value: ScenarioTagLocation): boolean =>
  !!value &&
  typeof value === 'object' &&
  pathValid(value.path) &&
  Number.isSafeInteger(value.line) &&
  value.line > 0;
const validKind = (value: unknown): value is RequirementTraceTargetKind =>
  value === 'issue' || value === 'project_requirement';
const validIdentifier = (value: unknown): value is string =>
  text(value, 256) && /^[A-Za-z0-9][A-Za-z0-9_.:/#-]*$/.test(value) && value.includes('/');
const validReference = (value: RequirementTraceReference): boolean =>
  !!value &&
  typeof value === 'object' &&
  validKind(value.kind) &&
  validIdentifier(value.identifier);
const refKey = (ref: RequirementTraceReference): string =>
  JSON.stringify([ref.kind, ref.identifier]);
const locKey = (loc: ScenarioTagLocation): string => JSON.stringify([loc.path, loc.line]);
const pairIdKey = (outlineKey: string, groupKey: string): string =>
  JSON.stringify([outlineKey, groupKey]);
const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const compareLocations = (a: ScenarioTagLocation, b: ScenarioTagLocation): number =>
  compare(a.path, b.path) || a.line - b.line;

export type ScenarioTagTraceResult = ReturnType<typeof correlateScenarioTagTrace>;

export interface GherkinExampleGroupRef {
  readonly location: ScenarioTagLocation;
  /** Optional scenario title to disambiguate entries sharing a location. */
  readonly scenario?: string;
}

export interface GherkinExampleGroupPair {
  /** Caller-supplied stable identity for the owning Scenario Outline. */
  readonly outlineKey: string;
  /** Caller-supplied stable identity for the Examples block across revisions. */
  readonly groupKey: string;
  /** Previous Examples location; omit when the group is newly added. */
  readonly previous?: GherkinExampleGroupRef;
  /** Current Examples location; omit when the group was removed. */
  readonly current?: GherkinExampleGroupRef;
}

export interface GherkinExamplesTagLossInput {
  readonly previous: ScenarioTagTraceResult;
  readonly current: ScenarioTagTraceResult;
  readonly pairs: readonly GherkinExampleGroupPair[];
}

export interface GherkinExamplesTagLossCoveringGroup {
  readonly groupKey: string;
  readonly location: ScenarioTagLocation;
}

export interface GherkinExamplesTagLossEntry {
  readonly outlineKey: string;
  readonly groupKey: string;
  readonly kind: RequirementTraceTargetKind;
  readonly identifier: string;
  readonly previousLocation: ScenarioTagLocation;
  readonly currentLocation: ScenarioTagLocation;
  readonly stillCoveredByOutline: boolean;
  readonly otherCoveringGroups: readonly GherkinExamplesTagLossCoveringGroup[];
  readonly evidenceLevel: 'model_inferred';
}

export interface GherkinExamplesTagLossRemovedGroup {
  readonly outlineKey: string;
  readonly groupKey: string;
  readonly previousLocation: ScenarioTagLocation;
  readonly lostReferences: readonly RequirementTraceReference[];
  readonly evidenceLevel: 'model_inferred';
}

export type GherkinExamplesUnresolvedReason =
  'missing' | 'unknown' | 'ambiguous_target' | 'ambiguous_mapping' | 'unmapped';

export interface GherkinExamplesUnresolvedEntry {
  readonly phase: 'previous' | 'current';
  readonly outlineKey: string;
  readonly groupKey: string;
  readonly location: ScenarioTagLocation;
  readonly reason: GherkinExamplesUnresolvedReason;
  readonly kind?: RequirementTraceTargetKind;
  readonly identifier?: string;
  readonly tag?: string;
}

export type GherkinExamplesAmbiguousIdentityReason =
  | 'duplicate_pair_key'
  | 'duplicate_previous_location'
  | 'duplicate_current_location'
  | 'ambiguous_trace_location';

export interface GherkinExamplesAmbiguousIdentity {
  readonly outlineKey: string;
  readonly groupKey: string;
  readonly reason: GherkinExamplesAmbiguousIdentityReason;
  readonly location?: ScenarioTagLocation;
}

export interface GherkinExamplesTagLossResult {
  readonly version: typeof GHERKIN_EXAMPLES_TAG_LOSS_VERSION;
  readonly losses: readonly GherkinExamplesTagLossEntry[];
  readonly removedGroups: readonly GherkinExamplesTagLossRemovedGroup[];
  readonly unresolved: readonly GherkinExamplesUnresolvedEntry[];
  readonly ambiguousIdentities: readonly GherkinExamplesAmbiguousIdentity[];
}

interface LocationIndex {
  readonly scenarios: Set<string>;
  readonly resolved: Map<string, { scenario: string; reference: RequirementTraceReference }[]>;
  readonly missing: {
    scenario: string;
    reference: RequirementTraceReference;
    status: 'missing' | 'unknown';
  }[];
  readonly ambiguousTargets: {
    scenario: string;
    reference: RequirementTraceReference;
  }[];
  readonly ambiguousMappings: {
    scenario: string;
    tag: string;
    candidates: RequirementTraceReference[];
  }[];
  readonly unmapped: {
    scenario: string;
    tag: string;
  }[];
}

function getOrCreateBucket(
  map: Map<string, LocationIndex>,
  loc: ScenarioTagLocation,
): LocationIndex {
  const key = locKey(loc);
  const existing = map.get(key);
  if (existing) return existing;
  const bucket: LocationIndex = {
    scenarios: new Set(),
    resolved: new Map(),
    missing: [],
    ambiguousTargets: [],
    ambiguousMappings: [],
    unmapped: [],
  };
  map.set(key, bucket);
  return bucket;
}

function indexTrace(result: ScenarioTagTraceResult): Map<string, LocationIndex> {
  if (
    !result ||
    typeof result !== 'object' ||
    !result.trace ||
    typeof result.trace !== 'object' ||
    !Array.isArray(result.trace.resolved) ||
    !Array.isArray(result.trace.ambiguous) ||
    !Array.isArray(result.trace.missing) ||
    !Array.isArray(result.unmapped) ||
    !Array.isArray(result.ambiguousMappings)
  )
    throw new Error('Invalid gherkin examples tag loss input');

  if (
    result.trace.resolved.length > LIMIT ||
    result.trace.ambiguous.length > LIMIT ||
    result.trace.missing.length > LIMIT ||
    result.unmapped.length > LIMIT ||
    result.ambiguousMappings.length > LIMIT
  )
    throw new Error('Invalid gherkin examples tag loss input');

  let candidateCount = 0;
  const byLocation = new Map<string, LocationIndex>();

  for (const entry of result.trace.resolved) {
    if (
      !entry ||
      typeof entry !== 'object' ||
      !locationValid({ path: entry.path, line: entry.line }) ||
      !text(entry.scenario, 256) ||
      !validReference(entry)
    )
      throw new Error('Invalid gherkin examples tag loss input');
    const loc = { path: entry.path, line: entry.line };
    const bucket = getOrCreateBucket(byLocation, loc);
    bucket.scenarios.add(entry.scenario);
    const ref: RequirementTraceReference = { kind: entry.kind, identifier: entry.identifier };
    const list = bucket.resolved.get(refKey(ref)) ?? [];
    list.push({ scenario: entry.scenario, reference: ref });
    bucket.resolved.set(refKey(ref), list);
  }

  for (const entry of result.trace.missing) {
    if (
      !entry ||
      typeof entry !== 'object' ||
      !locationValid({ path: entry.path, line: entry.line }) ||
      !text(entry.scenario, 256) ||
      !validReference(entry) ||
      (entry.status !== 'missing' && entry.status !== 'unknown')
    )
      throw new Error('Invalid gherkin examples tag loss input');
    const bucket = getOrCreateBucket(byLocation, { path: entry.path, line: entry.line });
    bucket.scenarios.add(entry.scenario);
    bucket.missing.push({
      scenario: entry.scenario,
      reference: { kind: entry.kind, identifier: entry.identifier },
      status: entry.status,
    });
  }

  for (const entry of result.trace.ambiguous) {
    if (
      !entry ||
      typeof entry !== 'object' ||
      !locationValid({ path: entry.path, line: entry.line }) ||
      !text(entry.scenario, 256) ||
      !validReference(entry) ||
      !Array.isArray(entry.candidates)
    )
      throw new Error('Invalid gherkin examples tag loss input');
    candidateCount += entry.candidates.length;
    if (candidateCount > LIMIT) throw new Error('Invalid gherkin examples tag loss input');
    const bucket = getOrCreateBucket(byLocation, { path: entry.path, line: entry.line });
    bucket.scenarios.add(entry.scenario);
    bucket.ambiguousTargets.push({
      scenario: entry.scenario,
      reference: { kind: entry.kind, identifier: entry.identifier },
    });
  }

  for (const entry of result.ambiguousMappings) {
    if (
      !entry ||
      typeof entry !== 'object' ||
      !locationValid({ path: entry.path, line: entry.line }) ||
      !text(entry.scenario, 256) ||
      !text(entry.tag, 128) ||
      !locationValid(entry.tagLocation) ||
      !Array.isArray(entry.candidates)
    )
      throw new Error('Invalid gherkin examples tag loss input');
    candidateCount += entry.candidates.length;
    if (candidateCount > LIMIT) throw new Error('Invalid gherkin examples tag loss input');
    const candidates: RequirementTraceReference[] = [];
    for (const candidate of entry.candidates) {
      if (!validReference(candidate)) throw new Error('Invalid gherkin examples tag loss input');
      candidates.push({ kind: candidate.kind, identifier: candidate.identifier });
    }
    const bucket = getOrCreateBucket(byLocation, { path: entry.path, line: entry.line });
    bucket.scenarios.add(entry.scenario);
    bucket.ambiguousMappings.push({ scenario: entry.scenario, tag: entry.tag, candidates });
  }

  for (const entry of result.unmapped) {
    if (
      !entry ||
      typeof entry !== 'object' ||
      !locationValid({ path: entry.path, line: entry.line }) ||
      !text(entry.scenario, 256) ||
      !text(entry.tag, 128) ||
      !locationValid(entry.tagLocation)
    )
      throw new Error('Invalid gherkin examples tag loss input');
    const bucket = getOrCreateBucket(byLocation, { path: entry.path, line: entry.line });
    bucket.scenarios.add(entry.scenario);
    bucket.unmapped.push({ scenario: entry.scenario, tag: entry.tag });
  }

  return byLocation;
}

function validateGroupRef(ref: GherkinExampleGroupRef | undefined): void {
  if (ref === undefined) return;
  if (
    !ref ||
    typeof ref !== 'object' ||
    !locationValid(ref.location) ||
    (ref.scenario !== undefined && !text(ref.scenario, 256))
  )
    throw new Error('Invalid gherkin examples tag loss input');
}

function matchesScenario(entryScenario: string, filter: string | undefined): boolean {
  return filter === undefined || entryScenario === filter;
}

function resolveGroupRefs(
  bucket: LocationIndex | undefined,
  scenarioFilter: string | undefined,
): Map<string, RequirementTraceReference> {
  const refs = new Map<string, RequirementTraceReference>();
  if (!bucket) return refs;
  for (const [key, list] of bucket.resolved) {
    for (const item of list) {
      if (matchesScenario(item.scenario, scenarioFilter)) {
        refs.set(key, item.reference);
        break;
      }
    }
  }
  return refs;
}

function collectUnresolved(
  phase: 'previous' | 'current',
  pair: GherkinExampleGroupPair,
  ref: GherkinExampleGroupRef,
  bucket: LocationIndex | undefined,
  out: GherkinExamplesUnresolvedEntry[],
  unresolvedRefKeys: Set<string>,
): void {
  if (!bucket) return;
  const seen = new Set<string>();
  const pushUnique = (entry: GherkinExamplesUnresolvedEntry, refId?: string) => {
    const key = JSON.stringify([
      entry.phase,
      entry.outlineKey,
      entry.groupKey,
      entry.location.path,
      entry.location.line,
      entry.reason,
      entry.kind ?? null,
      entry.identifier ?? null,
      entry.tag ?? null,
    ]);
    if (seen.has(key)) return;
    seen.add(key);
    out.push(entry);
    if (refId !== undefined) unresolvedRefKeys.add(refId);
  };

  for (const item of bucket.missing) {
    if (!matchesScenario(item.scenario, ref.scenario)) continue;
    pushUnique(
      {
        phase,
        outlineKey: pair.outlineKey,
        groupKey: pair.groupKey,
        location: { path: ref.location.path, line: ref.location.line },
        reason: item.status,
        kind: item.reference.kind,
        identifier: item.reference.identifier,
      },
      refKey(item.reference),
    );
  }
  for (const item of bucket.ambiguousTargets) {
    if (!matchesScenario(item.scenario, ref.scenario)) continue;
    pushUnique(
      {
        phase,
        outlineKey: pair.outlineKey,
        groupKey: pair.groupKey,
        location: { path: ref.location.path, line: ref.location.line },
        reason: 'ambiguous_target',
        kind: item.reference.kind,
        identifier: item.reference.identifier,
      },
      refKey(item.reference),
    );
  }
  for (const item of bucket.ambiguousMappings) {
    if (!matchesScenario(item.scenario, ref.scenario)) continue;
    for (const candidate of item.candidates) {
      unresolvedRefKeys.add(refKey(candidate));
    }
    pushUnique({
      phase,
      outlineKey: pair.outlineKey,
      groupKey: pair.groupKey,
      location: { path: ref.location.path, line: ref.location.line },
      reason: 'ambiguous_mapping',
      tag: item.tag,
    });
  }
  for (const item of bucket.unmapped) {
    if (!matchesScenario(item.scenario, ref.scenario)) continue;
    pushUnique({
      phase,
      outlineKey: pair.outlineKey,
      groupKey: pair.groupKey,
      location: { path: ref.location.path, line: ref.location.line },
      reason: 'unmapped',
      tag: item.tag,
    });
  }
}

/**
 * Compares caller-paired Gherkin Examples groups using outputs from
 * `correlateScenarioTagTrace` to detect requirement coverage lost by an
 * individual Examples block, even when another block under the same outline
 * still covers that requirement.
 *
 * Identity is strictly caller-supplied (`outlineKey`, `groupKey`, and explicit
 * `previous`/`current` source locations). Positions and scenario titles are
 * never used to infer pairing.
 */
export function detectGherkinExamplesTagLoss(
  input: GherkinExamplesTagLossInput,
): GherkinExamplesTagLossResult {
  if (!input || typeof input !== 'object' || !Array.isArray(input.pairs))
    throw new Error('Invalid gherkin examples tag loss input');
  if (input.pairs.length > LIMIT) throw new Error('Invalid gherkin examples tag loss input');

  const previousIndex = indexTrace(input.previous);
  const currentIndex = indexTrace(input.current);

  const pairCounts = new Map<string, number>();
  const prevLocCounts = new Map<string, number>();
  const currLocCounts = new Map<string, number>();

  for (const pair of input.pairs) {
    if (
      !pair ||
      typeof pair !== 'object' ||
      !text(pair.outlineKey, 256) ||
      !text(pair.groupKey, 256)
    )
      throw new Error('Invalid gherkin examples tag loss input');
    validateGroupRef(pair.previous);
    validateGroupRef(pair.current);
    if (!pair.previous && !pair.current) throw new Error('Invalid gherkin examples tag loss input');

    const pKey = pairIdKey(pair.outlineKey, pair.groupKey);
    pairCounts.set(pKey, (pairCounts.get(pKey) ?? 0) + 1);
    if (pair.previous) {
      const k = locKey(pair.previous.location);
      prevLocCounts.set(k, (prevLocCounts.get(k) ?? 0) + 1);
    }
    if (pair.current) {
      const k = locKey(pair.current.location);
      currLocCounts.set(k, (currLocCounts.get(k) ?? 0) + 1);
    }
  }

  const ambiguousIdentities: GherkinExamplesAmbiguousIdentity[] = [];
  const validPairs: GherkinExampleGroupPair[] = [];

  for (const pair of input.pairs) {
    let isAmbiguous = false;
    if ((pairCounts.get(pairIdKey(pair.outlineKey, pair.groupKey)) ?? 0) > 1) {
      ambiguousIdentities.push({
        outlineKey: pair.outlineKey,
        groupKey: pair.groupKey,
        reason: 'duplicate_pair_key',
      });
      isAmbiguous = true;
    }
    if (pair.previous && (prevLocCounts.get(locKey(pair.previous.location)) ?? 0) > 1) {
      ambiguousIdentities.push({
        outlineKey: pair.outlineKey,
        groupKey: pair.groupKey,
        reason: 'duplicate_previous_location',
        location: { path: pair.previous.location.path, line: pair.previous.location.line },
      });
      isAmbiguous = true;
    }
    if (pair.current && (currLocCounts.get(locKey(pair.current.location)) ?? 0) > 1) {
      ambiguousIdentities.push({
        outlineKey: pair.outlineKey,
        groupKey: pair.groupKey,
        reason: 'duplicate_current_location',
        location: { path: pair.current.location.path, line: pair.current.location.line },
      });
      isAmbiguous = true;
    }
    if (pair.previous && pair.previous.scenario === undefined) {
      const bucket = previousIndex.get(locKey(pair.previous.location));
      if (bucket && bucket.scenarios.size > 1) {
        ambiguousIdentities.push({
          outlineKey: pair.outlineKey,
          groupKey: pair.groupKey,
          reason: 'ambiguous_trace_location',
          location: { path: pair.previous.location.path, line: pair.previous.location.line },
        });
        isAmbiguous = true;
      }
    }
    if (pair.current && pair.current.scenario === undefined) {
      const bucket = currentIndex.get(locKey(pair.current.location));
      if (bucket && bucket.scenarios.size > 1) {
        ambiguousIdentities.push({
          outlineKey: pair.outlineKey,
          groupKey: pair.groupKey,
          reason: 'ambiguous_trace_location',
          location: { path: pair.current.location.path, line: pair.current.location.line },
        });
        isAmbiguous = true;
      }
    }
    if (!isAmbiguous) validPairs.push(pair);
  }

  // Index current resolved coverage by outlineKey -> refKey -> covering groups.
  const currentOutlineCoverage = new Map<
    string,
    Map<string, GherkinExamplesTagLossCoveringGroup[]>
  >();
  for (const pair of validPairs) {
    if (!pair.current) continue;
    const refs = resolveGroupRefs(
      currentIndex.get(locKey(pair.current.location)),
      pair.current.scenario,
    );
    const byRef = currentOutlineCoverage.get(pair.outlineKey) ?? new Map();
    for (const key of refs.keys()) {
      const groups = byRef.get(key) ?? [];
      groups.push({
        groupKey: pair.groupKey,
        location: { path: pair.current.location.path, line: pair.current.location.line },
      });
      byRef.set(key, groups);
    }
    currentOutlineCoverage.set(pair.outlineKey, byRef);
  }

  const losses: GherkinExamplesTagLossEntry[] = [];
  const removedGroups: GherkinExamplesTagLossRemovedGroup[] = [];
  const unresolved: GherkinExamplesUnresolvedEntry[] = [];

  for (const pair of validPairs) {
    const prevBucket = pair.previous
      ? previousIndex.get(locKey(pair.previous.location))
      : undefined;
    const currBucket = pair.current ? currentIndex.get(locKey(pair.current.location)) : undefined;
    const prevRefs = pair.previous
      ? resolveGroupRefs(prevBucket, pair.previous.scenario)
      : new Map();
    const currRefs = pair.current ? resolveGroupRefs(currBucket, pair.current.scenario) : new Map();

    const prevUnresolvedRefKeys = new Set<string>();
    const currUnresolvedRefKeys = new Set<string>();
    if (pair.previous) {
      collectUnresolved(
        'previous',
        pair,
        pair.previous,
        prevBucket,
        unresolved,
        prevUnresolvedRefKeys,
      );
    }
    if (pair.current) {
      collectUnresolved(
        'current',
        pair,
        pair.current,
        currBucket,
        unresolved,
        currUnresolvedRefKeys,
      );
    }

    if (pair.previous && !pair.current) {
      const lostReferences = [...prevRefs.entries()]
        .sort(([a], [b]) => compare(a, b))
        .map(([, ref]) => ref);
      removedGroups.push({
        outlineKey: pair.outlineKey,
        groupKey: pair.groupKey,
        previousLocation: { path: pair.previous.location.path, line: pair.previous.location.line },
        lostReferences,
        evidenceLevel: 'model_inferred',
      });
      continue;
    }

    if (!pair.previous || !pair.current) continue;

    for (const [key, ref] of prevRefs) {
      if (currRefs.has(key)) continue;
      // Do not report a confirmed loss when the reference is unresolved in current.
      if (currUnresolvedRefKeys.has(key)) continue;

      const covering = (currentOutlineCoverage.get(pair.outlineKey)?.get(key) ?? [])
        .filter((group) => group.groupKey !== pair.groupKey)
        .sort(
          (a, b) => compare(a.groupKey, b.groupKey) || compareLocations(a.location, b.location),
        );

      losses.push({
        outlineKey: pair.outlineKey,
        groupKey: pair.groupKey,
        kind: ref.kind,
        identifier: ref.identifier,
        previousLocation: { path: pair.previous.location.path, line: pair.previous.location.line },
        currentLocation: { path: pair.current.location.path, line: pair.current.location.line },
        stillCoveredByOutline: covering.length > 0,
        otherCoveringGroups: covering,
        evidenceLevel: 'model_inferred',
      });
    }
  }

  losses.sort(
    (a, b) =>
      compare(a.outlineKey, b.outlineKey) ||
      compare(a.groupKey, b.groupKey) ||
      compare(a.kind, b.kind) ||
      compare(a.identifier, b.identifier) ||
      compareLocations(a.previousLocation, b.previousLocation) ||
      compareLocations(a.currentLocation, b.currentLocation),
  );
  removedGroups.sort(
    (a, b) =>
      compare(a.outlineKey, b.outlineKey) ||
      compare(a.groupKey, b.groupKey) ||
      compareLocations(a.previousLocation, b.previousLocation),
  );
  unresolved.sort(
    (a, b) =>
      compare(a.phase, b.phase) ||
      compare(a.outlineKey, b.outlineKey) ||
      compare(a.groupKey, b.groupKey) ||
      compareLocations(a.location, b.location) ||
      compare(a.reason, b.reason) ||
      compare(a.kind ?? '', b.kind ?? '') ||
      compare(a.identifier ?? '', b.identifier ?? '') ||
      compare(a.tag ?? '', b.tag ?? ''),
  );
  ambiguousIdentities.sort(
    (a, b) =>
      compare(a.outlineKey, b.outlineKey) ||
      compare(a.groupKey, b.groupKey) ||
      compare(a.reason, b.reason) ||
      (a.location && b.location
        ? compareLocations(a.location, b.location)
        : a.location
          ? 1
          : b.location
            ? -1
            : 0),
  );

  return {
    version: GHERKIN_EXAMPLES_TAG_LOSS_VERSION,
    losses,
    removedGroups,
    unresolved,
    ambiguousIdentities,
  };
}
