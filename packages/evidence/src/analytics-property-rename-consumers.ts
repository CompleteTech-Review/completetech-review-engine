/** Offline comparison of producer event properties with pinned consumer projections. */
export const ANALYTICS_PROPERTY_RENAME_CONSUMERS_VERSION = '1.0.0';

export interface AnalyticsPropertyInventory {
  readonly version: string;
  readonly events: readonly { readonly event: string; readonly properties: readonly string[] }[];
}

export interface AnalyticsPropertyRenameConsumerField {
  readonly field: string;
  /** Names are independent accepted alternatives for this logical field. */
  readonly acceptedNames: readonly string[];
}

export interface AnalyticsPropertyRenameConsumerProjection {
  readonly consumer: string;
  readonly version: string;
  readonly event: string;
  readonly fields: readonly AnalyticsPropertyRenameConsumerField[];
}

export interface AnalyticsPropertyRenameConsumersInput {
  readonly before: { readonly complete: boolean; readonly inventory: AnalyticsPropertyInventory };
  readonly after: { readonly complete: boolean; readonly inventory: AnalyticsPropertyInventory };
  readonly consumers: readonly AnalyticsPropertyRenameConsumerProjection[];
}

export interface AnalyticsPropertyRenameConsumerLoss {
  readonly consumer: string;
  readonly consumerVersion: string;
  readonly event: string;
  readonly field: string;
  readonly previouslyMatchingNames: readonly string[];
  readonly evidenceLevel: 'model_inferred';
}

export type AnalyticsPropertyRenameConsumersDiagnostic =
  | {
      readonly code: 'incomplete-inventory';
      readonly side: 'before' | 'after';
      readonly evidenceLevel: 'model_inferred';
    }
  | {
      readonly code: 'unresolved-producer-event';
      readonly event: string;
      readonly evidenceLevel: 'model_inferred';
    };

export interface AnalyticsPropertyRenameConsumersResult {
  readonly validatorVersion: typeof ANALYTICS_PROPERTY_RENAME_CONSUMERS_VERSION;
  readonly beforeVersion: string;
  readonly afterVersion: string;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly losses: readonly AnalyticsPropertyRenameConsumerLoss[];
  readonly diagnostics: readonly AnalyticsPropertyRenameConsumersDiagnostic[];
}

const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_.-]{0,127}$/;
const VERSION = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/;
const EVENT_LIMIT = 1_000;
const PROPERTY_LIMIT = 10_000;
const CONSUMER_LIMIT = 1_000;
const FIELD_LIMIT = 10_000;
const NAME_LIMIT = 10_000;
const OUTPUT_LIMIT = 20_000;

function fail(): never {
  throw new Error('invalid input');
}
function object(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}
function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

type NormalizedInventory = { complete: boolean; version: string; events: Map<string, Set<string>> };
function validateInventory(value: unknown): NormalizedInventory {
  if (!object(value) || typeof value.complete !== 'boolean' || !object(value.inventory)) fail();
  const inventory = value.inventory;
  if (
    typeof inventory.version !== 'string' ||
    !VERSION.test(inventory.version) ||
    !Array.isArray(inventory.events) ||
    inventory.events.length > EVENT_LIMIT
  )
    fail();
  const events = new Map<string, Set<string>>();
  let count = 0;
  for (const item of inventory.events) {
    if (
      !object(item) ||
      typeof item.event !== 'string' ||
      !IDENTIFIER.test(item.event) ||
      events.has(item.event) ||
      !Array.isArray(item.properties)
    )
      fail();
    const properties = new Set<string>();
    for (const property of item.properties) {
      if (
        ++count > PROPERTY_LIMIT ||
        typeof property !== 'string' ||
        !IDENTIFIER.test(property) ||
        properties.has(property)
      )
        fail();
      properties.add(property);
    }
    events.set(item.event, properties);
  }
  return { complete: value.complete, version: inventory.version, events };
}

function validateConsumers(value: unknown): AnalyticsPropertyRenameConsumerProjection[] {
  if (!Array.isArray(value) || value.length > CONSUMER_LIMIT) fail();
  const keys = new Set<string>();
  let fields = 0;
  let names = 0;
  const result: AnalyticsPropertyRenameConsumerProjection[] = [];
  for (const item of value) {
    if (
      !object(item) ||
      typeof item.consumer !== 'string' ||
      !IDENTIFIER.test(item.consumer) ||
      typeof item.version !== 'string' ||
      !VERSION.test(item.version) ||
      typeof item.event !== 'string' ||
      !IDENTIFIER.test(item.event) ||
      !Array.isArray(item.fields)
    )
      fail();
    const key = `${item.event}\0${item.consumer}`;
    if (keys.has(key)) fail();
    keys.add(key);
    const fieldIds = new Set<string>();
    const normalizedFields: AnalyticsPropertyRenameConsumerField[] = [];
    for (const field of item.fields) {
      if (
        ++fields > FIELD_LIMIT ||
        !object(field) ||
        typeof field.field !== 'string' ||
        !IDENTIFIER.test(field.field) ||
        fieldIds.has(field.field) ||
        !Array.isArray(field.acceptedNames) ||
        field.acceptedNames.length === 0
      )
        fail();
      fieldIds.add(field.field);
      const acceptedNames = new Set<string>();
      for (const name of field.acceptedNames) {
        if (
          ++names > NAME_LIMIT ||
          typeof name !== 'string' ||
          !IDENTIFIER.test(name) ||
          acceptedNames.has(name)
        )
          fail();
        acceptedNames.add(name);
      }
      normalizedFields.push({ field: field.field, acceptedNames: [...acceptedNames] });
    }
    result.push({
      consumer: item.consumer,
      version: item.version,
      event: item.event,
      fields: normalizedFields,
    });
  }
  return result;
}

/** Reports a regression only when a field matched before and has no accepted name after. */
export function compareAnalyticsPropertyRenameConsumers(
  input: AnalyticsPropertyRenameConsumersInput,
): AnalyticsPropertyRenameConsumersResult {
  if (!object(input)) fail();
  const before = validateInventory(input.before);
  const after = validateInventory(input.after);
  const consumers = validateConsumers(input.consumers);
  const diagnostics: AnalyticsPropertyRenameConsumersDiagnostic[] = [];
  if (!before.complete)
    diagnostics.push({
      code: 'incomplete-inventory',
      side: 'before',
      evidenceLevel: 'model_inferred',
    });
  if (!after.complete)
    diagnostics.push({
      code: 'incomplete-inventory',
      side: 'after',
      evidenceLevel: 'model_inferred',
    });
  const losses: AnalyticsPropertyRenameConsumerLoss[] = [];
  if (before.complete && after.complete) {
    for (const projection of consumers) {
      const oldProperties = before.events.get(projection.event);
      const newProperties = after.events.get(projection.event);
      if (!oldProperties || !newProperties) {
        if (!newProperties)
          diagnostics.push({
            code: 'unresolved-producer-event',
            event: projection.event,
            evidenceLevel: 'model_inferred',
          });
        continue;
      }
      for (const field of projection.fields) {
        const previouslyMatchingNames = field.acceptedNames
          .filter((name) => oldProperties.has(name))
          .sort(compare);
        if (
          previouslyMatchingNames.length === 0 ||
          field.acceptedNames.some((name) => newProperties.has(name))
        )
          continue;
        if (losses.length >= OUTPUT_LIMIT) fail();
        losses.push({
          consumer: projection.consumer,
          consumerVersion: projection.version,
          event: projection.event,
          field: field.field,
          previouslyMatchingNames,
          evidenceLevel: 'model_inferred',
        });
      }
    }
  }
  losses.sort(
    (a, b) =>
      compare(a.event, b.event) || compare(a.consumer, b.consumer) || compare(a.field, b.field),
  );
  diagnostics.sort(
    (a, b) =>
      compare(a.code, b.code) ||
      compare('event' in a ? a.event : a.side, 'event' in b ? b.event : b.side),
  );
  if (diagnostics.length > OUTPUT_LIMIT) fail();
  return {
    validatorVersion: ANALYTICS_PROPERTY_RENAME_CONSUMERS_VERSION,
    beforeVersion: before.version,
    afterVersion: after.version,
    status: diagnostics.length ? 'inconclusive' : 'complete',
    evidenceLevel: 'model_inferred',
    losses,
    diagnostics,
  };
}
