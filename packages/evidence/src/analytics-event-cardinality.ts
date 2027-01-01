/** Offline comparison of scalar versus repeated property shapes for matched analytics events. */
export const ANALYTICS_EVENT_CARDINALITY_VERSION = '1.0.0';

export type AnalyticsPropertyCardinality = 'scalar' | 'array' | 'unknown';

export interface AnalyticsSourceLocation {
  readonly file: string;
  readonly line: number;
}

export interface AnalyticsCardinalityPropertyDeclaration {
  readonly path: string;
  readonly cardinality: AnalyticsPropertyCardinality;
  readonly itemType?: string;
  readonly required: boolean;
  readonly location: AnalyticsSourceLocation;
}

export interface AnalyticsCardinalityEventDeclaration {
  readonly name: string;
  readonly properties: readonly AnalyticsCardinalityPropertyDeclaration[];
}

export interface AnalyticsCardinalityEventInventory {
  readonly complete: boolean;
  readonly events: readonly AnalyticsCardinalityEventDeclaration[];
}

export interface AnalyticsEventCardinalityInput {
  readonly before: AnalyticsCardinalityEventInventory;
  readonly after: AnalyticsCardinalityEventInventory;
}

export type AnalyticsEventCardinalityDiagnostic =
  | {
      readonly code: 'scalar-became-array';
      readonly event: string;
      readonly path: string;
      readonly beforeLocation: AnalyticsSourceLocation;
      readonly afterLocation: AnalyticsSourceLocation;
      readonly evidenceLevel: 'model_inferred';
    }
  | {
      readonly code: 'array-became-scalar';
      readonly event: string;
      readonly path: string;
      readonly beforeLocation: AnalyticsSourceLocation;
      readonly afterLocation: AnalyticsSourceLocation;
      readonly evidenceLevel: 'model_inferred';
    }
  | {
      readonly code: 'incompatible-array-item-type';
      readonly event: string;
      readonly path: string;
      readonly beforeItemType: string;
      readonly afterItemType: string;
      readonly beforeLocation: AnalyticsSourceLocation;
      readonly afterLocation: AnalyticsSourceLocation;
      readonly evidenceLevel: 'model_inferred';
    }
  | {
      readonly code: 'unknown-shape-metadata';
      readonly event: string;
      readonly path: string;
      readonly reason: 'unknown-cardinality' | 'unknown-item-type';
      readonly beforeLocation: AnalyticsSourceLocation;
      readonly afterLocation: AnalyticsSourceLocation;
      readonly evidenceLevel: 'model_inferred';
    }
  | {
      readonly code: 'inconclusive';
      readonly reason: 'incomplete-inventory';
      readonly evidenceLevel: 'model_inferred';
    };

export interface AnalyticsEventCardinalityResult {
  readonly validatorVersion: typeof ANALYTICS_EVENT_CARDINALITY_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly AnalyticsEventCardinalityDiagnostic[];
}

const LIMIT_EVENTS = 1_000;
const LIMIT_PROPERTIES = 10_000;
const LIMIT_PATH_SEGMENTS = 16;
const LIMIT_PROPERTY_PATH_LENGTH = 256;
const LIMIT_FILE_LENGTH = 512;
const LIMIT_LINE = 1_000_000;

const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_.-]{0,127}$/;
const PATH_SEGMENT = /^[A-Za-z_][A-Za-z0-9_-]{0,63}$/;
const ITEM_TYPE = /^[A-Za-z_][A-Za-z0-9_.<>|&,[\] ]{0,127}$/;
const DRIVE_PREFIX = /^[A-Za-z]:/;
const VALID_CARDINALITIES = new Set<string>(['scalar', 'array', 'unknown']);

interface NormalizedProperty {
  readonly cardinality: AnalyticsPropertyCardinality;
  readonly itemType: string | undefined;
  readonly required: boolean;
  readonly location: AnalyticsSourceLocation;
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function validatePropertyPath(value: unknown): string {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > LIMIT_PROPERTY_PATH_LENGTH
  ) {
    throw new Error('invalid property path');
  }
  const segments = value.split('.');
  if (segments.length > LIMIT_PATH_SEGMENTS) {
    throw new Error('invalid or oversized input');
  }
  for (const segment of segments) {
    if (!PATH_SEGMENT.test(segment)) {
      throw new Error('invalid property path');
    }
  }
  return value;
}

function validateSourceLocation(value: unknown): AnalyticsSourceLocation {
  if (!value || typeof value !== 'object') {
    throw new Error('invalid source location');
  }
  const candidate = value as Record<string, unknown>;
  const file = candidate['file'];
  const line = candidate['line'];
  if (typeof file !== 'string' || file.length === 0 || file.length > LIMIT_FILE_LENGTH) {
    throw new Error('invalid source location');
  }
  if (
    file.trim().length === 0 ||
    file.startsWith('/') ||
    file.includes('\\') ||
    DRIVE_PREFIX.test(file)
  ) {
    throw new Error('invalid source location');
  }
  for (let i = 0; i < file.length; i += 1) {
    const code = file.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) {
      throw new Error('invalid source location');
    }
  }
  const segments = file.split('/');
  for (const segment of segments) {
    if (segment.length === 0 || segment === '.' || segment === '..') {
      throw new Error('invalid source location');
    }
  }
  if (typeof line !== 'number' || !Number.isInteger(line) || line < 1 || line > LIMIT_LINE) {
    throw new Error('invalid source location');
  }
  return { file, line };
}

function normalizeItemType(
  value: unknown,
  cardinality: AnalyticsPropertyCardinality,
): string | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (cardinality === 'scalar') {
    throw new Error('invalid property declaration');
  }
  if (typeof value !== 'string' || value.trim().length === 0 || !ITEM_TYPE.test(value)) {
    throw new Error('invalid item type');
  }
  return value;
}

function normalizeInventory(
  value: AnalyticsCardinalityEventInventory,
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
      propertyCount += 1;
      if (propertyCount > LIMIT_PROPERTIES) {
        throw new Error('invalid or oversized input');
      }
      if (
        !property ||
        typeof property !== 'object' ||
        typeof property.required !== 'boolean' ||
        typeof property.cardinality !== 'string' ||
        !VALID_CARDINALITIES.has(property.cardinality)
      ) {
        throw new Error('invalid property declaration');
      }
      const path = validatePropertyPath(property.path);
      if (properties.has(path)) {
        throw new Error('duplicate property declaration');
      }
      const cardinality = property.cardinality as AnalyticsPropertyCardinality;
      const itemType = normalizeItemType(property.itemType, cardinality);
      const location = validateSourceLocation(property.location);
      properties.set(path, {
        cardinality,
        itemType,
        required: property.required,
        location,
      });
    }
    events.set(event.name, properties);
  }
  return events;
}

function isKnownItemType(value: string | undefined): value is string {
  return value !== undefined && value !== 'unknown';
}

/**
 * Compares scalar versus repeated property shapes for matched analytics events.
 * Inspects caller-normalized declaration metadata only; never inspects payload values.
 */
export function compareAnalyticsEventCardinality(
  input: AnalyticsEventCardinalityInput,
): AnalyticsEventCardinalityResult {
  if (!input || typeof input !== 'object') {
    throw new Error('invalid input');
  }
  // Validate both sides even when one is incomplete so malformed inputs fail consistently.
  const before = normalizeInventory(input.before);
  const after = normalizeInventory(input.after);
  if (!input.before.complete || !input.after.complete) {
    return {
      validatorVersion: ANALYTICS_EVENT_CARDINALITY_VERSION,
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

  const diagnostics: AnalyticsEventCardinalityDiagnostic[] = [];
  let hasUnknownMetadata = false;

  const matchedEvents = [...before.keys()].filter((event) => after.has(event)).sort(compareStrings);

  for (const event of matchedEvents) {
    const beforeProperties = before.get(event)!;
    const afterProperties = after.get(event)!;
    const matchedPaths = [...beforeProperties.keys()]
      .filter((path) => afterProperties.has(path))
      .sort(compareStrings);

    for (const path of matchedPaths) {
      const previous = beforeProperties.get(path)!;
      const current = afterProperties.get(path)!;
      const beforeLocation = { file: previous.location.file, line: previous.location.line };
      const afterLocation = { file: current.location.file, line: current.location.line };

      if (previous.cardinality === 'unknown' || current.cardinality === 'unknown') {
        hasUnknownMetadata = true;
        diagnostics.push({
          code: 'unknown-shape-metadata',
          event,
          path,
          reason: 'unknown-cardinality',
          beforeLocation,
          afterLocation,
          evidenceLevel: 'model_inferred',
        });
        continue;
      }

      if (previous.cardinality === 'scalar' && current.cardinality === 'array') {
        diagnostics.push({
          code: 'scalar-became-array',
          event,
          path,
          beforeLocation,
          afterLocation,
          evidenceLevel: 'model_inferred',
        });
        continue;
      }

      if (previous.cardinality === 'array' && current.cardinality === 'scalar') {
        diagnostics.push({
          code: 'array-became-scalar',
          event,
          path,
          beforeLocation,
          afterLocation,
          evidenceLevel: 'model_inferred',
        });
        continue;
      }

      if (previous.cardinality === 'array' && current.cardinality === 'array') {
        if (!isKnownItemType(previous.itemType) || !isKnownItemType(current.itemType)) {
          hasUnknownMetadata = true;
          diagnostics.push({
            code: 'unknown-shape-metadata',
            event,
            path,
            reason: 'unknown-item-type',
            beforeLocation,
            afterLocation,
            evidenceLevel: 'model_inferred',
          });
          continue;
        }
        if (previous.itemType !== current.itemType) {
          diagnostics.push({
            code: 'incompatible-array-item-type',
            event,
            path,
            beforeItemType: previous.itemType,
            afterItemType: current.itemType,
            beforeLocation,
            afterLocation,
            evidenceLevel: 'model_inferred',
          });
        }
      }
    }
  }

  return {
    validatorVersion: ANALYTICS_EVENT_CARDINALITY_VERSION,
    status: hasUnknownMetadata ? 'inconclusive' : 'complete',
    evidenceLevel: 'model_inferred',
    diagnostics,
  };
}
