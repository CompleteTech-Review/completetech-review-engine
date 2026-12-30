import {
  correlateGherkinOutlineTrace,
  type GherkinScenarioOutline,
} from './gherkin-outline-trace.js';
import {
  correlateRequirementTraceLinks,
  type AuthorizedRequirementTraceTarget,
  type RequirementTraceReference,
  type RequirementTraceScenario,
  type RequirementTraceTargetKind,
} from './requirement-trace-links.js';

/** Offline SpecTrace coverage distinguishing unlinked scenarios from unresolved links. */
export const GHERKIN_MISSING_LINK_COVERAGE_VERSION = '1.0.0';

export type GherkinCaseKind = 'scenario' | 'outline_row';

export interface GherkinCaseIdentity {
  readonly caseKind: GherkinCaseKind;
  readonly path: string;
  readonly line: number;
  readonly scenario: string;
  readonly outlineLine?: number;
  readonly examplesLine?: number;
  readonly examplesName?: string;
}

export interface GherkinCoveredCase extends GherkinCaseIdentity {
  readonly references: readonly RequirementTraceReference[];
  readonly evidenceLevel: 'model_inferred';
}

export interface GherkinUnresolvedLink extends GherkinCaseIdentity {
  readonly kind: RequirementTraceTargetKind;
  readonly identifier: string;
  readonly status: 'missing' | 'unknown';
}

export interface GherkinAmbiguousLink extends GherkinCaseIdentity {
  readonly kind: RequirementTraceTargetKind;
  readonly identifier: string;
  readonly candidates: readonly AuthorizedRequirementTraceTarget[];
}

export type GherkinCaseStatus =
  'covered' | 'missing_reference' | 'outside_authorized_inventory' | 'unknown' | 'ambiguous';

export interface GherkinMissingLinkCoverageCase extends GherkinCaseIdentity {
  readonly status: GherkinCaseStatus;
  readonly references: readonly RequirementTraceReference[];
  readonly evidenceLevel?: 'model_inferred';
}

export interface GherkinMissingLinkCoverageSummary {
  readonly totalCases: number;
  readonly coveredCases: number;
  readonly missingReferenceCases: number;
  readonly outsideAuthorizedInventoryLinks: number;
  readonly unknownLinks: number;
  readonly ambiguousLinks: number;
  readonly unresolvedCases: number;
  readonly inventoryComplete: boolean;
  readonly evidenceCeiling: 'model_inferred';
  readonly testExecutionInferred: false;
}

export interface GherkinMissingLinkCoverageInput {
  readonly scenarios: readonly RequirementTraceScenario[];
  readonly outlines: readonly GherkinScenarioOutline[];
  readonly linkedTargets: readonly AuthorizedRequirementTraceTarget[];
  readonly inventoryComplete: boolean;
}

export interface GherkinMissingLinkCoverageResult {
  readonly version: typeof GHERKIN_MISSING_LINK_COVERAGE_VERSION;
  readonly summary: GherkinMissingLinkCoverageSummary;
  readonly cases: readonly GherkinMissingLinkCoverageCase[];
  readonly covered: readonly GherkinCoveredCase[];
  readonly missingReferences: readonly GherkinCaseIdentity[];
  readonly outsideAuthorizedInventory: readonly GherkinUnresolvedLink[];
  readonly unknown: readonly GherkinUnresolvedLink[];
  readonly ambiguousTargets: readonly GherkinAmbiguousLink[];
}

const LIMIT = 10000;
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const locationKey = (path: string, line: number) => JSON.stringify([path, line]);
const refKey = (ref: RequirementTraceReference) => JSON.stringify([ref.kind, ref.identifier]);
const caseLinkKey = (identity: { path: string; line: number; scenario: string }) =>
  JSON.stringify([identity.path, identity.line, identity.scenario]);

function sortIdentity(a: GherkinCaseIdentity, b: GherkinCaseIdentity): number {
  return (
    compare(a.path, b.path) ||
    a.line - b.line ||
    compare(a.caseKind, b.caseKind) ||
    compare(a.scenario, b.scenario) ||
    (a.outlineLine ?? 0) - (b.outlineLine ?? 0) ||
    (a.examplesLine ?? 0) - (b.examplesLine ?? 0) ||
    compare(a.examplesName ?? '', b.examplesName ?? '')
  );
}

function sortLinkEntry<T extends GherkinCaseIdentity & { kind: string; identifier: string }>(
  a: T,
  b: T,
): number {
  return sortIdentity(a, b) || compare(a.kind, b.kind) || compare(a.identifier, b.identifier);
}

function deduplicateReferences(
  references: readonly RequirementTraceReference[],
): RequirementTraceReference[] {
  const unique = new Map<string, RequirementTraceReference>();
  for (const reference of references) {
    unique.set(refKey(reference), {
      kind: reference.kind,
      identifier: reference.identifier,
    });
  }
  return [...unique].sort(([a], [b]) => compare(a, b)).map(([, ref]) => ref);
}

function projectTarget(target: AuthorizedRequirementTraceTarget): AuthorizedRequirementTraceTarget {
  return {
    kind: target.kind,
    identifier: target.identifier,
    ...(target.source === undefined ? {} : { source: target.source }),
  };
}

/**
 * Composes requirement-trace-links and Gherkin Scenario Outline row expansion
 * over a complete caller-supplied list of ordinary scenarios and outlines.
 *
 * Completely unlinked scenarios (zero declared references) are reported
 * separately from links outside the authorized inventory, unknown links under
 * an incomplete inventory, and ambiguous targets. Unresolved links are never
 * credited as coverage. The caller must authenticate and authorize
 * linkedTargets and bind all inputs to the same repository snapshot.
 */
export function analyzeGherkinMissingLinkCoverage(
  input: GherkinMissingLinkCoverageInput,
): GherkinMissingLinkCoverageResult {
  if (
    !input ||
    !Array.isArray(input.scenarios) ||
    !Array.isArray(input.outlines) ||
    !Array.isArray(input.linkedTargets) ||
    input.scenarios.length > LIMIT ||
    input.outlines.length > LIMIT ||
    input.linkedTargets.length > LIMIT ||
    typeof input.inventoryComplete !== 'boolean'
  ) {
    throw new Error('Invalid gherkin missing-link coverage input');
  }

  const scenarioTrace = correlateRequirementTraceLinks({
    scenarios: input.scenarios,
    linkedTargets: input.linkedTargets,
    inventoryComplete: input.inventoryComplete,
  });

  const outlineTrace = correlateGherkinOutlineTrace({
    outlines: input.outlines,
    linkedTargets: input.linkedTargets,
    inventoryComplete: input.inventoryComplete,
  });

  if (input.scenarios.length + outlineTrace.rows.length > LIMIT) {
    throw new Error('Invalid gherkin missing-link coverage input');
  }

  const seenLocations = new Set<string>();
  const registerLocation = (path: string, line: number): void => {
    const key = locationKey(path, line);
    if (seenLocations.has(key)) {
      throw new Error(`Conflicting scenario location: ${path}:${line}`);
    }
    seenLocations.add(key);
  };

  interface CombinedEntry {
    readonly identity: GherkinCaseIdentity;
    readonly references: readonly RequirementTraceReference[];
    readonly correlation: typeof scenarioTrace | typeof outlineTrace;
  }

  const entries: CombinedEntry[] = [];

  for (const scenario of input.scenarios) {
    registerLocation(scenario.path, scenario.line);
    entries.push({
      identity: {
        caseKind: 'scenario',
        path: scenario.path,
        line: scenario.line,
        scenario: scenario.name,
      },
      references: deduplicateReferences(scenario.references),
      correlation: scenarioTrace,
    });
  }

  for (const row of outlineTrace.rows) {
    registerLocation(row.path, row.rowLine);
    entries.push({
      identity: {
        caseKind: 'outline_row',
        path: row.path,
        line: row.rowLine,
        scenario: row.scenario,
        outlineLine: row.outlineLine,
        examplesLine: row.examplesLine,
        ...(row.examplesName === undefined ? {} : { examplesName: row.examplesName }),
      },
      references: deduplicateReferences(row.references),
      correlation: outlineTrace,
    });
  }

  const indexLinks = <T extends { path: string; line: number; scenario: string }>(
    items: readonly T[],
  ): Map<string, T[]> => {
    const map = new Map<string, T[]>();
    for (const item of items) {
      const key = caseLinkKey(item);
      const list = map.get(key) ?? [];
      list.push(item);
      map.set(key, list);
    }
    return map;
  };

  const scenarioResolved = indexLinks(scenarioTrace.resolved);
  const scenarioMissing = indexLinks(scenarioTrace.missing);
  const scenarioAmbiguous = indexLinks(scenarioTrace.ambiguous);
  const outlineResolved = indexLinks(outlineTrace.resolved);
  const outlineMissing = indexLinks(outlineTrace.missing);
  const outlineAmbiguous = indexLinks(outlineTrace.ambiguous);

  const cases: GherkinMissingLinkCoverageCase[] = [];
  const covered: GherkinCoveredCase[] = [];
  const missingReferences: GherkinCaseIdentity[] = [];
  const outsideAuthorizedInventory: GherkinUnresolvedLink[] = [];
  const unknown: GherkinUnresolvedLink[] = [];
  const ambiguousTargets: GherkinAmbiguousLink[] = [];

  for (const entry of entries) {
    const { identity, references } = entry;
    const isScenario = identity.caseKind === 'scenario';
    const key = caseLinkKey(identity);

    if (references.length === 0) {
      missingReferences.push(identity);
      cases.push({
        ...identity,
        status: 'missing_reference',
        references: [],
      });
      continue;
    }

    const resolvedItems = (isScenario ? scenarioResolved : outlineResolved).get(key) ?? [];
    const missingItems = (isScenario ? scenarioMissing : outlineMissing).get(key) ?? [];
    const ambiguousItems = (isScenario ? scenarioAmbiguous : outlineAmbiguous).get(key) ?? [];

    let hasOutside = false;
    let hasUnknown = false;

    for (const item of missingItems) {
      if (item.status === 'missing') {
        hasOutside = true;
        outsideAuthorizedInventory.push({
          ...identity,
          kind: item.kind,
          identifier: item.identifier,
          status: 'missing',
        });
      } else {
        hasUnknown = true;
        unknown.push({
          ...identity,
          kind: item.kind,
          identifier: item.identifier,
          status: 'unknown',
        });
      }
    }

    for (const item of ambiguousItems) {
      ambiguousTargets.push({
        ...identity,
        kind: item.kind,
        identifier: item.identifier,
        candidates: item.candidates.map(projectTarget),
      });
    }

    if (ambiguousItems.length > 0) {
      cases.push({ ...identity, status: 'ambiguous', references });
    } else if (hasOutside) {
      cases.push({ ...identity, status: 'outside_authorized_inventory', references });
    } else if (hasUnknown) {
      cases.push({ ...identity, status: 'unknown', references });
    } else if (resolvedItems.length > 0) {
      covered.push({ ...identity, references, evidenceLevel: 'model_inferred' });
      cases.push({
        ...identity,
        status: 'covered',
        references,
        evidenceLevel: 'model_inferred',
      });
    }
  }

  cases.sort(sortIdentity);
  covered.sort(sortIdentity);
  missingReferences.sort(sortIdentity);
  outsideAuthorizedInventory.sort(sortLinkEntry);
  unknown.sort(sortLinkEntry);
  ambiguousTargets.sort(sortLinkEntry);

  const summary: GherkinMissingLinkCoverageSummary = {
    totalCases: cases.length,
    coveredCases: covered.length,
    missingReferenceCases: missingReferences.length,
    outsideAuthorizedInventoryLinks: outsideAuthorizedInventory.length,
    unknownLinks: unknown.length,
    ambiguousLinks: ambiguousTargets.length,
    unresolvedCases: cases.length - covered.length - missingReferences.length,
    inventoryComplete: input.inventoryComplete,
    evidenceCeiling: 'model_inferred',
    testExecutionInferred: false,
  };

  return {
    version: GHERKIN_MISSING_LINK_COVERAGE_VERSION,
    summary,
    cases,
    covered,
    missingReferences,
    outsideAuthorizedInventory,
    unknown,
    ambiguousTargets,
  };
}
