/** Offline comparison of caller-supplied analytics event identities and emission sites. */
export const ANALYTICS_EVENT_NAME_COLLISION_VERSION = '1.0.0';

export interface AnalyticsEventSourcePosition {
  readonly path: string;
  readonly line: number;
}

export interface AnalyticsEventEmissionSite {
  /** Caller-supplied stable identity for the logical event (distinct from emitted name). */
  readonly eventId: string;
  /** Explicitly declared analytics namespace. */
  readonly namespace: string;
  /** Statically known emitted event name, or null when dynamicName is true. */
  readonly eventName: string | null;
  /** True when the emitted event name cannot be determined statically. */
  readonly dynamicName: boolean;
  /** Relative POSIX-style source path. */
  readonly path: string;
  /** Positive 1-based source line number. */
  readonly line: number;
}

export interface AnalyticsEventSiteInventory {
  /** True only when the caller considers this inventory complete. */
  readonly complete: boolean;
  readonly emissions: readonly AnalyticsEventEmissionSite[];
}

export interface AnalyticsEventSiteCorrespondence {
  readonly before: AnalyticsEventSourcePosition;
  readonly after: AnalyticsEventSourcePosition;
}

export interface AnalyticsEventNameCollisionInput {
  readonly before: AnalyticsEventSiteInventory;
  readonly after: AnalyticsEventSiteInventory;
  /** Explicit caller-supplied correspondences linking retained emission sites across revisions. */
  readonly siteCorrespondences: readonly AnalyticsEventSiteCorrespondence[];
}

export interface AnalyticsEventFlowContribution {
  readonly eventId: string;
  readonly beforeEventName: string;
  readonly before: AnalyticsEventSourcePosition;
  readonly after: AnalyticsEventSourcePosition;
}

export interface AnalyticsEventNameCollision {
  readonly namespace: string;
  readonly eventName: string;
  readonly eventIds: readonly string[];
  readonly flows: readonly AnalyticsEventFlowContribution[];
  readonly evidenceLevel: 'model_inferred';
}

export type AnalyticsEventCorrespondenceAmbiguityReason =
  'non-unique-correspondence' | 'missing-site' | 'multiple-sites-at-position' | 'identity-mismatch';

export type AnalyticsEventNameCollisionDiagnostic =
  | {
      readonly code: 'incomplete-inputs';
      readonly side: 'before' | 'after';
      readonly evidenceLevel: 'model_inferred';
    }
  | {
      readonly code: 'dynamic-event-name';
      readonly side: 'before' | 'after';
      readonly eventId: string;
      readonly namespace: string;
      readonly path: string;
      readonly line: number;
      readonly evidenceLevel: 'model_inferred';
    }
  | {
      readonly code: 'ambiguous-site-correspondence';
      readonly reason: AnalyticsEventCorrespondenceAmbiguityReason;
      readonly before: AnalyticsEventSourcePosition;
      readonly after: AnalyticsEventSourcePosition;
      readonly evidenceLevel: 'model_inferred';
    };

export interface AnalyticsEventNameCollisionResult {
  readonly validatorVersion: typeof ANALYTICS_EVENT_NAME_COLLISION_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly collisions: readonly AnalyticsEventNameCollision[];
  readonly diagnostics: readonly AnalyticsEventNameCollisionDiagnostic[];
}

const LIMIT_EMISSIONS = 1_000;
const LIMIT_CORRESPONDENCES = 1_000;
const LIMIT_PATH_LENGTH = 512;
const LIMIT_LINE = 1_000_000;
const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_.-]{0,127}$/;
const DRIVE_PREFIX = /^[A-Za-z]:/;

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function positionKey(pos: AnalyticsEventSourcePosition): string {
  return `${pos.path}\0${pos.line}`;
}

function comparePositions(
  a: AnalyticsEventSourcePosition,
  b: AnalyticsEventSourcePosition,
): number {
  return compareStrings(a.path, b.path) || a.line - b.line;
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
    if (code < 0x20 || code === 0x7f) throw new Error('invalid call-site path');
  }
  if (value.split('/').some((part) => part.length === 0 || part === '.' || part === '..')) {
    throw new Error('invalid call-site path');
  }
  return value;
}

function validatePosition(value: unknown): AnalyticsEventSourcePosition {
  if (!value || typeof value !== 'object') throw new Error('invalid source position');
  const candidate = value as { path?: unknown; line?: unknown };
  const path = validatePath(candidate.path);
  if (
    typeof candidate.line !== 'number' ||
    !Number.isInteger(candidate.line) ||
    candidate.line < 1 ||
    candidate.line > LIMIT_LINE
  ) {
    throw new Error('invalid call-site line');
  }
  return { path, line: candidate.line };
}

function validateInventory(inventory: AnalyticsEventSiteInventory): {
  complete: boolean;
  emissions: AnalyticsEventEmissionSite[];
} {
  if (
    !inventory ||
    typeof inventory !== 'object' ||
    typeof inventory.complete !== 'boolean' ||
    !Array.isArray(inventory.emissions)
  ) {
    throw new Error('invalid inventory');
  }
  if (inventory.emissions.length > LIMIT_EMISSIONS) {
    throw new Error('invalid or oversized input');
  }
  const seenSites = new Set<string>();
  const emissions: AnalyticsEventEmissionSite[] = [];
  for (const item of inventory.emissions) {
    if (
      !item ||
      typeof item !== 'object' ||
      typeof item.eventId !== 'string' ||
      !IDENTIFIER.test(item.eventId) ||
      typeof item.namespace !== 'string' ||
      !IDENTIFIER.test(item.namespace) ||
      typeof item.dynamicName !== 'boolean'
    ) {
      throw new Error('invalid event emission site');
    }
    if (item.dynamicName) {
      if (item.eventName !== null) throw new Error('invalid dynamic event name');
    } else if (typeof item.eventName !== 'string' || !IDENTIFIER.test(item.eventName)) {
      throw new Error('invalid event name');
    }
    const pos = validatePosition(item);
    const siteKey = `${item.namespace}\0${item.eventId}\0${pos.path}\0${pos.line}`;
    if (seenSites.has(siteKey)) throw new Error('duplicate event emission site');
    seenSites.add(siteKey);
    emissions.push({
      eventId: item.eventId,
      namespace: item.namespace,
      eventName: item.dynamicName ? null : item.eventName,
      dynamicName: item.dynamicName,
      path: pos.path,
      line: pos.line,
    });
  }
  return { complete: inventory.complete, emissions };
}

function validateCorrespondences(
  value: readonly AnalyticsEventSiteCorrespondence[],
): AnalyticsEventSiteCorrespondence[] {
  if (!Array.isArray(value)) throw new Error('invalid site correspondences');
  if (value.length > LIMIT_CORRESPONDENCES) {
    throw new Error('invalid or oversized input');
  }
  const seen = new Set<string>();
  const correspondences: AnalyticsEventSiteCorrespondence[] = [];
  for (const item of value) {
    if (!item || typeof item !== 'object') throw new Error('invalid site correspondence');
    const before = validatePosition(item.before);
    const after = validatePosition(item.after);
    const key = `${positionKey(before)}\0${positionKey(after)}`;
    if (seen.has(key)) throw new Error('duplicate site correspondence');
    seen.add(key);
    correspondences.push({ before, after });
  }
  return correspondences;
}

function indexByPosition(
  emissions: readonly AnalyticsEventEmissionSite[],
): Map<string, AnalyticsEventEmissionSite[]> {
  const index = new Map<string, AnalyticsEventEmissionSite[]>();
  for (const site of emissions) {
    const key = positionKey(site);
    const bucket = index.get(key) ?? [];
    bucket.push(site);
    index.set(key, bucket);
  }
  return index;
}

function compareFlowContributions(
  a: AnalyticsEventFlowContribution,
  b: AnalyticsEventFlowContribution,
): number {
  return (
    compareStrings(a.eventId, b.eventId) ||
    compareStrings(a.beforeEventName, b.beforeEventName) ||
    comparePositions(a.before, b.before) ||
    comparePositions(a.after, b.after)
  );
}

function compareDiagnostics(
  a: AnalyticsEventNameCollisionDiagnostic,
  b: AnalyticsEventNameCollisionDiagnostic,
): number {
  const byCode = compareStrings(a.code, b.code);
  if (byCode !== 0) return byCode;
  if (a.code === 'incomplete-inputs' && b.code === 'incomplete-inputs') {
    return compareStrings(a.side, b.side);
  }
  if (a.code === 'dynamic-event-name' && b.code === 'dynamic-event-name') {
    return (
      compareStrings(a.side, b.side) ||
      compareStrings(a.namespace, b.namespace) ||
      compareStrings(a.eventId, b.eventId) ||
      compareStrings(a.path, b.path) ||
      a.line - b.line
    );
  }
  if (a.code === 'ambiguous-site-correspondence' && b.code === 'ambiguous-site-correspondence') {
    return (
      compareStrings(a.reason, b.reason) ||
      comparePositions(a.before, b.before) ||
      comparePositions(a.after, b.after)
    );
  }
  return 0;
}

/**
 * Compares before and after event inventories using caller-supplied stable event identities
 * and explicit site correspondences. Output is deterministic and model_inferred.
 */
export function compareAnalyticsEventNameCollisions(
  input: AnalyticsEventNameCollisionInput,
): AnalyticsEventNameCollisionResult {
  if (!input || typeof input !== 'object') throw new Error('invalid input');
  const before = validateInventory(input.before);
  const after = validateInventory(input.after);
  const correspondences = validateCorrespondences(input.siteCorrespondences);

  const diagnostics: AnalyticsEventNameCollisionDiagnostic[] = [];
  let inconclusive = false;

  if (!before.complete) {
    inconclusive = true;
    diagnostics.push({
      code: 'incomplete-inputs',
      side: 'before',
      evidenceLevel: 'model_inferred',
    });
  }
  if (!after.complete) {
    inconclusive = true;
    diagnostics.push({ code: 'incomplete-inputs', side: 'after', evidenceLevel: 'model_inferred' });
  }

  for (const site of before.emissions) {
    if (site.dynamicName) {
      inconclusive = true;
      diagnostics.push({
        code: 'dynamic-event-name',
        side: 'before',
        eventId: site.eventId,
        namespace: site.namespace,
        path: site.path,
        line: site.line,
        evidenceLevel: 'model_inferred',
      });
    }
  }
  for (const site of after.emissions) {
    if (site.dynamicName) {
      inconclusive = true;
      diagnostics.push({
        code: 'dynamic-event-name',
        side: 'after',
        eventId: site.eventId,
        namespace: site.namespace,
        path: site.path,
        line: site.line,
        evidenceLevel: 'model_inferred',
      });
    }
  }

  const beforeByPos = indexByPosition(before.emissions);
  const afterByPos = indexByPosition(after.emissions);
  const beforeUsage = new Map<string, number>();
  const afterUsage = new Map<string, number>();
  for (const corr of correspondences) {
    const bKey = positionKey(corr.before);
    const aKey = positionKey(corr.after);
    beforeUsage.set(bKey, (beforeUsage.get(bKey) ?? 0) + 1);
    afterUsage.set(aKey, (afterUsage.get(aKey) ?? 0) + 1);
  }

  const byNamespaceAndEventName = new Map<
    string,
    {
      namespace: string;
      eventName: string;
      eventIds: Set<string>;
      flows: AnalyticsEventFlowContribution[];
    }
  >();

  for (const corr of correspondences) {
    const bKey = positionKey(corr.before);
    const aKey = positionKey(corr.after);
    if ((beforeUsage.get(bKey) ?? 0) > 1 || (afterUsage.get(aKey) ?? 0) > 1) {
      inconclusive = true;
      diagnostics.push({
        code: 'ambiguous-site-correspondence',
        reason: 'non-unique-correspondence',
        before: { ...corr.before },
        after: { ...corr.after },
        evidenceLevel: 'model_inferred',
      });
      continue;
    }

    const beforeMatches = beforeByPos.get(bKey) ?? [];
    const afterMatches = afterByPos.get(aKey) ?? [];
    if (beforeMatches.length === 0 || afterMatches.length === 0) {
      inconclusive = true;
      diagnostics.push({
        code: 'ambiguous-site-correspondence',
        reason: 'missing-site',
        before: { ...corr.before },
        after: { ...corr.after },
        evidenceLevel: 'model_inferred',
      });
      continue;
    }
    if (beforeMatches.length > 1 || afterMatches.length > 1) {
      inconclusive = true;
      diagnostics.push({
        code: 'ambiguous-site-correspondence',
        reason: 'multiple-sites-at-position',
        before: { ...corr.before },
        after: { ...corr.after },
        evidenceLevel: 'model_inferred',
      });
      continue;
    }

    const beforeSite = beforeMatches[0]!;
    const afterSite = afterMatches[0]!;
    if (beforeSite.namespace !== afterSite.namespace || beforeSite.eventId !== afterSite.eventId) {
      inconclusive = true;
      diagnostics.push({
        code: 'ambiguous-site-correspondence',
        reason: 'identity-mismatch',
        before: { ...corr.before },
        after: { ...corr.after },
        evidenceLevel: 'model_inferred',
      });
      continue;
    }

    if (beforeSite.dynamicName || afterSite.dynamicName) continue;
    const beforeEventName = beforeSite.eventName!;
    const afterEventName = afterSite.eventName!;
    const groupKey = `${afterSite.namespace}\0${afterEventName}`;
    const group = byNamespaceAndEventName.get(groupKey) ?? {
      namespace: afterSite.namespace,
      eventName: afterEventName,
      eventIds: new Set<string>(),
      flows: [],
    };
    group.eventIds.add(afterSite.eventId);
    group.flows.push({
      eventId: afterSite.eventId,
      beforeEventName,
      before: { path: beforeSite.path, line: beforeSite.line },
      after: { path: afterSite.path, line: afterSite.line },
    });
    byNamespaceAndEventName.set(groupKey, group);
  }

  const collisions: AnalyticsEventNameCollision[] = [];
  for (const group of byNamespaceAndEventName.values()) {
    if (group.eventIds.size < 2) continue;
    collisions.push({
      namespace: group.namespace,
      eventName: group.eventName,
      eventIds: [...group.eventIds].sort(compareStrings),
      flows: [...group.flows].sort(compareFlowContributions),
      evidenceLevel: 'model_inferred',
    });
  }

  collisions.sort(
    (a, b) =>
      compareStrings(a.namespace, b.namespace) ||
      compareStrings(a.eventName, b.eventName) ||
      compareStrings(a.eventIds.join('\0'), b.eventIds.join('\0')),
  );
  diagnostics.sort(compareDiagnostics);

  return {
    validatorVersion: ANALYTICS_EVENT_NAME_COLLISION_VERSION,
    status: inconclusive ? 'inconclusive' : 'complete',
    evidenceLevel: 'model_inferred',
    collisions,
    diagnostics,
  };
}
