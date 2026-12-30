import type {
  AnalyticsEventInventory,
  AnalyticsPropertyDeclaration,
} from './analytics-event-delta.js';

/** Offline check of caller-normalized analytics event emissions against one schema revision. */
export const ANALYTICS_EVENT_EMISSIONS_VERSION = '1.0.0';

export interface AnalyticsEmissionProperty {
  readonly name: string;
  readonly type: string;
}

export interface AnalyticsEventEmission {
  readonly event: string;
  readonly path: string;
  readonly line: number;
  readonly properties: readonly AnalyticsEmissionProperty[];
  readonly hasDynamicProperties: boolean;
}

export interface AnalyticsEventEmissionsInput {
  readonly schema: AnalyticsEventInventory;
  readonly emissions: readonly AnalyticsEventEmission[];
}

export type AnalyticsEventEmissionDiagnostic =
  | {
      readonly code: 'undeclared-event';
      readonly event: string;
      readonly path: string;
      readonly line: number;
      readonly evidenceLevel: 'model_inferred';
    }
  | {
      readonly code: 'missing-required-property';
      readonly event: string;
      readonly property: string;
      readonly path: string;
      readonly line: number;
      readonly evidenceLevel: 'model_inferred';
    }
  | {
      readonly code: 'incompatible-property-type';
      readonly event: string;
      readonly property: string;
      readonly expectedType: string;
      readonly actualType: string;
      readonly path: string;
      readonly line: number;
      readonly evidenceLevel: 'model_inferred';
    }
  | {
      readonly code: 'inconclusive';
      readonly reason: 'incomplete-schema' | 'dynamic-properties';
      readonly event?: string;
      readonly property?: string;
      readonly path?: string;
      readonly line?: number;
      readonly evidenceLevel: 'model_inferred';
    };

export interface AnalyticsEventEmissionsResult {
  readonly validatorVersion: typeof ANALYTICS_EVENT_EMISSIONS_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly AnalyticsEventEmissionDiagnostic[];
}

const LIMIT_EVENTS = 1_000;
const LIMIT_EMISSIONS = 1_000;
const LIMIT_PROPERTIES = 10_000;
const LIMIT_PATH_LENGTH = 512;
const LIMIT_LINE = 1_000_000;
const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_.-]{0,127}$/;
const TYPE = /^[A-Za-z_][A-Za-z0-9_.<>|&,[\] ]{0,127}$/;
const DRIVE_PREFIX = /^[A-Za-z]:/;

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function validatePath(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > LIMIT_PATH_LENGTH) {
    throw new Error('invalid call-site path');
  }
  if (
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
  const segments = value.split('/');
  for (const segment of segments) {
    if (segment.length === 0 || segment === '.' || segment === '..') {
      throw new Error('invalid call-site path');
    }
  }
  return value;
}

function validateSchema(
  value: AnalyticsEventInventory,
): Map<string, Map<string, AnalyticsPropertyDeclaration>> {
  if (
    !value ||
    typeof value !== 'object' ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.events)
  ) {
    throw new Error('invalid inventory');
  }
  if (value.events.length > LIMIT_EVENTS) throw new Error('invalid or oversized input');
  const events = new Map<string, Map<string, AnalyticsPropertyDeclaration>>();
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
    if (events.has(event.name)) throw new Error('duplicate event declaration');
    const properties = new Map<string, AnalyticsPropertyDeclaration>();
    for (const property of event.properties) {
      if (++propertyCount > LIMIT_PROPERTIES) throw new Error('invalid or oversized input');
      if (
        !property ||
        typeof property !== 'object' ||
        typeof property.name !== 'string' ||
        !IDENTIFIER.test(property.name) ||
        typeof property.type !== 'string' ||
        !TYPE.test(property.type) ||
        typeof property.required !== 'boolean'
      ) {
        throw new Error('invalid property declaration');
      }
      if (properties.has(property.name)) throw new Error('duplicate property declaration');
      properties.set(property.name, {
        name: property.name,
        type: property.type,
        required: property.required,
      });
    }
    events.set(event.name, properties);
  }
  return events;
}

interface NormalizedEmission {
  readonly event: string;
  readonly path: string;
  readonly line: number;
  readonly properties: Map<string, string>;
  readonly hasDynamicProperties: boolean;
}

function validateEmissions(value: readonly AnalyticsEventEmission[]): NormalizedEmission[] {
  if (!Array.isArray(value)) throw new Error('invalid emissions');
  if (value.length > LIMIT_EMISSIONS) throw new Error('invalid or oversized input');
  const seenCallSites = new Set<string>();
  const normalized: NormalizedEmission[] = [];
  let propertyCount = 0;
  for (const item of value) {
    if (
      !item ||
      typeof item !== 'object' ||
      typeof item.event !== 'string' ||
      !IDENTIFIER.test(item.event) ||
      typeof item.hasDynamicProperties !== 'boolean' ||
      !Array.isArray(item.properties)
    ) {
      throw new Error('invalid event emission');
    }
    const path = validatePath(item.path);
    if (!Number.isInteger(item.line) || item.line < 1 || item.line > LIMIT_LINE) {
      throw new Error('invalid call-site line');
    }
    const callSiteKey = `${item.event}\0${path}\0${item.line}`;
    if (seenCallSites.has(callSiteKey)) throw new Error('duplicate event emission');
    seenCallSites.add(callSiteKey);

    const properties = new Map<string, string>();
    for (const property of item.properties) {
      if (++propertyCount > LIMIT_PROPERTIES) throw new Error('invalid or oversized input');
      if (
        !property ||
        typeof property !== 'object' ||
        typeof property.name !== 'string' ||
        !IDENTIFIER.test(property.name) ||
        typeof property.type !== 'string' ||
        !TYPE.test(property.type)
      ) {
        throw new Error('invalid emitted property');
      }
      if (properties.has(property.name)) throw new Error('duplicate emitted property');
      // Copy only the property name and declared/inferred type; never retain values.
      properties.set(property.name, property.type);
    }
    normalized.push({
      event: item.event,
      path,
      line: item.line,
      properties,
      hasDynamicProperties: item.hasDynamicProperties,
    });
  }
  return normalized;
}

function normalizeType(type: string): string {
  return type
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/\s*([|&<>,[\]])\s*/g, '$1');
}

function splitTopLevelUnion(type: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < type.length; i += 1) {
    const ch = type[i];
    if (ch === '<') depth += 1;
    else if (ch === '>') depth = Math.max(0, depth - 1);
    else if (ch === '|' && depth === 0) {
      parts.push(type.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(type.slice(start));
  return parts.filter((part) => part.length > 0);
}

function isTypeCompatible(expectedType: string, actualType: string): boolean {
  const expected = normalizeType(expectedType);
  const actual = normalizeType(actualType);
  if (expected === actual) return true;
  const expectedMembers = new Set(splitTopLevelUnion(expected));
  const actualMembers = splitTopLevelUnion(actual);
  return actualMembers.length > 0 && actualMembers.every((member) => expectedMembers.has(member));
}

function diagnosticProperty(diagnostic: AnalyticsEventEmissionDiagnostic): string {
  return diagnostic.code === 'undeclared-event' ? '' : (diagnostic.property ?? '');
}

function diagnosticReason(diagnostic: AnalyticsEventEmissionDiagnostic): string {
  return diagnostic.code === 'inconclusive' ? diagnostic.reason : '';
}

function compareDiagnostics(
  a: AnalyticsEventEmissionDiagnostic,
  b: AnalyticsEventEmissionDiagnostic,
): number {
  const byCode = compareStrings(a.code, b.code);
  if (byCode !== 0) return byCode;
  const byEvent = compareStrings(a.event ?? '', b.event ?? '');
  if (byEvent !== 0) return byEvent;
  const byProperty = compareStrings(diagnosticProperty(a), diagnosticProperty(b));
  if (byProperty !== 0) return byProperty;
  const byPath = compareStrings(a.path ?? '', b.path ?? '');
  if (byPath !== 0) return byPath;
  const byLine = (a.line ?? 0) - (b.line ?? 0);
  if (byLine !== 0) return byLine;
  return compareStrings(diagnosticReason(a), diagnosticReason(b));
}

/** Checks normalized emissions against one schema revision; all results remain model_inferred. */
export function checkAnalyticsEventEmissions(
  input: AnalyticsEventEmissionsInput,
): AnalyticsEventEmissionsResult {
  if (!input || typeof input !== 'object') throw new Error('invalid input');
  // Validate both schema and emissions even when the schema is incomplete.
  const schema = validateSchema(input.schema);
  const emissions = validateEmissions(input.emissions);

  const diagnostics: AnalyticsEventEmissionDiagnostic[] = [];
  let inconclusive = !input.schema.complete;
  if (!input.schema.complete) {
    diagnostics.push({
      code: 'inconclusive',
      reason: 'incomplete-schema',
      evidenceLevel: 'model_inferred',
    });
  }

  for (const emission of emissions) {
    const declaredProperties = schema.get(emission.event);
    if (!declaredProperties) {
      if (!input.schema.complete) {
        diagnostics.push({
          code: 'inconclusive',
          reason: 'incomplete-schema',
          event: emission.event,
          path: emission.path,
          line: emission.line,
          evidenceLevel: 'model_inferred',
        });
      } else {
        diagnostics.push({
          code: 'undeclared-event',
          event: emission.event,
          path: emission.path,
          line: emission.line,
          evidenceLevel: 'model_inferred',
        });
      }
      continue;
    }

    for (const [name, actualType] of emission.properties) {
      const declared = declaredProperties.get(name);
      if (declared && !isTypeCompatible(declared.type, actualType)) {
        diagnostics.push({
          code: 'incompatible-property-type',
          event: emission.event,
          property: name,
          expectedType: declared.type,
          actualType,
          path: emission.path,
          line: emission.line,
          evidenceLevel: 'model_inferred',
        });
      }
    }

    for (const [name, declared] of declaredProperties) {
      if (!declared.required || emission.properties.has(name)) continue;
      if (emission.hasDynamicProperties) {
        inconclusive = true;
        diagnostics.push({
          code: 'inconclusive',
          reason: 'dynamic-properties',
          event: emission.event,
          property: name,
          path: emission.path,
          line: emission.line,
          evidenceLevel: 'model_inferred',
        });
      } else {
        diagnostics.push({
          code: 'missing-required-property',
          event: emission.event,
          property: name,
          path: emission.path,
          line: emission.line,
          evidenceLevel: 'model_inferred',
        });
      }
    }
  }

  diagnostics.sort(compareDiagnostics);
  return {
    validatorVersion: ANALYTICS_EVENT_EMISSIONS_VERSION,
    status: inconclusive ? 'inconclusive' : 'complete',
    evidenceLevel: 'model_inferred',
    diagnostics,
  };
}
