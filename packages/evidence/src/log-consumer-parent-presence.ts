/** Offline comparison of explicit consumer paths through versioned log schemas. */
export const LOG_CONSUMER_PARENT_PRESENCE_VERSION = '1.0.0';

export interface LogConsumerParentPresenceField {
  readonly path: readonly string[];
  readonly required: boolean;
}

export interface LogConsumerParentPresenceInventory {
  readonly complete: boolean;
  readonly contract: {
    readonly version: string;
    readonly events: readonly {
      readonly name: string;
      readonly complete: boolean;
      readonly fields: readonly LogConsumerParentPresenceField[];
    }[];
  };
}

export interface LogConsumerParentPresenceRequirement {
  readonly event: string;
  readonly path: readonly string[];
  readonly requiresPresence: boolean;
}

export interface LogConsumerParentPresenceConsumer {
  readonly id: string;
  readonly schemaVersion: string;
  readonly requirements: readonly LogConsumerParentPresenceRequirement[];
}

export interface LogConsumerParentPresenceInput {
  readonly before: LogConsumerParentPresenceInventory;
  readonly after: LogConsumerParentPresenceInventory;
  readonly consumers: readonly LogConsumerParentPresenceConsumer[];
}

export type LogConsumerParentPresenceDiagnostic =
  | { readonly code: 'inconclusive'; readonly event?: string; readonly path?: readonly string[] }
  | {
      readonly code: 'newly-optional-ancestor';
      readonly consumerId: string;
      readonly schemaVersion: string;
      readonly event: string;
      readonly path: readonly string[];
      readonly ancestorPath: readonly string[];
    };

export interface LogConsumerParentPresenceResult {
  readonly validatorVersion: typeof LOG_CONSUMER_PARENT_PRESENCE_VERSION;
  readonly beforeVersion: string;
  readonly afterVersion: string;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceCeiling: 'static_tool';
  readonly diagnostics: readonly LogConsumerParentPresenceDiagnostic[];
}

const MAX_EVENTS = 1_000;
const MAX_FIELDS = 10_000;
const MAX_CONSUMERS = 1_000;
const MAX_REQUIREMENTS = 10_000;
const MAX_DIAGNOSTICS = 20_000;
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
function pathKey(path: readonly string[]): string {
  return JSON.stringify(path);
}
function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
function comparePaths(a: readonly string[], b: readonly string[]): number {
  for (let index = 0; index < Math.min(a.length, b.length); index += 1) {
    const compared = compareStrings(a[index]!, b[index]!);
    if (compared) return compared;
  }
  return a.length - b.length;
}

interface ValidEvent {
  readonly complete: boolean;
  readonly fields: Map<string, boolean>;
}
interface ValidInventory {
  readonly complete: boolean;
  readonly version: string;
  readonly events: Map<string, ValidEvent>;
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
  const events = new Map<string, ValidEvent>();
  let fieldCount = 0;
  for (const event of contract.events) {
    if (
      !plain(event) ||
      typeof event.name !== 'string' ||
      !IDENTIFIER.test(event.name) ||
      events.has(event.name) ||
      typeof event.complete !== 'boolean' ||
      !Array.isArray(event.fields)
    )
      invalid();
    const fields = new Map<string, boolean>();
    for (const field of event.fields) {
      if (
        ++fieldCount > MAX_FIELDS ||
        !plain(field) ||
        !Array.isArray(field.path) ||
        field.path.length < 1 ||
        field.path.length > 8 ||
        field.path.some((part) => typeof part !== 'string' || !IDENTIFIER.test(part)) ||
        typeof field.required !== 'boolean'
      )
        invalid();
      const key = pathKey(field.path as string[]);
      if (fields.has(key)) invalid();
      fields.set(key, field.required);
    }
    events.set(event.name, { complete: event.complete, fields });
  }
  return { complete: value.complete, version: contract.version, events };
}

function validateConsumers(value: unknown): readonly LogConsumerParentPresenceConsumer[] {
  if (!Array.isArray(value) || value.length > MAX_CONSUMERS) invalid();
  const ids = new Set<string>();
  let requirementCount = 0;
  for (const consumer of value) {
    if (
      !plain(consumer) ||
      typeof consumer.id !== 'string' ||
      !IDENTIFIER.test(consumer.id) ||
      ids.has(consumer.id) ||
      typeof consumer.schemaVersion !== 'string' ||
      !VERSION.test(consumer.schemaVersion) ||
      !Array.isArray(consumer.requirements)
    )
      invalid();
    ids.add(consumer.id);
    const requirements = new Set<string>();
    for (const requirement of consumer.requirements) {
      if (
        ++requirementCount > MAX_REQUIREMENTS ||
        !plain(requirement) ||
        typeof requirement.event !== 'string' ||
        !IDENTIFIER.test(requirement.event) ||
        !Array.isArray(requirement.path) ||
        requirement.path.length < 1 ||
        requirement.path.length > 8 ||
        requirement.path.some((part) => typeof part !== 'string' || !IDENTIFIER.test(part)) ||
        typeof requirement.requiresPresence !== 'boolean'
      )
        invalid();
      const key = `${requirement.event}\0${pathKey(requirement.path as string[])}`;
      if (requirements.has(key)) invalid();
      requirements.add(key);
    }
  }
  return value as readonly LogConsumerParentPresenceConsumer[];
}

/** Checks explicit caller requirements only; no sample logs or inferred consumer behavior. */
export function compareLogConsumerParentPresence(
  input: LogConsumerParentPresenceInput,
): LogConsumerParentPresenceResult {
  if (!plain(input)) invalid();
  const before = validateInventory(input.before);
  const after = validateInventory(input.after);
  const consumers = validateConsumers(input.consumers);
  if (!before.complete || !after.complete) {
    return {
      validatorVersion: LOG_CONSUMER_PARENT_PRESENCE_VERSION,
      beforeVersion: before.version,
      afterVersion: after.version,
      status: 'inconclusive',
      evidenceCeiling: 'static_tool',
      diagnostics: [{ code: 'inconclusive' }],
    };
  }

  const diagnostics: LogConsumerParentPresenceDiagnostic[] = [];
  for (const consumer of consumers) {
    for (const requirement of consumer.requirements) {
      if (!requirement.requiresPresence) continue;
      const oldEvent = before.events.get(requirement.event);
      const newEvent = after.events.get(requirement.event);
      if (!oldEvent || !newEvent || !oldEvent.complete || !newEvent.complete) {
        diagnostics.push({
          code: 'inconclusive',
          event: requirement.event,
          path: [...requirement.path],
        });
        continue;
      }
      const oldLeaf = oldEvent.fields.get(pathKey(requirement.path));
      const newLeaf = newEvent.fields.get(pathKey(requirement.path));
      if (oldLeaf === undefined || newLeaf === undefined) {
        diagnostics.push({
          code: 'inconclusive',
          event: requirement.event,
          path: [...requirement.path],
        });
        continue;
      }
      // Direct leaf changes/removals belong to the nested-field comparator.
      if (!oldLeaf || !newLeaf) continue;
      const ancestors: {
        readonly path: string[];
        readonly before: boolean;
        readonly after: boolean;
      }[] = [];
      for (let depth = 1; depth < requirement.path.length; depth += 1) {
        const prefix = requirement.path.slice(0, depth);
        const oldRequired = oldEvent.fields.get(pathKey(prefix));
        const newRequired = newEvent.fields.get(pathKey(prefix));
        if (oldRequired === undefined || newRequired === undefined) {
          ancestors.length = 0;
          break;
        }
        ancestors.push({ path: prefix, before: oldRequired, after: newRequired });
      }
      if (ancestors.length !== requirement.path.length - 1) {
        diagnostics.push({
          code: 'inconclusive',
          event: requirement.event,
          path: [...requirement.path],
        });
        continue;
      }
      if (ancestors.some((ancestor) => !ancestor.before)) continue;
      const newlyOptional = ancestors.find((ancestor) => !ancestor.after);
      if (newlyOptional)
        diagnostics.push({
          code: 'newly-optional-ancestor',
          consumerId: consumer.id,
          schemaVersion: consumer.schemaVersion,
          event: requirement.event,
          path: [...requirement.path],
          ancestorPath: newlyOptional.path,
        });
      if (diagnostics.length > MAX_DIAGNOSTICS) invalid();
    }
  }
  diagnostics.sort((a, b) => {
    if (a.code === 'inconclusive' || b.code === 'inconclusive') {
      return a.code === b.code
        ? compareStrings(a.event ?? '', b.event ?? '') || comparePaths(a.path ?? [], b.path ?? [])
        : compareStrings(a.code, b.code);
    }
    return (
      compareStrings(a.event, b.event) ||
      comparePaths(a.path, b.path) ||
      compareStrings(a.consumerId, b.consumerId) ||
      comparePaths(a.ancestorPath, b.ancestorPath)
    );
  });
  return {
    validatorVersion: LOG_CONSUMER_PARENT_PRESENCE_VERSION,
    beforeVersion: before.version,
    afterVersion: after.version,
    status: diagnostics.some((diagnostic) => diagnostic.code === 'inconclusive')
      ? 'inconclusive'
      : 'complete',
    evidenceCeiling: 'static_tool',
    diagnostics,
  };
}
