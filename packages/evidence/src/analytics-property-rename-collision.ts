/** Offline comparison of explicit analytics property migrations and caller inventories. */
export const ANALYTICS_PROPERTY_RENAME_COLLISION_VERSION = '1.0.0';

export interface AnalyticsPropertyMapping {
  readonly event: string;
  readonly sourceProperty: string;
  readonly destinationProperty: string;
}

export interface AnalyticsPropertyEmissionInventory {
  readonly event: string;
  readonly path: string;
  readonly line: number;
  readonly properties: readonly string[];
}

export interface AnalyticsPropertyRenameCollisionInput {
  readonly mappings: readonly AnalyticsPropertyMapping[];
  readonly emissions: readonly AnalyticsPropertyEmissionInventory[];
  /** True only when the caller considers both the mapping and emission inventories complete. */
  readonly complete: boolean;
}

export type AnalyticsPropertyRenameCollisionDiagnostic =
  | {
      readonly code: 'incomplete-inputs';
      readonly evidenceLevel: 'model_inferred';
    }
  | {
      readonly code: 'missing-mapping';
      readonly event: string;
      readonly sourceProperty: string;
      readonly path: string;
      readonly line: number;
      readonly evidenceLevel: 'model_inferred';
    }
  | {
      readonly code: 'conflicting-mapping';
      readonly event: string;
      readonly sourceProperty: string;
      readonly evidenceLevel: 'model_inferred';
    };

export interface AnalyticsPropertyRenameCollision {
  readonly event: string;
  readonly sourceProperties: readonly string[];
  readonly destinationProperty: string;
  readonly path: string;
  readonly line: number;
  readonly evidenceLevel: 'model_inferred';
}

export interface AnalyticsPropertyRenameCollisionResult {
  readonly validatorVersion: typeof ANALYTICS_PROPERTY_RENAME_COLLISION_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly collisions: readonly AnalyticsPropertyRenameCollision[];
  readonly diagnostics: readonly AnalyticsPropertyRenameCollisionDiagnostic[];
}

const LIMIT_MAPPINGS = 10_000;
const LIMIT_EMISSIONS = 1_000;
const LIMIT_PROPERTIES = 10_000;
const LIMIT_PATH_LENGTH = 512;
const LIMIT_LINE = 1_000_000;
const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_.-]{0,127}$/;
const DRIVE_PREFIX = /^[A-Za-z]:/;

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
    if (code < 0x20 || code === 0x7f) throw new Error('invalid call-site path');
  }
  if (value.split('/').some((part) => part.length === 0 || part === '.' || part === '..')) {
    throw new Error('invalid call-site path');
  }
  return value;
}

function validateInput(input: AnalyticsPropertyRenameCollisionInput): {
  mappings: readonly AnalyticsPropertyMapping[];
  emissions: readonly AnalyticsPropertyEmissionInventory[];
} {
  if (!input || typeof input !== 'object' || typeof input.complete !== 'boolean') {
    throw new Error('invalid input');
  }
  if (!Array.isArray(input.mappings) || !Array.isArray(input.emissions)) {
    throw new Error('invalid inventories');
  }
  if (input.mappings.length > LIMIT_MAPPINGS || input.emissions.length > LIMIT_EMISSIONS) {
    throw new Error('invalid or oversized input');
  }
  const seenMappings = new Set<string>();
  const mappings: AnalyticsPropertyMapping[] = [];
  for (const item of input.mappings) {
    if (
      !item ||
      typeof item !== 'object' ||
      typeof item.event !== 'string' ||
      !IDENTIFIER.test(item.event) ||
      typeof item.sourceProperty !== 'string' ||
      !IDENTIFIER.test(item.sourceProperty) ||
      typeof item.destinationProperty !== 'string' ||
      !IDENTIFIER.test(item.destinationProperty)
    ) {
      throw new Error('invalid property mapping');
    }
    const key = `${item.event}\0${item.sourceProperty}\0${item.destinationProperty}`;
    if (seenMappings.has(key)) throw new Error('duplicate property mapping');
    seenMappings.add(key);
    mappings.push({ ...item });
  }
  const seenSites = new Set<string>();
  const emissions: AnalyticsPropertyEmissionInventory[] = [];
  let propertyCount = 0;
  for (const item of input.emissions) {
    if (
      !item ||
      typeof item !== 'object' ||
      typeof item.event !== 'string' ||
      !IDENTIFIER.test(item.event) ||
      !Array.isArray(item.properties)
    ) {
      throw new Error('invalid event emission');
    }
    const path = validatePath(item.path);
    if (!Number.isInteger(item.line) || item.line < 1 || item.line > LIMIT_LINE) {
      throw new Error('invalid call-site line');
    }
    const siteKey = `${item.event}\0${path}\0${item.line}`;
    if (seenSites.has(siteKey)) throw new Error('duplicate event emission');
    seenSites.add(siteKey);
    const properties = new Set<string>();
    for (const property of item.properties) {
      if (++propertyCount > LIMIT_PROPERTIES) throw new Error('invalid or oversized input');
      if (typeof property !== 'string' || !IDENTIFIER.test(property)) {
        throw new Error('invalid emitted property');
      }
      if (properties.has(property)) throw new Error('duplicate emitted property');
      properties.add(property);
    }
    emissions.push({ ...item, path, properties: [...properties] });
  }
  return { mappings, emissions };
}

/** Compares explicit mappings against per-event call sites; output is deterministic and model_inferred. */
export function compareAnalyticsPropertyRenameCollisions(
  input: AnalyticsPropertyRenameCollisionInput,
): AnalyticsPropertyRenameCollisionResult {
  const normalized = validateInput(input);
  const mappingTargets = new Map<string, Set<string>>();
  for (const item of normalized.mappings) {
    const key = `${item.event}\0${item.sourceProperty}`;
    const targets = mappingTargets.get(key) ?? new Set<string>();
    targets.add(item.destinationProperty);
    mappingTargets.set(key, targets);
  }

  const diagnostics: AnalyticsPropertyRenameCollisionDiagnostic[] = [];
  let inconclusive = !input.complete;
  if (!input.complete) {
    diagnostics.push({ code: 'incomplete-inputs', evidenceLevel: 'model_inferred' });
  }
  const validTarget = new Map<string, string>();
  for (const [key, targets] of mappingTargets) {
    if (targets.size > 1) {
      inconclusive = true;
      const [event, sourceProperty] = key.split('\0');
      diagnostics.push({
        code: 'conflicting-mapping',
        event: event!,
        sourceProperty: sourceProperty!,
        evidenceLevel: 'model_inferred',
      });
    } else {
      validTarget.set(key, [...targets][0]!);
    }
  }

  const collisionCandidates = new Map<string, AnalyticsPropertyRenameCollision>();
  const sortedEmissions = [...normalized.emissions].sort(
    (a, b) => compareStrings(a.event, b.event) || compareStrings(a.path, b.path) || a.line - b.line,
  );
  for (const emission of sortedEmissions) {
    const byDestination = new Map<string, string[]>();
    for (const sourceProperty of emission.properties) {
      const key = `${emission.event}\0${sourceProperty}`;
      const destinationProperty = validTarget.get(key);
      if (!destinationProperty) {
        inconclusive = true;
        if (!mappingTargets.has(key)) {
          diagnostics.push({
            code: 'missing-mapping',
            event: emission.event,
            sourceProperty,
            path: emission.path,
            line: emission.line,
            evidenceLevel: 'model_inferred',
          });
        }
        continue;
      }
      const sources = byDestination.get(destinationProperty) ?? [];
      sources.push(sourceProperty);
      byDestination.set(destinationProperty, sources);
    }
    for (const [destinationProperty, sources] of byDestination) {
      if (sources.length < 2) continue;
      const sourceProperties = sources.sort(compareStrings);
      const candidate: AnalyticsPropertyRenameCollision = {
        event: emission.event,
        sourceProperties,
        destinationProperty,
        path: emission.path,
        line: emission.line,
        evidenceLevel: 'model_inferred',
      };
      const key = `${emission.event}\0${destinationProperty}\0${sourceProperties.join('\0')}`;
      if (!collisionCandidates.has(key)) collisionCandidates.set(key, candidate);
    }
  }
  const collisions = [...collisionCandidates.values()].sort(
    (a, b) =>
      compareStrings(a.event, b.event) ||
      compareStrings(a.destinationProperty, b.destinationProperty) ||
      compareStrings(a.sourceProperties.join('\0'), b.sourceProperties.join('\0')) ||
      compareStrings(a.path, b.path) ||
      a.line - b.line,
  );
  diagnostics.sort(
    (a, b) =>
      compareStrings(a.code, b.code) ||
      compareStrings('event' in a ? a.event : '', 'event' in b ? b.event : '') ||
      compareStrings(
        'sourceProperty' in a ? a.sourceProperty : '',
        'sourceProperty' in b ? b.sourceProperty : '',
      ) ||
      compareStrings('path' in a ? a.path : '', 'path' in b ? b.path : '') ||
      ('line' in a ? a.line : 0) - ('line' in b ? b.line : 0),
  );
  return {
    validatorVersion: ANALYTICS_PROPERTY_RENAME_COLLISION_VERSION,
    status: inconclusive ? 'inconclusive' : 'complete',
    evidenceLevel: 'model_inferred',
    collisions,
    diagnostics,
  };
}
