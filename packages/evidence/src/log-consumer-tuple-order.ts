/** Offline comparison of explicitly ordered producer tuples for declared consumer joins. */
export const LOG_CONSUMER_TUPLE_ORDER_VERSION = '1.0.0';

export interface LogTupleComponent {
  readonly id: string;
  readonly field: string;
  readonly required: boolean;
  readonly location: { readonly path: string; readonly line: number; readonly column: number };
}

export interface LogTupleOrderInventory {
  readonly complete: boolean;
  readonly contract: {
    readonly version: string;
    readonly producers: readonly {
      readonly id: string;
      readonly events: readonly {
        readonly name: string;
        readonly version: string;
        /** Array order is the producer's declared composite key order. */
        readonly components: readonly LogTupleComponent[];
      }[];
    }[];
  };
}

export interface LogConsumerTupleJoin {
  readonly id: string;
  readonly schemaVersion: string;
  readonly event: string;
  readonly eventVersion: string;
  readonly leftProducer: string;
  readonly rightProducer: string;
  /** Semantic identities declared by the consumer, in join order. */
  readonly componentIds: readonly string[];
}

export interface LogConsumerTupleOrderInput {
  readonly before: LogTupleOrderInventory;
  readonly after: LogTupleOrderInventory;
  readonly consumers: readonly LogConsumerTupleJoin[];
}

export type LogConsumerTupleOrderDiagnostic =
  | { readonly code: 'inconclusive' }
  | {
      readonly code: 'field-order-changed';
      readonly consumerId: string;
      readonly schemaVersion: string;
      readonly event: string;
      readonly eventVersion: string;
      readonly leftProducer: string;
      readonly rightProducer: string;
      readonly positions: readonly {
        readonly position: number;
        readonly leftComponentId: string;
        readonly rightComponentId: string;
        readonly left: { readonly field: string; readonly location: LogTupleComponent['location'] };
        readonly right: {
          readonly field: string;
          readonly location: LogTupleComponent['location'];
        };
      }[];
    };

export interface LogConsumerTupleOrderResult {
  readonly validatorVersion: typeof LOG_CONSUMER_TUPLE_ORDER_VERSION;
  readonly beforeVersion: string;
  readonly afterVersion: string;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceCeiling: 'static_tool';
  readonly diagnostics: readonly LogConsumerTupleOrderDiagnostic[];
}

const EVENT_LIMIT = 1_000;
const COMPONENT_LIMIT = 10_000;
const PRODUCER_LIMIT = 1_000;
const CONSUMER_LIMIT = 1_000;
const JOIN_COMPONENT_LIMIT = 10_000;
const DIAGNOSTIC_LIMIT = 20_000;
const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_.-]{0,127}$/;
const VERSION = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/;

function invalid(): never {
  throw new Error('invalid input');
}
function plain(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}
function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
function validLocation(value: unknown): value is LogTupleComponent['location'] {
  return (
    plain(value) &&
    typeof value.path === 'string' &&
    value.path.length <= 512 &&
    /^(?!\/)(?!.*(?:^|\/)\.\.(?:\/|$))[A-Za-z0-9_./-]+$/.test(value.path) &&
    Number.isSafeInteger(value.line) &&
    (value.line as number) > 0 &&
    Number.isSafeInteger(value.column) &&
    (value.column as number) > 0
  );
}

interface ValidEvent {
  readonly components: readonly LogTupleComponent[];
}
interface ValidInventory {
  readonly complete: boolean;
  readonly version: string;
  readonly producers: Map<string, Map<string, ValidEvent>>;
}

function validateInventory(value: unknown): ValidInventory {
  if (!plain(value) || typeof value.complete !== 'boolean' || !plain(value.contract)) invalid();
  const contract = value.contract;
  if (
    typeof contract.version !== 'string' ||
    !VERSION.test(contract.version) ||
    !Array.isArray(contract.producers) ||
    contract.producers.length > PRODUCER_LIMIT
  )
    invalid();
  const producers = new Map<string, Map<string, ValidEvent>>();
  let events = 0;
  let components = 0;
  for (const producer of contract.producers) {
    if (
      !plain(producer) ||
      typeof producer.id !== 'string' ||
      !IDENTIFIER.test(producer.id) ||
      producers.has(producer.id) ||
      !Array.isArray(producer.events)
    )
      invalid();
    const eventMap = new Map<string, ValidEvent>();
    for (const event of producer.events) {
      if (
        ++events > EVENT_LIMIT ||
        !plain(event) ||
        typeof event.name !== 'string' ||
        !IDENTIFIER.test(event.name) ||
        typeof event.version !== 'string' ||
        !VERSION.test(event.version) ||
        eventMap.has(`${event.name}\0${event.version}`) ||
        !Array.isArray(event.components)
      )
        invalid();
      const ids = new Set<string>();
      const fields = new Set<string>();
      const normalized: LogTupleComponent[] = [];
      for (const component of event.components) {
        if (
          ++components > COMPONENT_LIMIT ||
          !plain(component) ||
          typeof component.id !== 'string' ||
          !IDENTIFIER.test(component.id) ||
          ids.has(component.id) ||
          typeof component.field !== 'string' ||
          !IDENTIFIER.test(component.field) ||
          fields.has(component.field) ||
          typeof component.required !== 'boolean' ||
          !validLocation(component.location)
        )
          invalid();
        ids.add(component.id);
        fields.add(component.field);
        normalized.push({
          id: component.id,
          field: component.field,
          required: component.required,
          location: {
            path: component.location.path,
            line: component.location.line,
            column: component.location.column,
          },
        });
      }
      eventMap.set(`${event.name}\0${event.version}`, { components: normalized });
    }
    producers.set(producer.id, eventMap);
  }
  return { complete: value.complete, version: contract.version, producers };
}

function validateConsumers(value: unknown): readonly LogConsumerTupleJoin[] {
  if (!Array.isArray(value) || value.length > CONSUMER_LIMIT) invalid();
  const ids = new Set<string>();
  let count = 0;
  const joins: LogConsumerTupleJoin[] = [];
  for (const join of value) {
    if (
      !plain(join) ||
      typeof join.id !== 'string' ||
      !IDENTIFIER.test(join.id) ||
      ids.has(join.id) ||
      typeof join.schemaVersion !== 'string' ||
      !VERSION.test(join.schemaVersion) ||
      typeof join.event !== 'string' ||
      !IDENTIFIER.test(join.event) ||
      typeof join.eventVersion !== 'string' ||
      !VERSION.test(join.eventVersion) ||
      typeof join.leftProducer !== 'string' ||
      !IDENTIFIER.test(join.leftProducer) ||
      typeof join.rightProducer !== 'string' ||
      !IDENTIFIER.test(join.rightProducer) ||
      join.leftProducer === join.rightProducer ||
      !Array.isArray(join.componentIds) ||
      join.componentIds.length === 0
    )
      invalid();
    ids.add(join.id);
    const components = new Set<string>();
    for (const id of join.componentIds) {
      if (
        ++count > JOIN_COMPONENT_LIMIT ||
        typeof id !== 'string' ||
        !IDENTIFIER.test(id) ||
        components.has(id)
      )
        invalid();
      components.add(id);
    }
    joins.push(join as unknown as LogConsumerTupleJoin);
  }
  return joins;
}

function eventFor(
  inventory: ValidInventory,
  producerId: string,
  join: LogConsumerTupleJoin,
): ValidEvent | undefined {
  return inventory.producers.get(producerId)?.get(`${join.event}\0${join.eventVersion}`);
}
function projected(
  event: ValidEvent | undefined,
  ids: readonly string[],
): LogTupleComponent[] | undefined {
  if (!event) return undefined;
  const wanted = new Set(ids);
  const result = event.components.filter((component) => wanted.has(component.id));
  if (result.length !== ids.length) return undefined;
  for (const id of ids) {
    const component = result.find((candidate) => candidate.id === id);
    if (!component?.required) return undefined;
  }
  return result;
}
function sameIds(a: readonly LogTupleComponent[], b: readonly LogTupleComponent[]): boolean {
  return a.length === b.length && a.every((item) => b.some((other) => other.id === item.id));
}
function sameOrder(a: readonly LogTupleComponent[], b: readonly LogTupleComponent[]): boolean {
  return a.length === b.length && a.every((item, index) => item.id === b[index]?.id);
}

/** Compares only declared component identities and source coordinates; field values are never accepted. */
export function compareLogConsumerTupleOrder(
  input: LogConsumerTupleOrderInput,
): LogConsumerTupleOrderResult {
  if (!plain(input)) invalid();
  const before = validateInventory(input.before);
  const after = validateInventory(input.after);
  const consumers = validateConsumers(input.consumers);
  const diagnostics: Extract<LogConsumerTupleOrderDiagnostic, { consumerId: string }>[] = [];
  if (!before.complete || !after.complete)
    return {
      validatorVersion: LOG_CONSUMER_TUPLE_ORDER_VERSION,
      beforeVersion: before.version,
      afterVersion: after.version,
      status: 'inconclusive',
      evidenceCeiling: 'static_tool',
      diagnostics: [{ code: 'inconclusive' }],
    };

  for (const join of consumers) {
    const oldLeft = projected(eventFor(before, join.leftProducer, join), join.componentIds);
    const oldRight = projected(eventFor(before, join.rightProducer, join), join.componentIds);
    const newLeft = projected(eventFor(after, join.leftProducer, join), join.componentIds);
    const newRight = projected(eventFor(after, join.rightProducer, join), join.componentIds);
    if (
      !oldLeft ||
      !oldRight ||
      !newLeft ||
      !newRight ||
      !sameIds(newLeft, newRight) ||
      !sameOrder(oldLeft, oldRight) ||
      sameOrder(newLeft, newRight)
    )
      continue;
    if (diagnostics.length >= DIAGNOSTIC_LIMIT) invalid();
    const positions = newLeft.flatMap((left, index) => {
      const right = newRight[index]!;
      return left.id === right.id
        ? []
        : [
            {
              position: index + 1,
              leftComponentId: left.id,
              rightComponentId: right.id,
              left: { field: left.field, location: left.location },
              right: { field: right.field, location: right.location },
            },
          ];
    });
    diagnostics.push({
      code: 'field-order-changed',
      consumerId: join.id,
      schemaVersion: join.schemaVersion,
      event: join.event,
      eventVersion: join.eventVersion,
      leftProducer: join.leftProducer,
      rightProducer: join.rightProducer,
      positions,
    });
  }
  diagnostics.sort(
    (a, b) =>
      compare(a.consumerId, b.consumerId) ||
      compare(a.event, b.event) ||
      compare(a.eventVersion, b.eventVersion),
  );
  return {
    validatorVersion: LOG_CONSUMER_TUPLE_ORDER_VERSION,
    beforeVersion: before.version,
    afterVersion: after.version,
    status: 'complete',
    evidenceCeiling: 'static_tool',
    diagnostics,
  };
}
