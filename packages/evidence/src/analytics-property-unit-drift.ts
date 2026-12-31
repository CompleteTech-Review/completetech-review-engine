/** Offline comparison of explicit caller-normalized unit identities for retained numeric analytics properties. */
export const ANALYTICS_PROPERTY_UNIT_DRIFT_VERSION = '1.0.0';

export interface AnalyticsPropertySourceLocation {
  readonly path: string;
  readonly line: number;
}

export interface AnalyticsNumericPropertyUnitDeclaration {
  readonly name: string;
  readonly type: string;
  readonly unit?: string;
  readonly source: AnalyticsPropertySourceLocation;
}

export interface AnalyticsEventUnitDeclaration {
  readonly name: string;
  readonly properties: readonly AnalyticsNumericPropertyUnitDeclaration[];
}

export interface AnalyticsPropertyUnitInventory {
  readonly complete: boolean;
  readonly events: readonly AnalyticsEventUnitDeclaration[];
}

export interface AnalyticsPropertyUnitDriftInput {
  readonly before: AnalyticsPropertyUnitInventory;
  readonly after: AnalyticsPropertyUnitInventory;
}

export type AnalyticsPropertyUnitDriftDiagnostic =
  | {
      readonly code: 'changed-property-unit';
      readonly event: string;
      readonly property: string;
      readonly type: string;
      readonly beforeUnit: string;
      readonly afterUnit: string;
      readonly beforeSource: AnalyticsPropertySourceLocation;
      readonly afterSource: AnalyticsPropertySourceLocation;
      readonly evidenceLevel: 'model_inferred';
    }
  | {
      readonly code: 'removed-event';
      readonly event: string;
      readonly evidenceLevel: 'model_inferred';
    }
  | {
      readonly code: 'removed-property';
      readonly event: string;
      readonly property: string;
      readonly beforeSource: AnalyticsPropertySourceLocation;
      readonly evidenceLevel: 'model_inferred';
    }
  | {
      readonly code: 'unknown-unit';
      readonly event: string;
      readonly property: string;
      readonly type: string;
      readonly beforeUnit?: string;
      readonly afterUnit?: string;
      readonly beforeSource: AnalyticsPropertySourceLocation;
      readonly afterSource: AnalyticsPropertySourceLocation;
      readonly evidenceLevel: 'model_inferred';
    }
  | {
      readonly code: 'inconclusive';
      readonly reason: 'incomplete-inventory';
      readonly evidenceLevel: 'model_inferred';
    };

export interface AnalyticsPropertyUnitDriftResult {
  readonly validatorVersion: typeof ANALYTICS_PROPERTY_UNIT_DRIFT_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly AnalyticsPropertyUnitDriftDiagnostic[];
}

interface NormalizedProperty {
  readonly name: string;
  readonly type: string;
  readonly unit?: string;
  readonly source: AnalyticsPropertySourceLocation;
}

const LIMIT_EVENTS = 1_000;
const LIMIT_PROPERTIES = 10_000;
const LIMIT_PATH_LENGTH = 512;
const LIMIT_LINE = 1_000_000;
const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_.-]{0,127}$/;
const TYPE = /^[A-Za-z_][A-Za-z0-9_.<>|&,[\] ]{0,127}$/;
const UNIT = /^[A-Za-z%][A-Za-z0-9_./%-]{0,63}$/;
const DRIVE_PREFIX = /^[A-Za-z]:/;

const NUMERIC_TYPES = new Set([
  'bigint',
  'decimal',
  'double',
  'float',
  'float32',
  'float64',
  'int',
  'int32',
  'int64',
  'integer',
  'number',
]);

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function normalizeType(type: string): string {
  return type
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/\s*([|&<>,[\]])\s*/g, '$1');
}

function isNumericType(type: string): boolean {
  return NUMERIC_TYPES.has(normalizeType(type).toLowerCase());
}

function validateSource(value: unknown): AnalyticsPropertySourceLocation {
  if (!value || typeof value !== 'object') {
    throw new Error('invalid source location');
  }
  const source = value as { path?: unknown; line?: unknown };
  const path = source.path;
  if (typeof path !== 'string' || path.length === 0 || path.length > LIMIT_PATH_LENGTH) {
    throw new Error('invalid source path');
  }
  if (
    path.trim().length === 0 ||
    path.startsWith('/') ||
    path.includes('\\') ||
    DRIVE_PREFIX.test(path)
  ) {
    throw new Error('invalid source path');
  }
  for (let i = 0; i < path.length; i += 1) {
    const code = path.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) {
      throw new Error('invalid source path');
    }
  }
  for (const segment of path.split('/')) {
    if (segment.length === 0 || segment === '.' || segment === '..') {
      throw new Error('invalid source path');
    }
  }
  const line = source.line;
  if (typeof line !== 'number' || !Number.isInteger(line) || line < 1 || line > LIMIT_LINE) {
    throw new Error('invalid source line');
  }
  return { path, line };
}

function validateInventory(
  value: AnalyticsPropertyUnitInventory,
): Map<string, Map<string, NormalizedProperty>> {
  if (
    !value ||
    typeof value !== 'object' ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.events)
  ) {
    throw new Error('invalid inventory');
  }
  if (value.events.length > LIMIT_EVENTS) {
    throw new Error('invalid or oversized input');
  }
  const events = new Map<string, Map<string, NormalizedProperty>>();
  let propertyCount = 0;
  for (const event of value.events) {
    if (
      !event ||
      typeof event !== 'object' ||
      typeof event.name !== 'string' ||
      !IDENTIFIER.test(event.name) ||
      !Array.isArray(event.properties)
    ) {
      throw new Error('invalid event declaration');
    }
    if (events.has(event.name)) {
      throw new Error('duplicate event declaration');
    }
    const properties = new Map<string, NormalizedProperty>();
    for (const property of event.properties) {
      if (++propertyCount > LIMIT_PROPERTIES) {
        throw new Error('invalid or oversized input');
      }
      if (
        !property ||
        typeof property !== 'object' ||
        typeof property.name !== 'string' ||
        !IDENTIFIER.test(property.name) ||
        typeof property.type !== 'string' ||
        !TYPE.test(property.type)
      ) {
        throw new Error('invalid property declaration');
      }
      if (
        property.unit !== undefined &&
        (typeof property.unit !== 'string' || !UNIT.test(property.unit))
      ) {
        throw new Error('invalid property unit');
      }
      if (properties.has(property.name)) {
        throw new Error('duplicate property declaration');
      }
      const source = validateSource(property.source);
      // Copy only schema identity, explicit unit, and source location; never retain samples or payload values.
      properties.set(property.name, {
        name: property.name,
        type: normalizeType(property.type),
        ...(property.unit !== undefined ? { unit: property.unit } : {}),
        source,
      });
    }
    events.set(event.name, properties);
  }
  return events;
}

function diagnosticEvent(diagnostic: AnalyticsPropertyUnitDriftDiagnostic): string {
  return diagnostic.code === 'inconclusive' ? '' : diagnostic.event;
}

function diagnosticProperty(diagnostic: AnalyticsPropertyUnitDriftDiagnostic): string {
  return diagnostic.code === 'inconclusive' || diagnostic.code === 'removed-event'
    ? ''
    : diagnostic.property;
}

function diagnosticBeforePath(diagnostic: AnalyticsPropertyUnitDriftDiagnostic): string {
  return 'beforeSource' in diagnostic ? diagnostic.beforeSource.path : '';
}

function diagnosticBeforeLine(diagnostic: AnalyticsPropertyUnitDriftDiagnostic): number {
  return 'beforeSource' in diagnostic ? diagnostic.beforeSource.line : 0;
}

function diagnosticAfterPath(diagnostic: AnalyticsPropertyUnitDriftDiagnostic): string {
  return 'afterSource' in diagnostic ? diagnostic.afterSource.path : '';
}

function diagnosticAfterLine(diagnostic: AnalyticsPropertyUnitDriftDiagnostic): number {
  return 'afterSource' in diagnostic ? diagnostic.afterSource.line : 0;
}

function compareDiagnostics(
  a: AnalyticsPropertyUnitDriftDiagnostic,
  b: AnalyticsPropertyUnitDriftDiagnostic,
): number {
  const byCode = compareStrings(a.code, b.code);
  if (byCode !== 0) return byCode;
  const byEvent = compareStrings(diagnosticEvent(a), diagnosticEvent(b));
  if (byEvent !== 0) return byEvent;
  const byProperty = compareStrings(diagnosticProperty(a), diagnosticProperty(b));
  if (byProperty !== 0) return byProperty;
  const byBeforePath = compareStrings(diagnosticBeforePath(a), diagnosticBeforePath(b));
  if (byBeforePath !== 0) return byBeforePath;
  const byBeforeLine = diagnosticBeforeLine(a) - diagnosticBeforeLine(b);
  if (byBeforeLine !== 0) return byBeforeLine;
  const byAfterPath = compareStrings(diagnosticAfterPath(a), diagnosticAfterPath(b));
  if (byAfterPath !== 0) return byAfterPath;
  return diagnosticAfterLine(a) - diagnosticAfterLine(b);
}

/**
 * Compares explicit caller-normalized unit identities for retained numeric properties
 * at exact (event, property) identity. Never guesses units from names or converts values.
 */
export function compareAnalyticsPropertyUnits(
  input: AnalyticsPropertyUnitDriftInput,
): AnalyticsPropertyUnitDriftResult {
  if (!input || typeof input !== 'object') {
    throw new Error('invalid input');
  }
  // Validate both inventories even when either is incomplete, so malformed reports fail consistently.
  const before = validateInventory(input.before);
  const after = validateInventory(input.after);
  if (!input.before.complete || !input.after.complete) {
    return {
      validatorVersion: ANALYTICS_PROPERTY_UNIT_DRIFT_VERSION,
      status: 'inconclusive',
      evidenceLevel: 'model_inferred',
      diagnostics: [
        {
          code: 'inconclusive',
          reason: 'incomplete-inventory',
          evidenceLevel: 'model_inferred',
        },
      ],
    };
  }

  const diagnostics: AnalyticsPropertyUnitDriftDiagnostic[] = [];
  let hasUnknownUnit = false;

  for (const [event, oldProperties] of [...before].sort(([a], [b]) => compareStrings(a, b))) {
    const newProperties = after.get(event);
    if (!newProperties) {
      diagnostics.push({
        code: 'removed-event',
        event,
        evidenceLevel: 'model_inferred',
      });
      continue;
    }

    for (const [propertyName, previous] of [...oldProperties].sort(([a], [b]) =>
      compareStrings(a, b),
    )) {
      const current = newProperties.get(propertyName);
      if (!current) {
        diagnostics.push({
          code: 'removed-property',
          event,
          property: propertyName,
          beforeSource: previous.source,
          evidenceLevel: 'model_inferred',
        });
        continue;
      }

      if (!isNumericType(previous.type) || previous.type !== current.type) {
        continue;
      }

      if (previous.unit === undefined || current.unit === undefined) {
        hasUnknownUnit = true;
        diagnostics.push({
          code: 'unknown-unit',
          event,
          property: propertyName,
          type: previous.type,
          ...(previous.unit !== undefined ? { beforeUnit: previous.unit } : {}),
          ...(current.unit !== undefined ? { afterUnit: current.unit } : {}),
          beforeSource: previous.source,
          afterSource: current.source,
          evidenceLevel: 'model_inferred',
        });
        continue;
      }

      if (previous.unit !== current.unit) {
        diagnostics.push({
          code: 'changed-property-unit',
          event,
          property: propertyName,
          type: previous.type,
          beforeUnit: previous.unit,
          afterUnit: current.unit,
          beforeSource: previous.source,
          afterSource: current.source,
          evidenceLevel: 'model_inferred',
        });
      }
    }
  }

  diagnostics.sort(compareDiagnostics);
  return {
    validatorVersion: ANALYTICS_PROPERTY_UNIT_DRIFT_VERSION,
    status: hasUnknownUnit ? 'inconclusive' : 'complete',
    evidenceLevel: 'model_inferred',
    diagnostics,
  };
}
