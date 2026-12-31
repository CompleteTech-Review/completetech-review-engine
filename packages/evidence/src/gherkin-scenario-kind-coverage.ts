import {
  type RequirementTraceReference,
  type RequirementTraceTargetKind,
} from './requirement-trace-links.js';

/** Offline detection of concrete requirement coverage loss across scenario/outline conversions. */
export const GHERKIN_SCENARIO_KIND_COVERAGE_VERSION = '1.0.0';

export type GherkinScenarioKind = 'scenario' | 'outline';

export type GherkinScenarioKindInconclusiveReason =
  | 'after_inventory_incomplete'
  | 'before_inventory_incomplete'
  | 'correspondence_incomplete'
  | 'incomplete_examples';

export interface GherkinConcreteCase {
  /** Explicit caller-declared concrete case identity. */
  readonly id: string;
  readonly line: number;
  readonly examplesLine?: number;
}

export interface GherkinScenarioKindRecord {
  /** Stable caller-normalized scenario identity independent of title, kind, or line edits. */
  readonly scenarioId: string;
  readonly kind: GherkinScenarioKind;
  readonly path: string;
  readonly line: number;
  readonly name: string;
  readonly references: readonly RequirementTraceReference[];
  readonly cases: readonly GherkinConcreteCase[];
  /** Explicit completeness flag for this scenario's declared concrete cases (defaults to true). */
  readonly examplesComplete?: boolean;
}

export interface GherkinScenarioKindSnapshot {
  readonly scenarios: readonly GherkinScenarioKindRecord[];
  readonly inventoryComplete: boolean;
}

export interface GherkinScenarioKindConversion {
  readonly scenarioId: string;
  readonly fromKind: GherkinScenarioKind;
  readonly toKind: GherkinScenarioKind;
  readonly beforePath: string;
  readonly beforeLine: number;
  readonly beforeName: string;
  readonly afterPath: string;
  readonly afterLine: number;
  readonly afterName: string;
}

export interface GherkinConcreteCaseLocation {
  readonly scenarioId: string;
  readonly scenarioKind: GherkinScenarioKind;
  readonly path: string;
  readonly line: number;
  readonly examplesLine?: number;
  readonly scenarioName: string;
}

export interface GherkinLostConcreteCase {
  readonly requirement: RequirementTraceReference;
  readonly caseId: string;
  readonly beforeLocations: readonly GherkinConcreteCaseLocation[];
  readonly conversionScenarioIds: readonly string[];
  readonly evidenceLevel: 'model_inferred';
}

export interface GherkinScenarioKindCoverageResult {
  readonly version: typeof GHERKIN_SCENARIO_KIND_COVERAGE_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly representsTestExecution: false;
  readonly status: 'complete' | 'inconclusive';
  readonly inconclusiveReasons: readonly GherkinScenarioKindInconclusiveReason[];
  readonly conversions: readonly GherkinScenarioKindConversion[];
  readonly lostCases: readonly GherkinLostConcreteCase[];
}

const LIMIT = 10000;
const INVALID_INPUT = 'Invalid gherkin scenario kind coverage input';

const text = (value: unknown, max: number): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= max;
const pathValid = (value: unknown): value is string =>
  text(value, 512) && /^(?!\/)(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9_./-]+$/.test(value);
const validLine = (value: unknown): value is number =>
  Number.isSafeInteger(value) && (value as number) >= 1;
const validScenarioKind = (value: unknown): value is GherkinScenarioKind =>
  value === 'scenario' || value === 'outline';
const validTargetKind = (value: unknown): value is RequirementTraceTargetKind =>
  value === 'issue' || value === 'project_requirement';
const validRefIdentifier = (value: unknown): value is string =>
  text(value, 256) && /^[A-Za-z0-9][A-Za-z0-9_.:/#-]*$/.test(value) && value.includes('/');
const validEntityId = (value: unknown): value is string =>
  text(value, 128) && /^[A-Za-z0-9][A-Za-z0-9_.:/#-]*$/.test(value);
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const refKey = (ref: RequirementTraceReference) => JSON.stringify([ref.kind, ref.identifier]);

interface NormalizedRecord {
  readonly scenarioId: string;
  readonly kind: GherkinScenarioKind;
  readonly path: string;
  readonly line: number;
  readonly name: string;
  readonly references: readonly RequirementTraceReference[];
  readonly cases: readonly GherkinConcreteCase[];
  readonly examplesComplete: boolean;
}

interface Counter {
  rawReferences: number;
  rawCases: number;
  expandedPairs: number;
}

function projectReference(value: unknown): RequirementTraceReference {
  if (!value || typeof value !== 'object') throw new Error(INVALID_INPUT);
  const candidate = value as Partial<RequirementTraceReference>;
  if (!validTargetKind(candidate.kind) || !validRefIdentifier(candidate.identifier))
    throw new Error(INVALID_INPUT);
  return { kind: candidate.kind, identifier: candidate.identifier };
}

function normalizeSnapshot(
  snapshot: GherkinScenarioKindSnapshot,
  counter: Counter,
): {
  readonly byId: Map<string, NormalizedRecord>;
  readonly inventoryComplete: boolean;
  readonly hasIncompleteExamples: boolean;
} {
  if (
    !snapshot ||
    typeof snapshot !== 'object' ||
    !Array.isArray(snapshot.scenarios) ||
    snapshot.scenarios.length > LIMIT ||
    typeof snapshot.inventoryComplete !== 'boolean'
  ) {
    throw new Error(INVALID_INPUT);
  }

  const byId = new Map<string, NormalizedRecord>();
  let hasIncompleteExamples = false;

  for (const scenario of snapshot.scenarios) {
    if (
      !scenario ||
      typeof scenario !== 'object' ||
      !validEntityId(scenario.scenarioId) ||
      !validScenarioKind(scenario.kind) ||
      !pathValid(scenario.path) ||
      !validLine(scenario.line) ||
      !text(scenario.name, 256) ||
      !Array.isArray(scenario.references) ||
      !Array.isArray(scenario.cases) ||
      (scenario.examplesComplete !== undefined && typeof scenario.examplesComplete !== 'boolean')
    ) {
      throw new Error(INVALID_INPUT);
    }

    if (byId.has(scenario.scenarioId)) throw new Error(INVALID_INPUT);

    counter.rawReferences += scenario.references.length;
    counter.rawCases += scenario.cases.length;
    if (counter.rawReferences > LIMIT || counter.rawCases > LIMIT) {
      throw new Error(INVALID_INPUT);
    }

    const uniqueRefs = new Map<string, RequirementTraceReference>();
    for (const ref of scenario.references) {
      const projected = projectReference(ref);
      uniqueRefs.set(refKey(projected), projected);
    }
    const references = [...uniqueRefs].sort(([a], [b]) => compare(a, b)).map(([, ref]) => ref);

    const cases: GherkinConcreteCase[] = [];
    for (const entry of scenario.cases) {
      if (
        !entry ||
        typeof entry !== 'object' ||
        !validEntityId(entry.id) ||
        !validLine(entry.line) ||
        (entry.examplesLine !== undefined && !validLine(entry.examplesLine))
      ) {
        throw new Error(INVALID_INPUT);
      }
      cases.push({
        id: entry.id,
        line: entry.line,
        ...(entry.examplesLine === undefined ? {} : { examplesLine: entry.examplesLine }),
      });
    }

    counter.expandedPairs += references.length * cases.length;
    if (counter.expandedPairs > LIMIT) throw new Error(INVALID_INPUT);

    const examplesComplete = scenario.examplesComplete ?? true;
    if (!examplesComplete) hasIncompleteExamples = true;

    byId.set(scenario.scenarioId, {
      scenarioId: scenario.scenarioId,
      kind: scenario.kind,
      path: scenario.path,
      line: scenario.line,
      name: scenario.name,
      references,
      cases,
      examplesComplete,
    });
  }

  return { byId, inventoryComplete: snapshot.inventoryComplete, hasIncompleteExamples };
}

function locationKey(loc: GherkinConcreteCaseLocation): string {
  return JSON.stringify([
    loc.path,
    loc.line,
    loc.examplesLine ?? 0,
    loc.scenarioId,
    loc.scenarioName,
  ]);
}

function compareLocations(a: GherkinConcreteCaseLocation, b: GherkinConcreteCaseLocation): number {
  return (
    compare(a.path, b.path) ||
    a.line - b.line ||
    (a.examplesLine ?? 0) - (b.examplesLine ?? 0) ||
    compare(a.scenarioId, b.scenarioId) ||
    compare(a.scenarioName, b.scenarioName)
  );
}

/**
 * Compares unique declared concrete cases per requirement across conversions
 * between plain Gherkin scenarios and Scenario Outlines.
 *
 * Correspondence uses explicit `scenarioId` values only (never titles or row
 * order). Lost case IDs and source locations are returned only when
 * correspondence and both inventories are complete. This helper performs no
 * parsing, I/O, or test execution claims.
 */
export function detectGherkinScenarioKindCoverageLoss(input: {
  readonly before: GherkinScenarioKindSnapshot;
  readonly after: GherkinScenarioKindSnapshot;
  readonly correspondenceComplete: boolean;
}): GherkinScenarioKindCoverageResult {
  if (!input || typeof input !== 'object' || typeof input.correspondenceComplete !== 'boolean') {
    throw new Error(INVALID_INPUT);
  }

  const counter: Counter = { rawReferences: 0, rawCases: 0, expandedPairs: 0 };
  const before = normalizeSnapshot(input.before, counter);
  const after = normalizeSnapshot(input.after, counter);

  const conversions: GherkinScenarioKindConversion[] = [];
  const convertedRecords: NormalizedRecord[] = [];
  const convertedReqKeys = new Set<string>();

  for (const [scenarioId, beforeRecord] of before.byId) {
    const afterRecord = after.byId.get(scenarioId);
    if (!afterRecord || beforeRecord.kind === afterRecord.kind) continue;

    conversions.push({
      scenarioId,
      fromKind: beforeRecord.kind,
      toKind: afterRecord.kind,
      beforePath: beforeRecord.path,
      beforeLine: beforeRecord.line,
      beforeName: beforeRecord.name,
      afterPath: afterRecord.path,
      afterLine: afterRecord.line,
      afterName: afterRecord.name,
    });
    convertedRecords.push(beforeRecord);
    for (const ref of beforeRecord.references) convertedReqKeys.add(refKey(ref));
  }

  conversions.sort((a, b) => compare(a.scenarioId, b.scenarioId));

  const reasons = new Set<GherkinScenarioKindInconclusiveReason>();
  if (!input.correspondenceComplete) reasons.add('correspondence_incomplete');
  if (!before.inventoryComplete) reasons.add('before_inventory_incomplete');
  if (!after.inventoryComplete) reasons.add('after_inventory_incomplete');
  if (before.hasIncompleteExamples || after.hasIncompleteExamples) {
    reasons.add('incomplete_examples');
  }

  const inconclusiveReasons = [...reasons].sort(compare);
  if (inconclusiveReasons.length > 0) {
    return {
      version: GHERKIN_SCENARIO_KIND_COVERAGE_VERSION,
      evidenceLevel: 'model_inferred',
      representsTestExecution: false,
      status: 'inconclusive',
      inconclusiveReasons,
      conversions,
      lostCases: [],
    };
  }

  const afterCasesByReq = new Map<string, Set<string>>();
  for (const afterRecord of after.byId.values()) {
    for (const ref of afterRecord.references) {
      const key = refKey(ref);
      if (!convertedReqKeys.has(key)) continue;
      const caseIds = afterCasesByReq.get(key) ?? new Set<string>();
      for (const entry of afterRecord.cases) caseIds.add(entry.id);
      afterCasesByReq.set(key, caseIds);
    }
  }

  interface LostAccumulator {
    readonly requirement: RequirementTraceReference;
    readonly caseId: string;
    readonly locations: Map<string, GherkinConcreteCaseLocation>;
    readonly conversionScenarioIds: Set<string>;
  }

  const lostByKey = new Map<string, LostAccumulator>();

  for (const beforeRecord of convertedRecords) {
    for (const ref of beforeRecord.references) {
      const rKey = refKey(ref);
      const stillCovered = afterCasesByReq.get(rKey);
      for (const entry of beforeRecord.cases) {
        if (stillCovered?.has(entry.id)) continue;

        const lossKey = JSON.stringify([rKey, entry.id]);
        let acc = lostByKey.get(lossKey);
        if (!acc) {
          acc = {
            requirement: ref,
            caseId: entry.id,
            locations: new Map(),
            conversionScenarioIds: new Set(),
          };
          lostByKey.set(lossKey, acc);
        }
        const loc: GherkinConcreteCaseLocation = {
          scenarioId: beforeRecord.scenarioId,
          scenarioKind: beforeRecord.kind,
          path: beforeRecord.path,
          line: beforeRecord.line,
          ...(entry.examplesLine === undefined ? {} : { examplesLine: entry.examplesLine }),
          scenarioName: beforeRecord.name,
        };
        acc.locations.set(locationKey(loc), loc);
        acc.conversionScenarioIds.add(beforeRecord.scenarioId);
      }
    }
  }

  const lostCases: GherkinLostConcreteCase[] = [...lostByKey.values()]
    .map((acc) => ({
      requirement: acc.requirement,
      caseId: acc.caseId,
      beforeLocations: [...acc.locations.values()].sort(compareLocations),
      conversionScenarioIds: [...acc.conversionScenarioIds].sort(compare),
      evidenceLevel: 'model_inferred' as const,
    }))
    .sort(
      (a, b) =>
        compare(a.requirement.kind, b.requirement.kind) ||
        compare(a.requirement.identifier, b.requirement.identifier) ||
        compare(a.caseId, b.caseId),
    );

  return {
    version: GHERKIN_SCENARIO_KIND_COVERAGE_VERSION,
    evidenceLevel: 'model_inferred',
    representsTestExecution: false,
    status: 'complete',
    inconclusiveReasons: [],
    conversions,
    lostCases,
  };
}
