/** Offline comparison of explicit symbolic property bindings across revisions at the same call site. */
export const ANALYTICS_EVENT_PROPERTY_SWAP_VERSION = '1.0.0';

export interface AnalyticsEventSourceLocation {
  readonly path: string;
  readonly line: number;
}

export interface AnalyticsPropertyBinding {
  readonly name: string;
  /** Explicit stable symbolic expression identity; never a runtime payload value. */
  readonly bindingId: string;
  readonly type?: string;
}

export interface AnalyticsEventCallSite {
  readonly callSiteId: string;
  readonly event: string;
  readonly eventVersion: string;
  readonly source: AnalyticsEventSourceLocation;
  readonly properties: readonly AnalyticsPropertyBinding[];
  readonly hasAmbiguousSpread: boolean;
}

export interface AnalyticsEventCallSiteSnapshot {
  readonly complete: boolean;
  readonly callSites: readonly AnalyticsEventCallSite[];
}

export interface AnalyticsEventPropertySwapInput {
  readonly before: AnalyticsEventCallSiteSnapshot;
  readonly after: AnalyticsEventCallSiteSnapshot;
}

export interface AnalyticsEventPropertySwap {
  readonly callSiteId: string;
  readonly event: string;
  readonly eventVersion: string;
  readonly properties: readonly [string, string];
  readonly beforeBindings: readonly [string, string];
  readonly afterBindings: readonly [string, string];
  readonly beforeSource: AnalyticsEventSourceLocation;
  readonly afterSource: AnalyticsEventSourceLocation;
  readonly evidenceLevel: 'model_inferred';
}

export type AnalyticsEventPropertySwapDiagnostic =
  | {
      readonly code: 'incomplete-coverage';
      readonly revision: 'before' | 'after';
      readonly evidenceLevel: 'model_inferred';
    }
  | {
      readonly code: 'ambiguous-spread';
      readonly revision: 'before' | 'after';
      readonly callSiteId: string;
      readonly event: string;
      readonly eventVersion: string;
      readonly source: AnalyticsEventSourceLocation;
      readonly evidenceLevel: 'model_inferred';
    };

export interface AnalyticsEventPropertySwapResult {
  readonly validatorVersion: typeof ANALYTICS_EVENT_PROPERTY_SWAP_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly swaps: readonly AnalyticsEventPropertySwap[];
  readonly diagnostics: readonly AnalyticsEventPropertySwapDiagnostic[];
}

const LIMIT_CALL_SITES = 1_000;
const LIMIT_PROPERTIES = 10_000;
const LIMIT_PATH_LENGTH = 512;
const LIMIT_LINE = 1_000_000;
const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_.-]{0,127}$/;
const EVENT_VERSION = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;
const TYPE = /^[A-Za-z_][A-Za-z0-9_.<>|&,[\] ]{0,127}$/;
const DRIVE_PREFIX = /^[A-Za-z]:/;

interface NormalizedCallSite {
  readonly callSiteId: string;
  readonly event: string;
  readonly eventVersion: string;
  readonly source: AnalyticsEventSourceLocation;
  readonly bindings: Map<string, string>;
  readonly hasAmbiguousSpread: boolean;
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function validatePath(value: unknown): string {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > LIMIT_PATH_LENGTH ||
    value.trim().length === 0 ||
    value.startsWith('/') ||
    value.includes('\\') ||
    DRIVE_PREFIX.test(value)
  ) {
    throw new Error('invalid call-site path');
  }
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) {
      throw new Error('invalid call-site path');
    }
  }
  for (const segment of value.split('/')) {
    if (segment.length === 0 || segment === '.' || segment === '..') {
      throw new Error('invalid call-site path');
    }
  }
  return value;
}

function validateSource(value: AnalyticsEventSourceLocation): AnalyticsEventSourceLocation {
  if (!value || typeof value !== 'object') {
    throw new Error('invalid call-site source');
  }
  const path = validatePath(value.path);
  if (!Number.isInteger(value.line) || value.line < 1 || value.line > LIMIT_LINE) {
    throw new Error('invalid call-site line');
  }
  return { path, line: value.line };
}

function callSiteKey(callSiteId: string, event: string, eventVersion: string): string {
  return `${callSiteId}\0${event}\0${eventVersion}`;
}

function validateSnapshot(value: AnalyticsEventCallSiteSnapshot): Map<string, NormalizedCallSite> {
  if (
    !value ||
    typeof value !== 'object' ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.callSites)
  ) {
    throw new Error('invalid call-site snapshot');
  }
  if (value.callSites.length > LIMIT_CALL_SITES) {
    throw new Error('invalid or oversized input');
  }

  const sites = new Map<string, NormalizedCallSite>();
  let propertyCount = 0;

  for (const site of value.callSites) {
    if (
      !site ||
      typeof site !== 'object' ||
      typeof site.callSiteId !== 'string' ||
      !IDENTIFIER.test(site.callSiteId) ||
      typeof site.event !== 'string' ||
      !IDENTIFIER.test(site.event) ||
      typeof site.eventVersion !== 'string' ||
      !EVENT_VERSION.test(site.eventVersion) ||
      typeof site.hasAmbiguousSpread !== 'boolean' ||
      !Array.isArray(site.properties)
    ) {
      throw new Error('invalid call site');
    }
    const source = validateSource(site.source);
    const key = callSiteKey(site.callSiteId, site.event, site.eventVersion);
    if (sites.has(key)) throw new Error('duplicate call site');

    const bindings = new Map<string, string>();
    for (const property of site.properties) {
      if (++propertyCount > LIMIT_PROPERTIES) {
        throw new Error('invalid or oversized input');
      }
      if (
        !property ||
        typeof property !== 'object' ||
        typeof property.name !== 'string' ||
        !IDENTIFIER.test(property.name) ||
        typeof property.bindingId !== 'string' ||
        !IDENTIFIER.test(property.bindingId) ||
        (property.type !== undefined &&
          (typeof property.type !== 'string' || !TYPE.test(property.type)))
      ) {
        throw new Error('invalid property binding');
      }
      if (bindings.has(property.name)) throw new Error('duplicate property binding');
      // Retain only symbolic property names and expression identities; never store payload values.
      bindings.set(property.name, property.bindingId);
    }

    sites.set(key, {
      callSiteId: site.callSiteId,
      event: site.event,
      eventVersion: site.eventVersion,
      source,
      bindings,
      hasAmbiguousSpread: site.hasAmbiguousSpread,
    });
  }

  return sites;
}

function compareSwaps(a: AnalyticsEventPropertySwap, b: AnalyticsEventPropertySwap): number {
  const byCallSite = compareStrings(a.callSiteId, b.callSiteId);
  if (byCallSite !== 0) return byCallSite;
  const byEvent = compareStrings(a.event, b.event);
  if (byEvent !== 0) return byEvent;
  const byVersion = compareStrings(a.eventVersion, b.eventVersion);
  if (byVersion !== 0) return byVersion;
  const byFirst = compareStrings(a.properties[0], b.properties[0]);
  if (byFirst !== 0) return byFirst;
  return compareStrings(a.properties[1], b.properties[1]);
}

function compareDiagnostics(
  a: AnalyticsEventPropertySwapDiagnostic,
  b: AnalyticsEventPropertySwapDiagnostic,
): number {
  const byCode = compareStrings(a.code, b.code);
  if (byCode !== 0) return byCode;
  const byRevision = compareStrings(a.revision, b.revision);
  if (byRevision !== 0) return byRevision;
  const aCallSite = a.code === 'ambiguous-spread' ? a.callSiteId : '';
  const bCallSite = b.code === 'ambiguous-spread' ? b.callSiteId : '';
  const byCallSite = compareStrings(aCallSite, bCallSite);
  if (byCallSite !== 0) return byCallSite;
  const aEvent = a.code === 'ambiguous-spread' ? a.event : '';
  const bEvent = b.code === 'ambiguous-spread' ? b.event : '';
  const byEvent = compareStrings(aEvent, bEvent);
  if (byEvent !== 0) return byEvent;
  const aVersion = a.code === 'ambiguous-spread' ? a.eventVersion : '';
  const bVersion = b.code === 'ambiguous-spread' ? b.eventVersion : '';
  const byVersion = compareStrings(aVersion, bVersion);
  if (byVersion !== 0) return byVersion;
  const aPath = a.code === 'ambiguous-spread' ? a.source.path : '';
  const bPath = b.code === 'ambiguous-spread' ? b.source.path : '';
  const byPath = compareStrings(aPath, bPath);
  if (byPath !== 0) return byPath;
  const aLine = a.code === 'ambiguous-spread' ? a.source.line : 0;
  const bLine = b.code === 'ambiguous-spread' ? b.source.line : 0;
  return aLine - bLine;
}

/**
 * Compares explicit symbolic expression identities for retained properties at the
 * same `(callSiteId, event, eventVersion)` across two revisions and reports each
 * reciprocal swap once. All outputs remain `model_inferred`.
 */
export function detectAnalyticsEventPropertySwaps(
  input: AnalyticsEventPropertySwapInput,
): AnalyticsEventPropertySwapResult {
  if (!input || typeof input !== 'object') throw new Error('invalid input');
  const beforeSites = validateSnapshot(input.before);
  const afterSites = validateSnapshot(input.after);

  const swaps: AnalyticsEventPropertySwap[] = [];
  const diagnostics: AnalyticsEventPropertySwapDiagnostic[] = [];
  let inconclusive = false;

  if (!input.before.complete) {
    inconclusive = true;
    diagnostics.push({
      code: 'incomplete-coverage',
      revision: 'before',
      evidenceLevel: 'model_inferred',
    });
  }
  if (!input.after.complete) {
    inconclusive = true;
    diagnostics.push({
      code: 'incomplete-coverage',
      revision: 'after',
      evidenceLevel: 'model_inferred',
    });
  }

  for (const [key, beforeSite] of beforeSites) {
    const afterSite = afterSites.get(key);
    if (!afterSite) continue;

    if (beforeSite.hasAmbiguousSpread) {
      inconclusive = true;
      diagnostics.push({
        code: 'ambiguous-spread',
        revision: 'before',
        callSiteId: beforeSite.callSiteId,
        event: beforeSite.event,
        eventVersion: beforeSite.eventVersion,
        source: beforeSite.source,
        evidenceLevel: 'model_inferred',
      });
    }
    if (afterSite.hasAmbiguousSpread) {
      inconclusive = true;
      diagnostics.push({
        code: 'ambiguous-spread',
        revision: 'after',
        callSiteId: afterSite.callSiteId,
        event: afterSite.event,
        eventVersion: afterSite.eventVersion,
        source: afterSite.source,
        evidenceLevel: 'model_inferred',
      });
    }
    if (beforeSite.hasAmbiguousSpread || afterSite.hasAmbiguousSpread) continue;

    const retainedNames: string[] = [];
    for (const name of beforeSite.bindings.keys()) {
      if (afterSite.bindings.has(name)) retainedNames.push(name);
    }
    retainedNames.sort(compareStrings);

    for (let i = 0; i < retainedNames.length; i += 1) {
      const first = retainedNames[i]!;
      const beforeFirst = beforeSite.bindings.get(first)!;
      const afterFirst = afterSite.bindings.get(first)!;
      if (beforeFirst === afterFirst) continue;

      for (let j = i + 1; j < retainedNames.length; j += 1) {
        const second = retainedNames[j]!;
        const beforeSecond = beforeSite.bindings.get(second)!;
        const afterSecond = afterSite.bindings.get(second)!;

        if (beforeFirst === afterSecond && beforeSecond === afterFirst) {
          swaps.push({
            callSiteId: beforeSite.callSiteId,
            event: beforeSite.event,
            eventVersion: beforeSite.eventVersion,
            properties: [first, second],
            beforeBindings: [beforeFirst, beforeSecond],
            afterBindings: [afterFirst, afterSecond],
            beforeSource: beforeSite.source,
            afterSource: afterSite.source,
            evidenceLevel: 'model_inferred',
          });
        }
      }
    }
  }

  swaps.sort(compareSwaps);
  diagnostics.sort(compareDiagnostics);

  return {
    validatorVersion: ANALYTICS_EVENT_PROPERTY_SWAP_VERSION,
    status: inconclusive ? 'inconclusive' : 'complete',
    evidenceLevel: 'model_inferred',
    swaps,
    diagnostics,
  };
}
