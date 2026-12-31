import type { StructuredLogContract } from './structured-log-contract.js';

/** Offline comparison of caller-supplied structured-log discriminator declarations. */
export const LOG_DISCRIMINATOR_COLLISIONS_VERSION = '1.0.0';

export interface LogDiscriminatorProducer {
  readonly streamId: string;
  readonly eventIdentity: string;
  readonly eventName: string;
  readonly discriminatorField: string;
  readonly value:
    { readonly kind: 'unknown' } | { readonly kind: 'known'; readonly value: string | number };
  readonly location: { readonly path: string; readonly line: number };
}

export interface LogDiscriminatorInventory {
  readonly complete: boolean;
  readonly contract: StructuredLogContract;
  readonly producers: readonly LogDiscriminatorProducer[];
}

export interface LogDiscriminatorCollisionsInput {
  readonly before: LogDiscriminatorInventory;
  readonly after: LogDiscriminatorInventory;
}

export interface LogDiscriminatorCollision {
  readonly streamId: string;
  readonly discriminatorField: string;
  readonly valueType: 'string' | 'number';
  readonly value: string | number;
  readonly events: readonly {
    readonly eventIdentity: string;
    readonly eventName: string;
    readonly locations: readonly { readonly path: string; readonly line: number }[];
  }[];
}

export interface LogDiscriminatorUncertainty {
  readonly reason: 'dynamic-value' | 'incomplete-schema';
  readonly streamId?: string;
  readonly eventIdentity?: string;
  readonly eventName?: string;
  readonly location?: { readonly path: string; readonly line: number };
}

export interface LogDiscriminatorCollisionsResult {
  readonly validatorVersion: typeof LOG_DISCRIMINATOR_COLLISIONS_VERSION;
  readonly beforeVersion: string;
  readonly afterVersion: string;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceCeiling: 'static_tool';
  readonly collisions: readonly LogDiscriminatorCollision[];
  readonly uncertainties: readonly LogDiscriminatorUncertainty[];
}

const EVENT_LIMIT = 1_000;
const PRODUCER_LIMIT = 10_000;
const FIELD_LIMIT = 10_000;
const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_.-]{0,127}$/;
const VERSION = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/;

function fail(): never {
  throw new Error('invalid input');
}

function plain(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function cmp(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function validLocation(value: unknown): value is { path: string; line: number } {
  return (
    plain(value) &&
    typeof value.path === 'string' &&
    value.path.length <= 512 &&
    /^(?!\/)(?!.*(?:^|\/)\.\.(?:\/|$))[A-Za-z0-9_./-]+$/.test(value.path) &&
    Number.isSafeInteger(value.line) &&
    (value.line as number) > 0
  );
}

interface ValidInventory {
  readonly complete: boolean;
  readonly version: string;
  readonly events: Map<
    string,
    Map<string, { type: 'string' | 'number' | 'boolean'; required: boolean; nullable: boolean }>
  >;
  readonly producers: readonly LogDiscriminatorProducer[];
}

function validate(inventory: LogDiscriminatorInventory): ValidInventory {
  if (!plain(inventory) || typeof inventory.complete !== 'boolean' || !plain(inventory.contract))
    fail();
  const contract = inventory.contract;
  if (
    typeof contract.version !== 'string' ||
    !VERSION.test(contract.version) ||
    !Array.isArray(contract.events) ||
    contract.events.length > EVENT_LIMIT ||
    !Array.isArray(inventory.producers) ||
    inventory.producers.length > PRODUCER_LIMIT
  )
    fail();

  const events = new Map<
    string,
    Map<string, { type: 'string' | 'number' | 'boolean'; required: boolean; nullable: boolean }>
  >();
  let fields = 0;
  for (const event of contract.events) {
    if (
      !plain(event) ||
      typeof event.name !== 'string' ||
      !IDENTIFIER.test(event.name) ||
      events.has(event.name) ||
      !Array.isArray(event.fields)
    )
      fail();
    const declared = new Map<
      string,
      { type: 'string' | 'number' | 'boolean'; required: boolean; nullable: boolean }
    >();
    for (const field of event.fields) {
      if (
        ++fields > FIELD_LIMIT ||
        !plain(field) ||
        typeof field.name !== 'string' ||
        !IDENTIFIER.test(field.name) ||
        declared.has(field.name) ||
        typeof field.type !== 'string' ||
        !['string', 'number', 'boolean'].includes(field.type) ||
        typeof field.required !== 'boolean' ||
        typeof field.nullable !== 'boolean'
      )
        fail();
      declared.set(field.name, {
        type: field.type as 'string' | 'number' | 'boolean',
        required: field.required,
        nullable: field.nullable,
      });
    }
    events.set(event.name, declared);
  }

  const seen = new Map<string, string>();
  const producers: LogDiscriminatorProducer[] = [];
  for (const producer of inventory.producers) {
    if (
      !plain(producer) ||
      typeof producer.streamId !== 'string' ||
      !IDENTIFIER.test(producer.streamId) ||
      typeof producer.eventIdentity !== 'string' ||
      !IDENTIFIER.test(producer.eventIdentity) ||
      typeof producer.eventName !== 'string' ||
      !IDENTIFIER.test(producer.eventName) ||
      typeof producer.discriminatorField !== 'string' ||
      !IDENTIFIER.test(producer.discriminatorField) ||
      !validLocation(producer.location) ||
      !plain(producer.value)
    )
      fail();
    if (
      producer.value.kind !== 'unknown' &&
      (producer.value.kind !== 'known' ||
        !('value' in producer.value) ||
        !(
          typeof producer.value.value === 'string' ||
          (typeof producer.value.value === 'number' && Number.isFinite(producer.value.value))
        ))
    )
      fail();
    const duplicateKey = JSON.stringify([
      producer.streamId,
      producer.eventIdentity,
      producer.location.path,
      producer.location.line,
    ]);
    const record = JSON.stringify(producer);
    const previous = seen.get(duplicateKey);
    if (previous !== undefined) {
      if (previous !== record) fail();
      continue;
    }
    seen.set(duplicateKey, record);
    producers.push(producer as unknown as LogDiscriminatorProducer);
  }
  return { complete: inventory.complete, version: contract.version, events, producers };
}

function groupKey(
  streamId: string,
  field: string,
  type: 'string' | 'number',
  value: string | number,
): string {
  return JSON.stringify([streamId, field, type, value]);
}

function groups(inventory: ValidInventory): Map<string, LogDiscriminatorCollision> {
  const grouped = new Map<
    string,
    Map<string, { eventName: string; locations: Map<string, { path: string; line: number }> }>
  >();
  for (const producer of inventory.producers) {
    if (producer.value.kind !== 'known') continue;
    const event = inventory.events.get(producer.eventName);
    const field = event?.get(producer.discriminatorField);
    if (
      field === undefined ||
      !field.required ||
      field.nullable ||
      field.type !== typeof producer.value.value
    )
      continue;
    const type = typeof producer.value.value as 'string' | 'number';
    const key = groupKey(
      producer.streamId,
      producer.discriminatorField,
      type,
      producer.value.value,
    );
    let events = grouped.get(key);
    if (!events) grouped.set(key, (events = new Map()));
    let item = events.get(producer.eventIdentity);
    if (!item)
      events.set(
        producer.eventIdentity,
        (item = { eventName: producer.eventName, locations: new Map() }),
      );
    const loc = { path: producer.location.path, line: producer.location.line };
    item.locations.set(JSON.stringify([loc.path, loc.line]), loc);
  }
  const result = new Map<string, LogDiscriminatorCollision>();
  for (const [key, items] of grouped) {
    if (items.size < 2) continue;
    const [streamId, discriminatorField, valueType, value] = JSON.parse(key) as [
      string,
      string,
      'string' | 'number',
      string | number,
    ];
    const events = [...items]
      .map(([eventIdentity, item]) => ({
        eventIdentity,
        eventName: item.eventName,
        locations: [...item.locations.values()].sort(
          (a, b) => cmp(a.path, b.path) || a.line - b.line,
        ),
      }))
      .sort((a, b) => cmp(a.eventIdentity, b.eventIdentity) || cmp(a.eventName, b.eventName));
    result.set(key, { streamId, discriminatorField, valueType, value, events });
  }
  return result;
}

/** Reports only newly ambiguous, typed discriminator groups from bounded declarations. */
export function compareLogDiscriminatorCollisions(
  input: LogDiscriminatorCollisionsInput,
): LogDiscriminatorCollisionsResult {
  if (!plain(input)) fail();
  const before = validate(input.before);
  const after = validate(input.after);
  const uncertainties: LogDiscriminatorUncertainty[] = [];
  for (const inventory of [before, after]) {
    if (!inventory.complete) uncertainties.push({ reason: 'incomplete-schema' });
    for (const producer of inventory.producers) {
      const event = inventory.events.get(producer.eventName);
      const field = event?.get(producer.discriminatorField);
      if (
        !event ||
        field === undefined ||
        !field.required ||
        field.nullable ||
        (producer.value.kind === 'known' && field.type !== typeof producer.value.value)
      ) {
        uncertainties.push({
          reason: 'incomplete-schema',
          streamId: producer.streamId,
          eventIdentity: producer.eventIdentity,
          eventName: producer.eventName,
          location: producer.location,
        });
      } else if (producer.value.kind === 'unknown') {
        uncertainties.push({
          reason: 'dynamic-value',
          streamId: producer.streamId,
          eventIdentity: producer.eventIdentity,
          eventName: producer.eventName,
          location: producer.location,
        });
      }
    }
  }
  const oldGroups = groups(before);
  const newGroups = groups(after);
  const collisions = [...newGroups]
    .filter(([key, group]) => {
      const old = oldGroups.get(key);
      return (
        !old ||
        group.events.some(
          (event) => !old.events.some((prior) => prior.eventIdentity === event.eventIdentity),
        )
      );
    })
    .map(([, group]) => group)
    .sort(
      (a, b) =>
        cmp(a.streamId, b.streamId) ||
        cmp(a.discriminatorField, b.discriminatorField) ||
        cmp(a.valueType, b.valueType) ||
        cmp(String(a.value), String(b.value)),
    );
  uncertainties.sort(
    (a, b) =>
      cmp(a.reason, b.reason) ||
      cmp(a.streamId ?? '', b.streamId ?? '') ||
      cmp(a.eventIdentity ?? '', b.eventIdentity ?? '') ||
      cmp(a.eventName ?? '', b.eventName ?? '') ||
      cmp(a.location?.path ?? '', b.location?.path ?? '') ||
      (a.location?.line ?? 0) - (b.location?.line ?? 0),
  );
  return {
    validatorVersion: LOG_DISCRIMINATOR_COLLISIONS_VERSION,
    beforeVersion: before.version,
    afterVersion: after.version,
    status: uncertainties.length ? 'inconclusive' : 'complete',
    evidenceCeiling: 'static_tool',
    collisions,
    uncertainties,
  };
}
