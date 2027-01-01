import type {
  AnalyticsEventInventory,
  AnalyticsPropertyDeclaration,
} from './analytics-event-delta.js';

/** Offline check of declared mutually exclusive analytics properties against emission variants. */
export const ANALYTICS_PROPERTY_PAIR_EXCLUSIONS_VERSION = '1.0.0';

export interface AnalyticsPropertyExclusionPair {
  readonly event: string;
  readonly properties: readonly [string, string];
}

export interface AnalyticsPropertyVariantEmission {
  readonly event: string;
  readonly path: string;
  readonly line: number;
  readonly variant: string;
  readonly properties: readonly string[];
  /** True when the caller knows dynamic or spread properties may hide additional names. */
  readonly hasDynamicProperties?: boolean;
}

export interface AnalyticsPropertyPairExclusionsInput {
  readonly schema: AnalyticsEventInventory;
  readonly exclusions: readonly AnalyticsPropertyExclusionPair[];
  readonly emissions: readonly AnalyticsPropertyVariantEmission[];
  /** True only when the caller considers the exclusion and emission inventories complete. */
  readonly complete: boolean;
}

export interface AnalyticsPropertyPairViolation {
  readonly event: string;
  readonly properties: readonly [string, string];
  readonly path: string;
  readonly line: number;
  readonly variant: string;
  readonly evidenceLevel: 'model_inferred';
}

export type AnalyticsPropertyPairExclusionDiagnostic =
  | {
      readonly code: 'incomplete-schema';
      readonly evidenceLevel: 'model_inferred';
    }
  | {
      readonly code: 'incomplete-inventory';
      readonly evidenceLevel: 'model_inferred';
    }
  | {
      readonly code: 'dynamic-properties';
      readonly event: string;
      readonly path: string;
      readonly line: number;
      readonly variant: string;
      readonly evidenceLevel: 'model_inferred';
    }
  | {
      readonly code: 'undeclared-event';
      readonly scope: 'exclusion' | 'emission';
      readonly event: string;
      readonly path?: string;
      readonly line?: number;
      readonly variant?: string;
      readonly evidenceLevel: 'model_inferred';
    }
  | {
      readonly code: 'undeclared-property';
      readonly scope: 'exclusion' | 'emission';
      readonly event: string;
      readonly property: string;
      readonly path?: string;
      readonly line?: number;
      readonly variant?: string;
      readonly evidenceLevel: 'model_inferred';
    };

export interface AnalyticsPropertyPairExclusionsResult {
  readonly validatorVersion: typeof ANALYTICS_PROPERTY_PAIR_EXCLUSIONS_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly violations: readonly AnalyticsPropertyPairViolation[];
  readonly diagnostics: readonly AnalyticsPropertyPairExclusionDiagnostic[];
}

const LIMIT_EVENTS = 1_000;
const LIMIT_EXCLUSIONS = 10_000;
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
  if (value.split('/').some((part) => part.length === 0 || part === '.' || part === '..')) {
    throw new Error('invalid call-site path');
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

interface NormalizedExclusion {
  readonly event: string;
  readonly properties: readonly [string, string];
}

function validateExclusions(
  value: readonly AnalyticsPropertyExclusionPair[],
  schema: Map<string, Map<string, AnalyticsPropertyDeclaration>>,
): NormalizedExclusion[] {
  if (!Array.isArray(value)) throw new Error('invalid exclusions');
  if (value.length > LIMIT_EXCLUSIONS) throw new Error('invalid or oversized input');
  const seen = new Set<string>();
  const normalized: NormalizedExclusion[] = [];
  for (const item of value) {
    if (
      !item ||
      typeof item !== 'object' ||
      typeof item.event !== 'string' ||
      !IDENTIFIER.test(item.event) ||
      !Array.isArray(item.properties) ||
      item.properties.length !== 2
    ) {
      throw new Error('invalid exclusion pair');
    }
    const [rawFirst, rawSecond] = item.properties;
    if (
      typeof rawFirst !== 'string' ||
      !IDENTIFIER.test(rawFirst) ||
      typeof rawSecond !== 'string' ||
      !IDENTIFIER.test(rawSecond)
    ) {
      throw new Error('invalid exclusion pair');
    }
    if (rawFirst === rawSecond) {
      throw new Error('self-referential exclusion pair');
    }
    const [first, second] =
      compareStrings(rawFirst, rawSecond) <= 0 ? [rawFirst, rawSecond] : [rawSecond, rawFirst];
    const key = `${item.event}\0${first}\0${second}`;
    if (seen.has(key)) {
      throw new Error('duplicate exclusion pair');
    }
    seen.add(key);

    const declaredEvent = schema.get(item.event);
    if (declaredEvent) {
      const firstDecl = declaredEvent.get(first);
      const secondDecl = declaredEvent.get(second);
      if (firstDecl?.required && secondDecl?.required) {
        throw new Error('contradictory exclusion pair');
      }
    }

    normalized.push({ event: item.event, properties: [first, second] });
  }
  return normalized;
}

interface NormalizedEmission {
  readonly event: string;
  readonly path: string;
  readonly line: number;
  readonly variant: string;
  readonly properties: Set<string>;
  readonly hasDynamicProperties: boolean;
}

function validateEmissions(
  value: readonly AnalyticsPropertyVariantEmission[],
): NormalizedEmission[] {
  if (!Array.isArray(value)) throw new Error('invalid emissions');
  if (value.length > LIMIT_EMISSIONS) throw new Error('invalid or oversized input');
  const seen = new Set<string>();
  const normalized: NormalizedEmission[] = [];
  let propertyCount = 0;
  for (const item of value) {
    if (
      !item ||
      typeof item !== 'object' ||
      typeof item.event !== 'string' ||
      !IDENTIFIER.test(item.event) ||
      typeof item.variant !== 'string' ||
      !IDENTIFIER.test(item.variant) ||
      !Array.isArray(item.properties) ||
      (item.hasDynamicProperties !== undefined && typeof item.hasDynamicProperties !== 'boolean')
    ) {
      throw new Error('invalid event emission');
    }
    const path = validatePath(item.path);
    if (!Number.isInteger(item.line) || item.line < 1 || item.line > LIMIT_LINE) {
      throw new Error('invalid call-site line');
    }
    const siteKey = `${item.event}\0${path}\0${item.line}\0${item.variant}`;
    if (seen.has(siteKey)) throw new Error('duplicate event emission variant');
    seen.add(siteKey);

    const properties = new Set<string>();
    for (const property of item.properties) {
      if (++propertyCount > LIMIT_PROPERTIES) throw new Error('invalid or oversized input');
      if (typeof property !== 'string' || !IDENTIFIER.test(property)) {
        throw new Error('invalid emitted property');
      }
      if (properties.has(property)) throw new Error('duplicate emitted property');
      // Retain only validated property names; never read or store values.
      properties.add(property);
    }
    normalized.push({
      event: item.event,
      path,
      line: item.line,
      variant: item.variant,
      properties,
      hasDynamicProperties: item.hasDynamicProperties ?? false,
    });
  }
  return normalized;
}

function compareViolations(
  a: AnalyticsPropertyPairViolation,
  b: AnalyticsPropertyPairViolation,
): number {
  return (
    compareStrings(a.event, b.event) ||
    compareStrings(a.properties[0], b.properties[0]) ||
    compareStrings(a.properties[1], b.properties[1]) ||
    compareStrings(a.path, b.path) ||
    a.line - b.line ||
    compareStrings(a.variant, b.variant)
  );
}

function compareDiagnostics(
  a: AnalyticsPropertyPairExclusionDiagnostic,
  b: AnalyticsPropertyPairExclusionDiagnostic,
): number {
  return (
    compareStrings(a.code, b.code) ||
    compareStrings('scope' in a ? a.scope : '', 'scope' in b ? b.scope : '') ||
    compareStrings('event' in a ? a.event : '', 'event' in b ? b.event : '') ||
    compareStrings('property' in a ? a.property : '', 'property' in b ? b.property : '') ||
    compareStrings('path' in a ? (a.path ?? '') : '', 'path' in b ? (b.path ?? '') : '') ||
    ('line' in a ? (a.line ?? 0) : 0) - ('line' in b ? (b.line ?? 0) : 0) ||
    compareStrings('variant' in a ? (a.variant ?? '') : '', 'variant' in b ? (b.variant ?? '') : '')
  );
}

/** Checks declared unordered property exclusions against normalized emission variants. */
export function checkAnalyticsPropertyPairExclusions(
  input: AnalyticsPropertyPairExclusionsInput,
): AnalyticsPropertyPairExclusionsResult {
  if (!input || typeof input !== 'object' || typeof input.complete !== 'boolean') {
    throw new Error('invalid input');
  }
  // Validate schema, exclusions, and emissions even when completeness flags are false.
  const schema = validateSchema(input.schema);
  const exclusions = validateExclusions(input.exclusions, schema);
  const emissions = validateEmissions(input.emissions);

  const diagnostics: AnalyticsPropertyPairExclusionDiagnostic[] = [];
  let inconclusive = !input.schema.complete || !input.complete;
  if (!input.schema.complete) {
    diagnostics.push({ code: 'incomplete-schema', evidenceLevel: 'model_inferred' });
  }
  if (!input.complete) {
    diagnostics.push({ code: 'incomplete-inventory', evidenceLevel: 'model_inferred' });
  }

  const resolvedExclusionsByEvent = new Map<string, [string, string][]>();
  for (const exclusion of exclusions) {
    const declaredEvent = schema.get(exclusion.event);
    if (!declaredEvent) {
      inconclusive = true;
      diagnostics.push({
        code: 'undeclared-event',
        scope: 'exclusion',
        event: exclusion.event,
        evidenceLevel: 'model_inferred',
      });
      continue;
    }
    let allDeclared = true;
    for (const property of exclusion.properties) {
      if (!declaredEvent.has(property)) {
        allDeclared = false;
        inconclusive = true;
        diagnostics.push({
          code: 'undeclared-property',
          scope: 'exclusion',
          event: exclusion.event,
          property,
          evidenceLevel: 'model_inferred',
        });
      }
    }
    if (!allDeclared) continue;
    const list = resolvedExclusionsByEvent.get(exclusion.event) ?? [];
    list.push([exclusion.properties[0], exclusion.properties[1]]);
    resolvedExclusionsByEvent.set(exclusion.event, list);
  }

  const violations: AnalyticsPropertyPairViolation[] = [];
  for (const emission of emissions) {
    if (emission.hasDynamicProperties) {
      inconclusive = true;
      diagnostics.push({
        code: 'dynamic-properties',
        event: emission.event,
        path: emission.path,
        line: emission.line,
        variant: emission.variant,
        evidenceLevel: 'model_inferred',
      });
    }
    const declaredEvent = schema.get(emission.event);
    if (!declaredEvent) {
      inconclusive = true;
      diagnostics.push({
        code: 'undeclared-event',
        scope: 'emission',
        event: emission.event,
        path: emission.path,
        line: emission.line,
        variant: emission.variant,
        evidenceLevel: 'model_inferred',
      });
      continue;
    }
    for (const property of emission.properties) {
      if (!declaredEvent.has(property)) {
        inconclusive = true;
        diagnostics.push({
          code: 'undeclared-property',
          scope: 'emission',
          event: emission.event,
          property,
          path: emission.path,
          line: emission.line,
          variant: emission.variant,
          evidenceLevel: 'model_inferred',
        });
      }
    }
    const eventExclusions = resolvedExclusionsByEvent.get(emission.event);
    if (!eventExclusions) continue;
    for (const pair of eventExclusions) {
      if (emission.properties.has(pair[0]) && emission.properties.has(pair[1])) {
        violations.push({
          event: emission.event,
          properties: [pair[0], pair[1]],
          path: emission.path,
          line: emission.line,
          variant: emission.variant,
          evidenceLevel: 'model_inferred',
        });
      }
    }
  }

  violations.sort(compareViolations);
  diagnostics.sort(compareDiagnostics);
  return {
    validatorVersion: ANALYTICS_PROPERTY_PAIR_EXCLUSIONS_VERSION,
    status: inconclusive ? 'inconclusive' : 'complete',
    evidenceLevel: 'model_inferred',
    violations,
    diagnostics,
  };
}
