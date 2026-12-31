/** Offline detection of field paths merged by an explicitly declared consumer join. */
export const LOG_FIELD_FLATTENING_COLLISIONS_VERSION = '1.0.0';

export interface LogFieldFlatteningEvent {
  readonly name: string;
  /** Complete canonical field inventory, with each path represented by its original segments. */
  readonly paths: readonly (readonly string[])[];
  readonly mapping: 'resolved' | 'escaped' | 'unresolved';
}

export interface LogFieldFlatteningConsumer {
  readonly id: string;
  readonly separator: string;
  readonly joinSemantics: 'unescaped';
  readonly events: readonly LogFieldFlatteningEvent[];
}

export interface LogFieldFlatteningInventory {
  readonly complete: boolean;
  readonly version: string;
  readonly sourceId: string;
  readonly consumers: readonly LogFieldFlatteningConsumer[];
}

export interface LogFieldFlatteningCollisionsInput {
  readonly before: LogFieldFlatteningInventory;
  readonly after: LogFieldFlatteningInventory;
}

export type LogFieldFlatteningCollisionsDiagnostic =
  | { readonly code: 'inconclusive' }
  | {
      readonly code: 'new-flattened-field-collision';
      readonly consumer: string;
      readonly event: string;
      readonly flattenedName: string;
      readonly paths: readonly (readonly string[])[];
    };

export interface LogFieldFlatteningCollisionsResult {
  readonly validatorVersion: typeof LOG_FIELD_FLATTENING_COLLISIONS_VERSION;
  readonly beforeVersion: string;
  readonly afterVersion: string;
  readonly beforeSourceId: string;
  readonly afterSourceId: string;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceCeiling: 'static_tool';
  readonly diagnostics: readonly LogFieldFlatteningCollisionsDiagnostic[];
}

const MAX_CONSUMERS = 100;
const MAX_EVENTS = 1_000;
const MAX_PATHS = 20_000;
const MAX_SEGMENTS = 16;
const MAX_DIAGNOSTICS = 20_000;
const ID_PATTERN = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/;
const VERSION_PATTERN = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/;

type Path = readonly string[];
interface EventData {
  readonly mapping: LogFieldFlatteningEvent['mapping'];
  readonly paths: readonly Path[];
}
interface ConsumerData {
  readonly separator: string;
  readonly events: Map<string, EventData>;
}
interface ValidInventory {
  readonly complete: boolean;
  readonly version: string;
  readonly sourceId: string;
  readonly consumers: Map<string, ConsumerData>;
}

function invalid(): never {
  throw new Error('invalid input');
}

function plainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function validateInventory(value: unknown): ValidInventory {
  if (
    !plainObject(value) ||
    typeof value.complete !== 'boolean' ||
    typeof value.version !== 'string' ||
    !VERSION_PATTERN.test(value.version) ||
    typeof value.sourceId !== 'string' ||
    !ID_PATTERN.test(value.sourceId) ||
    !Array.isArray(value.consumers) ||
    value.consumers.length > MAX_CONSUMERS
  )
    invalid();
  const consumers = new Map<string, ConsumerData>();
  let eventCount = 0;
  let pathCount = 0;
  for (const rawConsumer of value.consumers) {
    if (
      !plainObject(rawConsumer) ||
      typeof rawConsumer.id !== 'string' ||
      !ID_PATTERN.test(rawConsumer.id) ||
      consumers.has(rawConsumer.id) ||
      typeof rawConsumer.separator !== 'string' ||
      rawConsumer.separator.length < 1 ||
      rawConsumer.separator.length > 16 ||
      typeof rawConsumer.joinSemantics !== 'string' ||
      rawConsumer.joinSemantics !== 'unescaped' ||
      !Array.isArray(rawConsumer.events)
    )
      invalid();
    const events = new Map<string, EventData>();
    for (const rawEvent of rawConsumer.events) {
      if (
        ++eventCount > MAX_EVENTS ||
        !plainObject(rawEvent) ||
        typeof rawEvent.name !== 'string' ||
        !ID_PATTERN.test(rawEvent.name) ||
        events.has(rawEvent.name) ||
        !['resolved', 'escaped', 'unresolved'].includes(String(rawEvent.mapping)) ||
        !Array.isArray(rawEvent.paths)
      )
        invalid();
      const paths: Path[] = [];
      const seen = new Set<string>();
      for (const rawPath of rawEvent.paths) {
        if (
          ++pathCount > MAX_PATHS ||
          !Array.isArray(rawPath) ||
          rawPath.length < 1 ||
          rawPath.length > MAX_SEGMENTS ||
          rawPath.some(
            (segment) =>
              typeof segment !== 'string' ||
              segment.length < 1 ||
              segment.length > 256 ||
              [...segment].some((character) => {
                const code = character.charCodeAt(0);
                return code <= 0x1f || code === 0x7f;
              }),
          )
        )
          invalid();
        const path = [...rawPath] as string[];
        const key = JSON.stringify(path);
        if (seen.has(key)) invalid();
        seen.add(key);
        paths.push(path);
      }
      events.set(rawEvent.name, { mapping: rawEvent.mapping as EventData['mapping'], paths });
    }
    consumers.set(rawConsumer.id, { separator: rawConsumer.separator, events });
  }
  return { complete: value.complete, version: value.version, sourceId: value.sourceId, consumers };
}

function comparePath(a: Path, b: Path): number {
  for (let i = 0; i < Math.min(a.length, b.length); i += 1) {
    if (a[i]! < b[i]!) return -1;
    if (a[i]! > b[i]!) return 1;
  }
  return a.length - b.length;
}

function collisionGroups(event: EventData, separator: string): Map<string, Path[]> {
  const groups = new Map<string, Path[]>();
  for (const path of event.paths) {
    const flattenedName = path.join(separator);
    const group = groups.get(flattenedName) ?? [];
    group.push(path);
    groups.set(flattenedName, group);
  }
  for (const group of groups.values()) group.sort(comparePath);
  return new Map([...groups].filter(([, paths]) => paths.length > 1));
}

/** Compares bounded canonical inventories using only each consumer's declared unescaped join. */
export function compareLogFieldFlatteningCollisions(
  input: LogFieldFlatteningCollisionsInput,
): LogFieldFlatteningCollisionsResult {
  if (!plainObject(input)) invalid();
  const before = validateInventory(input.before);
  const after = validateInventory(input.after);
  const base = {
    validatorVersion:
      LOG_FIELD_FLATTENING_COLLISIONS_VERSION as typeof LOG_FIELD_FLATTENING_COLLISIONS_VERSION,
    beforeVersion: before.version,
    afterVersion: after.version,
    beforeSourceId: before.sourceId,
    afterSourceId: after.sourceId,
    evidenceCeiling: 'static_tool' as const,
  };
  if (
    !before.complete ||
    !after.complete ||
    [...before.consumers.values(), ...after.consumers.values()].some((consumer) =>
      [...consumer.events.values()].some((event) => event.mapping !== 'resolved'),
    )
  ) {
    return { ...base, status: 'inconclusive', diagnostics: [{ code: 'inconclusive' }] };
  }

  const diagnostics: LogFieldFlatteningCollisionsDiagnostic[] = [];
  for (const [consumerId, newConsumer] of after.consumers) {
    const oldConsumer = before.consumers.get(consumerId);
    for (const [eventName, newEvent] of newConsumer.events) {
      const newGroups = collisionGroups(newEvent, newConsumer.separator);
      const oldEvent =
        oldConsumer?.separator === newConsumer.separator
          ? oldConsumer.events.get(eventName)
          : undefined;
      const oldGroups = oldEvent
        ? collisionGroups(oldEvent, newConsumer.separator)
        : new Map<string, Path[]>();
      for (const [flattenedName, paths] of newGroups) {
        const oldPaths = new Set(
          (oldGroups.get(flattenedName) ?? []).map((path) => JSON.stringify(path)),
        );
        const introducesPair = paths.some((path, index) =>
          paths
            .slice(index + 1)
            .some(
              (other) =>
                !oldPaths.has(JSON.stringify(path)) || !oldPaths.has(JSON.stringify(other)),
            ),
        );
        if (!introducesPair) continue;
        diagnostics.push({
          code: 'new-flattened-field-collision',
          consumer: consumerId,
          event: eventName,
          flattenedName,
          paths,
        });
        if (diagnostics.length > MAX_DIAGNOSTICS) invalid();
      }
    }
  }
  diagnostics.sort((a, b) => {
    if (a.code !== 'new-flattened-field-collision' || b.code !== 'new-flattened-field-collision')
      return 0;
    return (
      a.consumer.localeCompare(b.consumer) ||
      a.event.localeCompare(b.event) ||
      a.flattenedName.localeCompare(b.flattenedName)
    );
  });
  return { ...base, status: 'complete', diagnostics };
}
