/** Offline comparison of retained consumer requirements with explicitly bound producers. */
import type {
  StructuredLogNestedContract,
  StructuredLogNestedField,
  StructuredLogNestedPrimitive,
} from './structured-log-nested-fields.js';

export const LOG_FIELD_REQUIREDNESS_VERSION = '1.0.0';

export interface LogFieldRequirednessInventory {
  readonly complete: boolean;
  readonly contract: StructuredLogNestedContract;
}

export interface LogFieldProducer {
  readonly identity: string;
  readonly inventory: LogFieldRequirednessInventory;
  /** Stream names the producer is explicitly declared compatible with. */
  readonly bindings: readonly string[];
}

export interface LogFieldRequirednessInput {
  readonly beforeConsumer: LogFieldRequirednessInventory;
  readonly afterConsumer: LogFieldRequirednessInventory;
  readonly producers: readonly LogFieldProducer[];
}

export interface LogFieldRequirednessDiagnostic {
  readonly code: 'newly-required-field';
  readonly stream: string;
  readonly path: readonly string[];
  /** Producers whose known schema contains this path as optional. */
  readonly optionalProducers: readonly string[];
  /** Producers explicitly bound to the stream whose inventory is incomplete or omits the path. */
  readonly unresolvedProducers: readonly string[];
  /** True when no producer declares a binding for this stream. */
  readonly producerCoverageOmitted: boolean;
}

export interface LogFieldRequirednessResult {
  readonly validatorVersion: typeof LOG_FIELD_REQUIREDNESS_VERSION;
  readonly beforeVersion: string;
  readonly afterVersion: string;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceCeiling: 'static_tool';
  readonly diagnostics: readonly LogFieldRequirednessDiagnostic[];
}

const MAX_EVENTS = 1_000;
const MAX_FIELDS = 10_000;
const MAX_PRODUCERS = 1_000;
const MAX_DIAGNOSTICS = 20_000;
const VERSION = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/;
const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_.-]{0,127}$/;
const PRIMITIVES = new Set<string>(['string', 'number', 'boolean']);
type FieldMap = Map<string, ValidField>;
interface ValidField {
  type: StructuredLogNestedField['type'];
  required: boolean;
  properties?: FieldMap;
}
interface ValidInventory {
  complete: boolean;
  version: string;
  events: Map<string, FieldMap>;
}

function invalid(): never {
  throw new Error('invalid input');
}
function plain(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}
function cmp(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function validateFields(value: unknown, count: { n: number }, depth: number): FieldMap {
  if (!Array.isArray(value) || depth > 8) invalid();
  const result: FieldMap = new Map();
  for (const field of value) {
    if (
      ++count.n > MAX_FIELDS ||
      !plain(field) ||
      typeof field.name !== 'string' ||
      !IDENTIFIER.test(field.name) ||
      result.has(field.name) ||
      typeof field.required !== 'boolean' ||
      typeof field.type !== 'string'
    )
      invalid();
    if (field.type === 'object') {
      if (!Object.hasOwn(field, 'properties')) invalid();
      result.set(field.name, {
        type: 'object',
        required: field.required,
        properties: validateFields(field.properties, count, depth + 1),
      });
    } else {
      if (!PRIMITIVES.has(field.type) || Object.hasOwn(field, 'properties')) invalid();
      result.set(field.name, {
        type: field.type as StructuredLogNestedPrimitive,
        required: field.required,
      });
    }
  }
  return result;
}

function validateInventory(value: unknown): ValidInventory {
  if (!plain(value) || typeof value.complete !== 'boolean' || !plain(value.contract)) invalid();
  const contract = value.contract;
  if (
    typeof contract.version !== 'string' ||
    !VERSION.test(contract.version) ||
    !Array.isArray(contract.events) ||
    contract.events.length > MAX_EVENTS
  )
    invalid();
  const events: ValidInventory['events'] = new Map();
  const count = { n: 0 };
  for (const event of contract.events) {
    if (
      !plain(event) ||
      typeof event.name !== 'string' ||
      !IDENTIFIER.test(event.name) ||
      events.has(event.name)
    )
      invalid();
    events.set(event.name, validateFields(event.fields, count, 1));
  }
  return { complete: value.complete, version: contract.version, events };
}

function comparePath(a: readonly string[], b: readonly string[]): number {
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    const order = cmp(a[i]!, b[i]!);
    if (order) return order;
  }
  return a.length - b.length;
}

/** Compares normalized contracts only; it reads no log values or delivery data. */
export function compareLogFieldRequiredness(
  input: LogFieldRequirednessInput,
): LogFieldRequirednessResult {
  if (!plain(input) || !Array.isArray(input.producers) || input.producers.length > MAX_PRODUCERS)
    invalid();
  const before = validateInventory(input.beforeConsumer);
  const after = validateInventory(input.afterConsumer);
  const producers = input.producers.map((producer) => {
    if (
      !plain(producer) ||
      typeof producer.identity !== 'string' ||
      !IDENTIFIER.test(producer.identity) ||
      !Array.isArray(producer.bindings) ||
      producer.bindings.some((b) => typeof b !== 'string' || !IDENTIFIER.test(b)) ||
      new Set(producer.bindings).size !== producer.bindings.length
    )
      invalid();
    return {
      identity: producer.identity,
      bindings: [...producer.bindings],
      inventory: validateInventory(producer.inventory),
    };
  });
  const producerVersions = new Set<string>();
  for (const p of producers) {
    const key = `${p.identity}\0${p.inventory.version}`;
    if (producerVersions.has(key)) invalid();
    producerVersions.add(key);
  }
  if (!before.complete || !after.complete)
    return {
      validatorVersion: LOG_FIELD_REQUIREDNESS_VERSION,
      beforeVersion: before.version,
      afterVersion: after.version,
      status: 'inconclusive',
      evidenceCeiling: 'static_tool',
      diagnostics: [],
    };

  const diagnostics: LogFieldRequirednessDiagnostic[] = [];
  for (const [stream, oldFields] of before.events) {
    const nextFields = after.events.get(stream);
    if (!nextFields) continue;
    const bound = producers
      .filter((p) => p.bindings.includes(stream))
      .sort((a, b) => cmp(a.identity, b.identity) || cmp(a.inventory.version, b.inventory.version));
    const visit = (oldMap: FieldMap, nextMap: FieldMap, path: string[]) => {
      for (const [name, current] of nextMap) {
        const fullPath = [...path, name];
        const previous = oldMap.get(name);
        if (!previous || (previous.type === 'object' && current.type === 'object')) {
          if (previous?.type === 'object' && current.type === 'object')
            visit(previous.properties!, current.properties!, fullPath);
          else if (current.required && (!previous || !previous.required))
            emit(stream, fullPath, current);
          continue;
        }
        if (current.required && !previous.required) emit(stream, fullPath, current);
      }
    };
    const emit = (name: string, path: string[], field: ValidField) => {
      const optional = new Set<string>();
      const unresolved = new Set<string>();
      for (const producer of bound) {
        if (!producer.inventory.complete) {
          unresolved.add(producer.identity);
          continue;
        }
        let fields = producer.inventory.events.get(name);
        let found: ValidField | undefined;
        for (const segment of path) {
          found = fields?.get(segment);
          fields = found?.properties;
        }
        if (!found || found.type === 'object') unresolved.add(producer.identity);
        else if (!found.required && found.type === field.type) optional.add(producer.identity);
        else if (found.type !== field.type) unresolved.add(producer.identity);
      }
      if (diagnostics.length >= MAX_DIAGNOSTICS) invalid();
      diagnostics.push({
        code: 'newly-required-field',
        stream: name,
        path,
        optionalProducers: [...optional].sort(cmp),
        unresolvedProducers: [...unresolved].sort(cmp),
        producerCoverageOmitted: bound.length === 0,
      });
    };
    visit(oldFields, nextFields, []);
  }
  diagnostics.sort((a, b) => cmp(a.stream, b.stream) || comparePath(a.path, b.path));
  return {
    validatorVersion: LOG_FIELD_REQUIREDNESS_VERSION,
    beforeVersion: before.version,
    afterVersion: after.version,
    status: 'complete',
    evidenceCeiling: 'static_tool',
    diagnostics,
  };
}
