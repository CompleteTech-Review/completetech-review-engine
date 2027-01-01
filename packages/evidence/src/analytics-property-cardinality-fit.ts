/** Offline comparison of emitted array cardinalities with versioned analytics properties. */
export const ANALYTICS_PROPERTY_CARDINALITY_FIT_VERSION = '1.0.0';

export interface AnalyticsArrayPropertyContract {
  readonly name: string;
  readonly minItems?: number;
  readonly maxItems?: number;
}

export interface AnalyticsVersionedEventContract {
  readonly event: string;
  readonly schemaVersion: string;
  readonly properties: readonly AnalyticsArrayPropertyContract[];
}

export interface AnalyticsPropertyCardinalitySchema {
  readonly complete: boolean;
  readonly events: readonly AnalyticsVersionedEventContract[];
}

export type AnalyticsEmittedArrayCardinality =
  | { readonly property: string; readonly length: number }
  | {
      readonly property: string;
      readonly lengthRange: { readonly min: number; readonly max: number };
    }
  | { readonly property: string; readonly dynamic: true };

export interface AnalyticsArrayProducerSite {
  readonly event: string;
  readonly schemaVersion: string;
  readonly path: string;
  readonly line: number;
  readonly arrays: readonly AnalyticsEmittedArrayCardinality[];
}

export interface AnalyticsPropertyCardinalityFitInput {
  readonly schema: AnalyticsPropertyCardinalitySchema;
  readonly producers: readonly AnalyticsArrayProducerSite[];
}

export type AnalyticsPropertyCardinalityFitDiagnostic =
  | {
      readonly code: 'array-cardinality-incompatible' | 'array-cardinality-partially-incompatible';
      readonly event: string;
      readonly schemaVersion: string;
      readonly property: string;
      readonly producerRange: { readonly min: number; readonly max: number };
      readonly declaredRange: { readonly min?: number; readonly max?: number };
      readonly path: string;
      readonly line: number;
      readonly evidenceLevel: 'model_inferred';
    }
  | {
      readonly code: 'inconclusive';
      readonly reason: 'incomplete-schema' | 'missing-schema' | 'dynamic-cardinality';
      readonly event?: string;
      readonly schemaVersion?: string;
      readonly property?: string;
      readonly path?: string;
      readonly line?: number;
      readonly evidenceLevel: 'model_inferred';
    };

export interface AnalyticsPropertyCardinalityFitResult {
  readonly validatorVersion: typeof ANALYTICS_PROPERTY_CARDINALITY_FIT_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly AnalyticsPropertyCardinalityFitDiagnostic[];
}

const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_.-]{0,127}$/;
const MAX_EVENTS = 1_000;
const MAX_PRODUCERS = 1_000;
const MAX_PROPERTIES = 10_000;
const MAX_LINE = 1_000_000;
const MAX_PATH = 512;
const DRIVE_PREFIX = /^[A-Za-z]:/;

const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const validCount = (value: unknown): value is number =>
  Number.isSafeInteger(value) && (value as number) >= 0;

function validatePath(path: unknown): asserts path is string {
  if (
    typeof path !== 'string' ||
    path.length === 0 ||
    path.length > MAX_PATH ||
    path.trim().length === 0 ||
    path.startsWith('/') ||
    path.includes('\\') ||
    DRIVE_PREFIX.test(path) ||
    path.split('/').some((part) => part.length === 0 || part === '.' || part === '..') ||
    [...path].some(
      (character) => character.charCodeAt(0) < 0x20 || character.charCodeAt(0) === 0x7f,
    )
  )
    throw new Error('invalid call-site path');
}

interface Contract {
  readonly min?: number;
  readonly max?: number;
}
interface ProducerArray {
  readonly property: string;
  readonly min?: number;
  readonly max?: number;
  readonly dynamic: boolean;
}
interface Producer {
  readonly event: string;
  readonly schemaVersion: string;
  readonly path: string;
  readonly line: number;
  readonly arrays: readonly ProducerArray[];
}

function validateSchema(
  schema: AnalyticsPropertyCardinalitySchema,
): Map<string, Map<string, Contract>> {
  if (
    !schema ||
    typeof schema !== 'object' ||
    typeof schema.complete !== 'boolean' ||
    !Array.isArray(schema.events)
  )
    throw new Error('invalid schema');
  if (schema.events.length > MAX_EVENTS) throw new Error('invalid or oversized input');
  const events = new Map<string, Map<string, Contract>>();
  let count = 0;
  for (const event of schema.events) {
    if (
      !event ||
      typeof event !== 'object' ||
      typeof event.event !== 'string' ||
      !IDENTIFIER.test(event.event) ||
      typeof event.schemaVersion !== 'string' ||
      !IDENTIFIER.test(event.schemaVersion) ||
      !Array.isArray(event.properties)
    )
      throw new Error('invalid event contract');
    const key = `${event.event}\0${event.schemaVersion}`;
    if (events.has(key)) throw new Error('duplicate event contract');
    const properties = new Map<string, Contract>();
    for (const property of event.properties) {
      if (++count > MAX_PROPERTIES) throw new Error('invalid or oversized input');
      if (
        !property ||
        typeof property !== 'object' ||
        typeof property.name !== 'string' ||
        !IDENTIFIER.test(property.name) ||
        (property.minItems !== undefined && !validCount(property.minItems)) ||
        (property.maxItems !== undefined && !validCount(property.maxItems)) ||
        (property.minItems !== undefined &&
          property.maxItems !== undefined &&
          property.minItems > property.maxItems)
      )
        throw new Error('invalid array property contract');
      if (properties.has(property.name)) throw new Error('duplicate property contract');
      properties.set(property.name, {
        ...(property.minItems !== undefined ? { min: property.minItems } : {}),
        ...(property.maxItems !== undefined ? { max: property.maxItems } : {}),
      });
    }
    events.set(key, properties);
  }
  return events;
}

function validateProducers(producers: readonly AnalyticsArrayProducerSite[]): Producer[] {
  if (!Array.isArray(producers)) throw new Error('invalid producers');
  if (producers.length > MAX_PRODUCERS) throw new Error('invalid or oversized input');
  const sites = new Set<string>();
  const normalized: Producer[] = [];
  let count = 0;
  for (const producer of producers) {
    if (
      !producer ||
      typeof producer !== 'object' ||
      typeof producer.event !== 'string' ||
      !IDENTIFIER.test(producer.event) ||
      typeof producer.schemaVersion !== 'string' ||
      !IDENTIFIER.test(producer.schemaVersion) ||
      !Array.isArray(producer.arrays)
    )
      throw new Error('invalid producer');
    validatePath(producer.path);
    if (!Number.isInteger(producer.line) || producer.line < 1 || producer.line > MAX_LINE)
      throw new Error('invalid call-site line');
    const siteKey = `${producer.event}\0${producer.schemaVersion}\0${producer.path}\0${producer.line}`;
    if (sites.has(siteKey)) throw new Error('duplicate producer site');
    sites.add(siteKey);
    const names = new Set<string>();
    const arrays: ProducerArray[] = [];
    for (const array of producer.arrays) {
      if (++count > MAX_PROPERTIES) throw new Error('invalid or oversized input');
      if (
        !array ||
        typeof array !== 'object' ||
        typeof array.property !== 'string' ||
        !IDENTIFIER.test(array.property)
      )
        throw new Error('invalid emitted array');
      if (names.has(array.property)) throw new Error('duplicate emitted array');
      names.add(array.property);
      if (array.dynamic === true && !('length' in array) && !('lengthRange' in array)) {
        arrays.push({ property: array.property, dynamic: true });
      } else if ('length' in array && validCount(array.length) && !('lengthRange' in array)) {
        arrays.push({
          property: array.property,
          min: array.length,
          max: array.length,
          dynamic: false,
        });
      } else if (
        'lengthRange' in array &&
        array.lengthRange &&
        typeof array.lengthRange === 'object' &&
        validCount(array.lengthRange.min) &&
        validCount(array.lengthRange.max) &&
        array.lengthRange.min <= array.lengthRange.max &&
        !('length' in array)
      ) {
        arrays.push({
          property: array.property,
          min: array.lengthRange.min,
          max: array.lengthRange.max,
          dynamic: false,
        });
      } else throw new Error('invalid emitted array cardinality');
    }
    normalized.push({
      event: producer.event,
      schemaVersion: producer.schemaVersion,
      path: producer.path,
      line: producer.line,
      arrays,
    });
  }
  return normalized;
}

function diagnosticOrder(
  d: AnalyticsPropertyCardinalityFitDiagnostic,
): [string, string, string, string, number, string] {
  return [
    d.code,
    d.event ?? '',
    d.property ?? '',
    d.path ?? '',
    d.line ?? 0,
    d.code === 'inconclusive' ? d.reason : (d.schemaVersion ?? ''),
  ];
}

/** Checks retained normalized producer sites against one scoped, versioned analytics schema. */
export function checkAnalyticsPropertyCardinalityFit(
  input: AnalyticsPropertyCardinalityFitInput,
): AnalyticsPropertyCardinalityFitResult {
  if (!input || typeof input !== 'object') throw new Error('invalid input');
  const schema = validateSchema(input.schema);
  const producers = validateProducers(input.producers);
  const diagnostics: AnalyticsPropertyCardinalityFitDiagnostic[] = [];
  let inconclusive = !input.schema.complete;
  if (!input.schema.complete)
    diagnostics.push({
      code: 'inconclusive',
      reason: 'incomplete-schema',
      evidenceLevel: 'model_inferred',
    });
  for (const producer of producers) {
    const contract = schema.get(`${producer.event}\0${producer.schemaVersion}`);
    if (!contract) {
      inconclusive = true;
      diagnostics.push({
        code: 'inconclusive',
        reason: input.schema.complete ? 'missing-schema' : 'incomplete-schema',
        event: producer.event,
        schemaVersion: producer.schemaVersion,
        path: producer.path,
        line: producer.line,
        evidenceLevel: 'model_inferred',
      });
      continue;
    }
    for (const array of producer.arrays) {
      if (array.dynamic) {
        inconclusive = true;
        diagnostics.push({
          code: 'inconclusive',
          reason: 'dynamic-cardinality',
          event: producer.event,
          schemaVersion: producer.schemaVersion,
          property: array.property,
          path: producer.path,
          line: producer.line,
          evidenceLevel: 'model_inferred',
        });
        continue;
      }
      const declared = contract.get(array.property);
      if (!declared) continue;
      const below = declared.min !== undefined && array.min! < declared.min;
      const above = declared.max !== undefined && array.max! > declared.max;
      if (!below && !above) continue;
      const whollyOutside =
        (declared.min !== undefined && array.max! < declared.min) ||
        (declared.max !== undefined && array.min! > declared.max);
      diagnostics.push({
        code: whollyOutside
          ? 'array-cardinality-incompatible'
          : 'array-cardinality-partially-incompatible',
        event: producer.event,
        schemaVersion: producer.schemaVersion,
        property: array.property,
        producerRange: { min: array.min!, max: array.max! },
        declaredRange: {
          ...(declared.min !== undefined ? { min: declared.min } : {}),
          ...(declared.max !== undefined ? { max: declared.max } : {}),
        },
        path: producer.path,
        line: producer.line,
        evidenceLevel: 'model_inferred',
      });
    }
  }
  diagnostics.sort((a, b) => {
    const left = diagnosticOrder(a);
    const right = diagnosticOrder(b);
    for (let index = 0; index < left.length; index += 1) {
      const result =
        typeof left[index] === 'number'
          ? (left[index] as number) - (right[index] as number)
          : compare(left[index] as string, right[index] as string);
      if (result !== 0) return result;
    }
    return 0;
  });
  return {
    validatorVersion: ANALYTICS_PROPERTY_CARDINALITY_FIT_VERSION,
    status: inconclusive ? 'inconclusive' : 'complete',
    evidenceLevel: 'model_inferred',
    diagnostics,
  };
}
