/** Offline comparison of producer dynamic map key domains against explicit consumer allowlists. */
export const LOG_CONSUMER_MAP_KEY_FIT_VERSION = '1.0.0';

export type LogMapKeyDomain =
  { readonly kind: 'finite'; readonly keys: readonly string[] } | { readonly kind: 'unrestricted' };

export interface LogProducerMapField {
  readonly path: readonly string[];
  readonly presence: 'required' | 'optional';
  /** null means unknown / no observation was supplied; 'unrestricted' is an explicit open key domain. */
  readonly keys: LogMapKeyDomain | null;
}

export interface LogConsumerMapKeyFitInventory {
  readonly complete: boolean;
  readonly contract: {
    readonly version: string;
    readonly events: readonly {
      readonly name: string;
      readonly complete: boolean;
      readonly fields: readonly LogProducerMapField[];
    }[];
  };
}

export interface LogConsumerMapKeyRequirement {
  readonly event: string;
  readonly path: readonly string[];
  readonly allowedKeys: readonly string[];
}

export interface LogConsumerMapKeyFitConsumer {
  readonly id: string;
  readonly schemaVersion: string;
  readonly requirements: readonly LogConsumerMapKeyRequirement[];
}

export interface LogConsumerMapKeyFitInput {
  readonly before: LogConsumerMapKeyFitInventory;
  readonly after: LogConsumerMapKeyFitInventory;
  readonly consumers: readonly LogConsumerMapKeyFitConsumer[];
}

export type LogConsumerMapKeyFitDiagnostic =
  | {
      readonly code: 'incomplete-event' | 'missing-observation';
      readonly consumerId: string;
      readonly schemaVersion: string;
      readonly event: string;
      readonly path: readonly string[];
    }
  | {
      readonly code: 'unrestricted-domain';
      readonly consumerId: string;
      readonly schemaVersion: string;
      readonly event: string;
      readonly path: readonly string[];
      readonly state: 'existing-mismatch' | 'newly-incompatible';
    }
  | {
      readonly code: 'unexpected-key';
      readonly consumerId: string;
      readonly schemaVersion: string;
      readonly event: string;
      readonly path: readonly string[];
      readonly key: string;
      readonly state: 'existing-mismatch' | 'newly-incompatible';
    };

export interface LogConsumerMapKeyFitResult {
  readonly validatorVersion: typeof LOG_CONSUMER_MAP_KEY_FIT_VERSION;
  readonly beforeVersion: string;
  readonly afterVersion: string;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceCeiling: 'static_tool';
  readonly diagnostics: readonly LogConsumerMapKeyFitDiagnostic[];
}

const MAX_EVENTS = 1_000;
const MAX_FIELDS = 10_000;
const MAX_CONSUMERS = 1_000;
const MAX_REQUIREMENTS = 10_000;
const MAX_KEYS = 1_000;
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
function comparePath(a: readonly string[], b: readonly string[]): number {
  for (let i = 0; i < Math.min(a.length, b.length); i += 1) {
    if (a[i]! < b[i]!) return -1;
    if (a[i]! > b[i]!) return 1;
  }
  return a.length - b.length;
}
function compareString(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
function pathKey(path: readonly string[]): string {
  return JSON.stringify(path);
}
function validateKeySet(value: unknown): ReadonlySet<string> {
  if (!Array.isArray(value) || value.length > MAX_KEYS) invalid();
  const keys = new Set<string>();
  for (const key of value) {
    if (typeof key !== 'string' || !IDENTIFIER.test(key) || keys.has(key)) invalid();
    keys.add(key);
  }
  return keys;
}

type ValidDomain =
  | { readonly kind: 'finite'; readonly keys: ReadonlySet<string> }
  | { readonly kind: 'unrestricted' }
  | null;

interface ValidField {
  readonly presence: 'required' | 'optional';
  readonly keys: ValidDomain;
}
interface ValidEvent {
  readonly complete: boolean;
  readonly fields: Map<string, ValidField>;
}
interface ValidInventory {
  readonly complete: boolean;
  readonly version: string;
  readonly events: Map<string, ValidEvent>;
}
interface ValidRequirement {
  readonly event: string;
  readonly path: readonly string[];
  readonly allowedKeys: ReadonlySet<string>;
}
interface ValidConsumer {
  readonly id: string;
  readonly schemaVersion: string;
  readonly requirements: readonly ValidRequirement[];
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
  let count = 0;
  for (const rawEvent of contract.events) {
    if (
      !plain(rawEvent) ||
      typeof rawEvent.name !== 'string' ||
      !IDENTIFIER.test(rawEvent.name) ||
      events.has(rawEvent.name) ||
      typeof rawEvent.complete !== 'boolean' ||
      !Array.isArray(rawEvent.fields)
    )
      invalid();
    const fields = new Map<string, ValidField>();
    for (const rawField of rawEvent.fields) {
      if (
        ++count > MAX_FIELDS ||
        !plain(rawField) ||
        !Array.isArray(rawField.path) ||
        rawField.path.length < 1 ||
        rawField.path.length > 8 ||
        rawField.path.some((part) => typeof part !== 'string' || !IDENTIFIER.test(part)) ||
        (rawField.presence !== 'required' && rawField.presence !== 'optional')
      )
        invalid();
      const key = pathKey(rawField.path as string[]);
      if (fields.has(key)) invalid();
      let keys: ValidDomain;
      if (rawField.keys === null) keys = null;
      else if (plain(rawField.keys) && rawField.keys.kind === 'unrestricted') {
        keys = { kind: 'unrestricted' };
      } else if (plain(rawField.keys) && rawField.keys.kind === 'finite') {
        keys = { kind: 'finite', keys: validateKeySet(rawField.keys.keys) };
      } else {
        invalid();
      }
      fields.set(key, { presence: rawField.presence, keys });
    }
    events.set(rawEvent.name, { complete: rawEvent.complete, fields });
  }
  return { complete: value.complete, version: contract.version, events };
}

function validateConsumers(value: unknown): readonly ValidConsumer[] {
  if (!Array.isArray(value) || value.length > MAX_CONSUMERS) invalid();
  const ids = new Set<string>();
  const validated: ValidConsumer[] = [];
  let count = 0;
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
    const seen = new Set<string>();
    const requirements: ValidRequirement[] = [];
    for (const requirement of consumer.requirements) {
      if (
        ++count > MAX_REQUIREMENTS ||
        !plain(requirement) ||
        typeof requirement.event !== 'string' ||
        !IDENTIFIER.test(requirement.event) ||
        !Array.isArray(requirement.path) ||
        requirement.path.length < 1 ||
        requirement.path.length > 8 ||
        requirement.path.some((part) => typeof part !== 'string' || !IDENTIFIER.test(part))
      )
        invalid();
      const path = [...(requirement.path as string[])];
      const key = `${requirement.event}\0${pathKey(path)}`;
      if (seen.has(key)) invalid();
      seen.add(key);
      requirements.push({
        event: requirement.event,
        path,
        allowedKeys: validateKeySet(requirement.allowedKeys),
      });
    }
    validated.push({ id: consumer.id, schemaVersion: consumer.schemaVersion, requirements });
  }
  return validated;
}

function isDomainIncompatible(
  domain: Exclude<ValidDomain, null>,
  allowedKeys: ReadonlySet<string>,
): boolean {
  if (domain.kind === 'unrestricted') return true;
  for (const key of domain.keys) {
    if (!allowedKeys.has(key)) return true;
  }
  return false;
}

/** Compares only explicit map key declarations and consumer allowlists; no logs or patterns are evaluated. */
export function compareLogConsumerMapKeyFit(
  input: LogConsumerMapKeyFitInput,
): LogConsumerMapKeyFitResult {
  if (!plain(input)) invalid();
  const before = validateInventory(input.before);
  const after = validateInventory(input.after);
  const consumers = validateConsumers(input.consumers);
  const diagnostics: LogConsumerMapKeyFitDiagnostic[] = [];
  const push = (diagnostic: LogConsumerMapKeyFitDiagnostic) => {
    if (diagnostics.length >= MAX_DIAGNOSTICS) invalid();
    diagnostics.push(diagnostic);
  };
  for (const consumer of consumers)
    for (const requirement of consumer.requirements) {
      const identity = {
        consumerId: consumer.id,
        schemaVersion: consumer.schemaVersion,
        event: requirement.event,
        path: [...requirement.path],
      };
      const oldEvent = before.events.get(requirement.event);
      const newEvent = after.events.get(requirement.event);
      if (
        (oldEvent && !oldEvent.complete) ||
        (newEvent && !newEvent.complete) ||
        ((!oldEvent || !newEvent) && (!before.complete || !after.complete))
      ) {
        push({ code: 'incomplete-event', ...identity });
        continue;
      }
      const oldField = oldEvent?.fields.get(pathKey(requirement.path));
      const newField = newEvent?.fields.get(pathKey(requirement.path));
      if (!oldField || !newField || oldField.keys === null || newField.keys === null) {
        push({ code: 'missing-observation', ...identity });
        continue;
      }
      if (newField.keys.kind === 'unrestricted') {
        push({
          code: 'unrestricted-domain',
          ...identity,
          state: isDomainIncompatible(oldField.keys, requirement.allowedKeys)
            ? 'existing-mismatch'
            : 'newly-incompatible',
        });
        continue;
      }
      for (const key of newField.keys.keys) {
        if (requirement.allowedKeys.has(key)) continue;
        const alreadyPermitted =
          oldField.keys.kind === 'unrestricted' || oldField.keys.keys.has(key);
        push({
          code: 'unexpected-key',
          ...identity,
          key,
          state: alreadyPermitted ? 'existing-mismatch' : 'newly-incompatible',
        });
      }
    }
  diagnostics.sort(
    (a, b) =>
      compareString(a.event, b.event) ||
      comparePath(a.path, b.path) ||
      compareString(a.consumerId, b.consumerId) ||
      compareString(a.schemaVersion, b.schemaVersion) ||
      compareString(a.code, b.code) ||
      compareString('key' in a ? a.key : '', 'key' in b ? b.key : ''),
  );
  const status = diagnostics.some(
    (item) => item.code === 'incomplete-event' || item.code === 'missing-observation',
  )
    ? 'inconclusive'
    : 'complete';
  return {
    validatorVersion: LOG_CONSUMER_MAP_KEY_FIT_VERSION,
    beforeVersion: before.version,
    afterVersion: after.version,
    status,
    evidenceCeiling: 'static_tool',
    diagnostics,
  };
}
