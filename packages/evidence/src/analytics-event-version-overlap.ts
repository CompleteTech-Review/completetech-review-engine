import type { AnalyticsEventInventory } from './analytics-event-delta.js';
import {
  checkAnalyticsEventEmissions,
  type AnalyticsEventEmission,
  type AnalyticsEventEmissionDiagnostic,
} from './analytics-event-emissions.js';

/** Offline check of emission sites across explicitly active analytics event contract versions. */
export const ANALYTICS_EVENT_VERSION_OVERLAP_VERSION = '1.0.0';

const DEFAULT_SCOPE = 'default';
const LIMIT_CONTRACTS = 16;
const LIMIT_SCOPES = 16;
const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_.-]{0,127}$/;
const VERSION = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;

export interface ActiveAnalyticsContract {
  readonly scope?: string;
  readonly version: string;
  readonly schema: AnalyticsEventInventory;
}

export interface ScopedAnalyticsEventEmission extends AnalyticsEventEmission {
  readonly scope?: string;
}

export interface AnalyticsEventVersionOverlapInput {
  readonly currentVersion: string;
  readonly activeContracts: readonly ActiveAnalyticsContract[];
  readonly emissions: readonly ScopedAnalyticsEventEmission[];
}

export interface VersionOverlapMissingProperty {
  readonly event: string;
  readonly property: string;
  readonly line: number;
  readonly evidenceLevel: 'model_inferred';
}

export interface VersionOverlapTypeConflict {
  readonly event: string;
  readonly property: string;
  readonly expectedType: string;
  readonly actualType: string;
  readonly line: number;
  readonly evidenceLevel: 'model_inferred';
}

export interface VersionOverlapUndeclaredEvent {
  readonly event: string;
  readonly line: number;
  readonly evidenceLevel: 'model_inferred';
}

export interface VersionOverlapInconclusive {
  readonly reason: 'incomplete-schema' | 'dynamic-properties';
  readonly event: string;
  readonly property?: string;
  readonly line: number;
  readonly evidenceLevel: 'model_inferred';
}

export interface VersionOverlapFileGroup {
  readonly scope: string;
  readonly version: string;
  readonly path: string;
  readonly missingRequiredProperties: readonly VersionOverlapMissingProperty[];
  readonly typeConflicts: readonly VersionOverlapTypeConflict[];
  readonly undeclaredEvents: readonly VersionOverlapUndeclaredEvent[];
  readonly inconclusive: readonly VersionOverlapInconclusive[];
  readonly evidenceLevel: 'model_inferred';
}

export interface AnalyticsEventVersionOverlapResult {
  readonly validatorVersion: typeof ANALYTICS_EVENT_VERSION_OVERLAP_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly currentVersion: string;
  readonly activeVersions: readonly string[];
  readonly violationsByVersionAndFile: readonly VersionOverlapFileGroup[];
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function normalizeScope(value: unknown): string {
  if (value === undefined) return DEFAULT_SCOPE;
  if (typeof value !== 'string' || !IDENTIFIER.test(value)) {
    throw new Error('invalid contract scope');
  }
  return value;
}

function normalizeVersion(value: unknown): string {
  if (typeof value !== 'string' || !VERSION.test(value)) {
    throw new Error('invalid contract version');
  }
  return value;
}

function siteKey(event: string, path: string, line: number): string {
  return `${event}\0${path}\0${line}`;
}

interface MutableFileGroup {
  readonly scope: string;
  readonly version: string;
  readonly path: string;
  readonly missingRequiredProperties: VersionOverlapMissingProperty[];
  readonly typeConflicts: VersionOverlapTypeConflict[];
  readonly undeclaredEvents: VersionOverlapUndeclaredEvent[];
  readonly inconclusive: VersionOverlapInconclusive[];
}

function getOrCreateGroup(
  groups: Map<string, MutableFileGroup>,
  scope: string,
  version: string,
  path: string,
): MutableFileGroup {
  const key = `${scope}\0${version}\0${path}`;
  let group = groups.get(key);
  if (!group) {
    group = {
      scope,
      version,
      path,
      missingRequiredProperties: [],
      typeConflicts: [],
      undeclaredEvents: [],
      inconclusive: [],
    };
    groups.set(key, group);
  }
  return group;
}

function recordDiagnostic(
  groups: Map<string, MutableFileGroup>,
  scope: string,
  version: string,
  diagnostic: AnalyticsEventEmissionDiagnostic,
): void {
  if (
    diagnostic.path === undefined ||
    diagnostic.line === undefined ||
    diagnostic.event === undefined
  ) {
    return;
  }
  const group = getOrCreateGroup(groups, scope, version, diagnostic.path);
  if (diagnostic.code === 'missing-required-property') {
    group.missingRequiredProperties.push({
      event: diagnostic.event,
      property: diagnostic.property,
      line: diagnostic.line,
      evidenceLevel: 'model_inferred',
    });
  } else if (diagnostic.code === 'incompatible-property-type') {
    group.typeConflicts.push({
      event: diagnostic.event,
      property: diagnostic.property,
      expectedType: diagnostic.expectedType,
      actualType: diagnostic.actualType,
      line: diagnostic.line,
      evidenceLevel: 'model_inferred',
    });
  } else if (diagnostic.code === 'undeclared-event') {
    group.undeclaredEvents.push({
      event: diagnostic.event,
      line: diagnostic.line,
      evidenceLevel: 'model_inferred',
    });
  } else if (diagnostic.code === 'inconclusive') {
    group.inconclusive.push({
      reason: diagnostic.reason,
      event: diagnostic.event,
      ...(diagnostic.property === undefined ? {} : { property: diagnostic.property }),
      line: diagnostic.line,
      evidenceLevel: 'model_inferred',
    });
  }
}

/**
 * Evaluates normalized emission sites separately against each explicitly active
 * analytics event contract version within its scope, and reports sites that
 * satisfy the current contract while violating a still-required previous version.
 * Does not assume consumer support durations or send analytics.
 */
export function compareAnalyticsEventVersionOverlap(
  input: AnalyticsEventVersionOverlapInput,
): AnalyticsEventVersionOverlapResult {
  if (!input || typeof input !== 'object') throw new Error('invalid input');
  const currentVersion = normalizeVersion(input.currentVersion);
  if (!Array.isArray(input.activeContracts) || input.activeContracts.length === 0) {
    throw new Error('invalid active contracts');
  }
  if (input.activeContracts.length > LIMIT_CONTRACTS) {
    throw new Error('invalid or oversized input');
  }
  if (!Array.isArray(input.emissions)) {
    throw new Error('invalid emissions');
  }

  const contractsByScope = new Map<string, Map<string, AnalyticsEventInventory>>();
  const activeVersionSet = new Set<string>();
  for (const contract of input.activeContracts) {
    if (!contract || typeof contract !== 'object') {
      throw new Error('invalid active contract');
    }
    const scope = normalizeScope(contract.scope);
    const version = normalizeVersion(contract.version);
    let scoped = contractsByScope.get(scope);
    if (!scoped) {
      if (contractsByScope.size >= LIMIT_SCOPES) {
        throw new Error('invalid or oversized input');
      }
      scoped = new Map<string, AnalyticsEventInventory>();
      contractsByScope.set(scope, scoped);
    }
    if (scoped.has(version)) {
      throw new Error('duplicate contract version');
    }
    scoped.set(version, contract.schema);
    activeVersionSet.add(version);
  }

  const emissionsByScope = new Map<string, AnalyticsEventEmission[]>();
  for (const scope of contractsByScope.keys()) {
    emissionsByScope.set(scope, []);
  }
  for (const raw of input.emissions) {
    if (!raw || typeof raw !== 'object') {
      throw new Error('invalid event emission');
    }
    const scope = normalizeScope(raw.scope);
    const scopedEmissions = emissionsByScope.get(scope);
    if (!scopedEmissions) {
      throw new Error('missing active contract scope');
    }
    // Forward only the fields expected by checkAnalyticsEventEmissions.
    scopedEmissions.push({
      event: raw.event,
      path: raw.path,
      line: raw.line,
      properties: raw.properties,
      hasDynamicProperties: raw.hasDynamicProperties,
    });
  }

  const groups = new Map<string, MutableFileGroup>();
  let inconclusive = false;

  for (const scope of [...contractsByScope.keys()].sort(compareStrings)) {
    const scopedContracts = contractsByScope.get(scope)!;
    const currentSchema = scopedContracts.get(currentVersion);
    if (!currentSchema) {
      throw new Error('missing current contract version');
    }
    const scopedEmissions = emissionsByScope.get(scope)!;
    const currentResult = checkAnalyticsEventEmissions({
      schema: currentSchema,
      emissions: scopedEmissions,
    });
    if (currentResult.status === 'inconclusive') {
      inconclusive = true;
    }

    const currentFailingSites = new Set<string>();
    for (const diagnostic of currentResult.diagnostics) {
      if (
        diagnostic.event !== undefined &&
        diagnostic.path !== undefined &&
        diagnostic.line !== undefined
      ) {
        currentFailingSites.add(siteKey(diagnostic.event, diagnostic.path, diagnostic.line));
      }
    }

    const previousVersions = [...scopedContracts.keys()]
      .filter((version) => version !== currentVersion)
      .sort(compareStrings);
    for (const version of previousVersions) {
      const previousSchema = scopedContracts.get(version)!;
      const previousResult = checkAnalyticsEventEmissions({
        schema: previousSchema,
        emissions: scopedEmissions,
      });
      if (previousResult.status === 'inconclusive') {
        inconclusive = true;
      }
      for (const diagnostic of previousResult.diagnostics) {
        if (
          diagnostic.event === undefined ||
          diagnostic.path === undefined ||
          diagnostic.line === undefined
        ) {
          continue;
        }
        if (currentFailingSites.has(siteKey(diagnostic.event, diagnostic.path, diagnostic.line))) {
          continue;
        }
        recordDiagnostic(groups, scope, version, diagnostic);
      }
    }
  }

  const violationsByVersionAndFile: VersionOverlapFileGroup[] = [...groups.values()]
    .sort((a, b) => {
      const byScope = compareStrings(a.scope, b.scope);
      if (byScope !== 0) return byScope;
      const byVersion = compareStrings(a.version, b.version);
      if (byVersion !== 0) return byVersion;
      return compareStrings(a.path, b.path);
    })
    .map((group) => ({
      scope: group.scope,
      version: group.version,
      path: group.path,
      missingRequiredProperties: [...group.missingRequiredProperties].sort(
        (a, b) =>
          compareStrings(a.event, b.event) ||
          compareStrings(a.property, b.property) ||
          a.line - b.line,
      ),
      typeConflicts: [...group.typeConflicts].sort(
        (a, b) =>
          compareStrings(a.event, b.event) ||
          compareStrings(a.property, b.property) ||
          a.line - b.line ||
          compareStrings(a.expectedType, b.expectedType) ||
          compareStrings(a.actualType, b.actualType),
      ),
      undeclaredEvents: [...group.undeclaredEvents].sort(
        (a, b) => compareStrings(a.event, b.event) || a.line - b.line,
      ),
      inconclusive: [...group.inconclusive].sort(
        (a, b) =>
          compareStrings(a.event, b.event) ||
          compareStrings(a.property ?? '', b.property ?? '') ||
          a.line - b.line ||
          compareStrings(a.reason, b.reason),
      ),
      evidenceLevel: 'model_inferred',
    }));

  return {
    validatorVersion: ANALYTICS_EVENT_VERSION_OVERLAP_VERSION,
    status: inconclusive ? 'inconclusive' : 'complete',
    evidenceLevel: 'model_inferred',
    currentVersion,
    activeVersions: [...activeVersionSet].sort(compareStrings),
    violationsByVersionAndFile,
  };
}
