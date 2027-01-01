/** Offline check joining consumer discriminator-to-decoder mappings with event variant inventories. */
import { createHash } from 'node:crypto';
import type { LogConsumerVariantInventory } from './log-consumer-field-cooccurrence.js';
import type { LogFieldContract } from './structured-log-contract.js';

export const LOG_CONSUMER_VARIANT_DISPATCH_VERSION = '1.0.0';

export type LogDiscriminatorLiteral = string | number | boolean;

export interface LogConsumerVariantBinding {
  readonly event: string;
  readonly variantId: string;
  readonly discriminatorField: string;
  readonly literal: LogDiscriminatorLiteral;
}

export interface LogConsumerVariantDispatchInventory extends LogConsumerVariantInventory {
  readonly bindings: readonly LogConsumerVariantBinding[];
}

export interface LogConsumerVariantDecoder {
  readonly id: string;
  /** Every field that must be required and non-nullable in the selected variant. */
  readonly requiredFields: readonly string[];
}

export interface LogConsumerVariantCase {
  readonly literal: LogDiscriminatorLiteral;
  readonly decoderId: string;
}

export interface LogConsumerVariantDispatchRule {
  readonly event: string;
  readonly discriminatorField: string;
  readonly cases: readonly LogConsumerVariantCase[];
  readonly fallbackDecoderId?: string;
}

export interface LogConsumerVariantDispatchConsumer {
  readonly id: string;
  readonly schemaVersion: string;
  readonly decoders: readonly LogConsumerVariantDecoder[];
  readonly dispatches: readonly LogConsumerVariantDispatchRule[];
}

export interface LogConsumerVariantDispatchInput {
  readonly before: LogConsumerVariantDispatchInventory;
  readonly after: LogConsumerVariantDispatchInventory;
  readonly consumers: readonly LogConsumerVariantDispatchConsumer[];
}

export type LogConsumerVariantDispatchDiagnostic =
  | { readonly code: 'inconclusive' }
  | {
      readonly code: 'ambiguous-discriminator';
      readonly consumerId: string;
      readonly schemaVersion: string;
      readonly event: string;
      readonly discriminatorField: string;
      readonly decoderId: string;
      readonly route: 'case' | 'fallback';
      readonly literalType: 'string' | 'number' | 'boolean';
      readonly literalDigest: string;
      readonly variantIds: readonly string[];
      readonly state: 'existing-mismatch' | 'newly-incompatible';
    }
  | {
      readonly code: 'missing-required-fields';
      readonly consumerId: string;
      readonly schemaVersion: string;
      readonly event: string;
      readonly discriminatorField: string;
      readonly decoderId: string;
      readonly route: 'case' | 'fallback';
      readonly literalType: 'string' | 'number' | 'boolean';
      readonly literalDigest: string;
      readonly variantId: string;
      readonly missingFields: readonly string[];
      readonly state: 'existing-mismatch' | 'newly-incompatible';
    };

export interface LogConsumerVariantDispatchResult {
  readonly validatorVersion: typeof LOG_CONSUMER_VARIANT_DISPATCH_VERSION;
  readonly beforeVersion: string;
  readonly afterVersion: string;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceCeiling: 'static_tool';
  readonly diagnostics: readonly LogConsumerVariantDispatchDiagnostic[];
}

const EVENT_LIMIT = 1_000;
const FIELD_LIMIT = 10_000;
const VARIANT_LIMIT = 10_000;
const BINDING_LIMIT = 20_000;
const CONSUMER_LIMIT = 1_000;
const DECODER_LIMIT = 10_000;
const DISPATCH_LIMIT = 10_000;
const CASE_LIMIT = 20_000;
const DIAGNOSTIC_LIMIT = 20_000;
const MAX_LITERAL_LENGTH = 256;
const VERSION_PATTERN = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/;
const IDENTIFIER_PATTERN = /^[A-Za-z_][A-Za-z0-9_.-]{0,127}$/;
const TYPES = new Set<string>(['string', 'number', 'boolean']);

function fail(): never {
  throw new Error('invalid input');
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function normalizeLiteral(value: unknown): {
  readonly type: 'string' | 'number' | 'boolean';
  readonly value: LogDiscriminatorLiteral;
  readonly key: string;
  readonly digest: string;
} {
  let type: 'string' | 'number' | 'boolean';
  let normalized: LogDiscriminatorLiteral;
  if (typeof value === 'string') {
    if (value.length > MAX_LITERAL_LENGTH) fail();
    type = 'string';
    normalized = value;
  } else if (typeof value === 'number') {
    if (!Number.isFinite(value)) fail();
    type = 'number';
    normalized = Object.is(value, -0) ? 0 : value;
  } else if (typeof value === 'boolean') {
    type = 'boolean';
    normalized = value;
  } else {
    fail();
  }
  const key = JSON.stringify([type, normalized]);
  const digest = createHash('sha256').update(key).digest('hex').slice(0, 16);
  return { type, value: normalized, key, digest };
}

interface ValidLiteralEntry {
  readonly type: 'string' | 'number' | 'boolean';
  readonly key: string;
  readonly digest: string;
  readonly variantIds: string[];
}

interface ValidInventory {
  readonly complete: boolean;
  readonly version: string;
  readonly variantsByEvent: Map<string, Map<string, Map<string, LogFieldContract>>>;
  /** Keyed by `${event}\0${discriminatorField}` -> literalKey -> entry. */
  readonly bindingsByRule: Map<string, Map<string, ValidLiteralEntry>>;
}

function ruleKey(event: string, discriminatorField: string): string {
  return `${event}\0${discriminatorField}`;
}

function validateInventory(inventory: LogConsumerVariantDispatchInventory): ValidInventory {
  if (!isPlainObject(inventory) || typeof inventory.complete !== 'boolean') fail();
  const contract = inventory.contract;
  if (
    !isPlainObject(contract) ||
    typeof contract.version !== 'string' ||
    !VERSION_PATTERN.test(contract.version) ||
    !Array.isArray(contract.events) ||
    contract.events.length > EVENT_LIMIT ||
    !Array.isArray(inventory.bindings) ||
    inventory.bindings.length > BINDING_LIMIT
  )
    fail();

  const variantsByEvent = new Map<string, Map<string, Map<string, LogFieldContract>>>();
  let fieldCount = 0;
  let variantCount = 0;
  for (const event of contract.events) {
    if (
      !isPlainObject(event) ||
      typeof event.name !== 'string' ||
      !IDENTIFIER_PATTERN.test(event.name) ||
      variantsByEvent.has(event.name) ||
      !Array.isArray(event.variants) ||
      event.variants.length === 0
    )
      fail();
    const variants = new Map<string, Map<string, LogFieldContract>>();
    for (const variant of event.variants) {
      if (
        ++variantCount > VARIANT_LIMIT ||
        !isPlainObject(variant) ||
        typeof variant.id !== 'string' ||
        !IDENTIFIER_PATTERN.test(variant.id) ||
        variants.has(variant.id) ||
        !Array.isArray(variant.fields)
      )
        fail();
      const fields = new Map<string, LogFieldContract>();
      for (const field of variant.fields) {
        if (++fieldCount > FIELD_LIMIT) fail();
        if (
          !isPlainObject(field) ||
          typeof field.name !== 'string' ||
          !IDENTIFIER_PATTERN.test(field.name) ||
          fields.has(field.name) ||
          typeof field.type !== 'string' ||
          !TYPES.has(field.type) ||
          typeof field.required !== 'boolean' ||
          typeof field.nullable !== 'boolean'
        )
          fail();
        fields.set(field.name, {
          name: field.name,
          type: field.type as LogFieldContract['type'],
          required: field.required,
          nullable: field.nullable,
        });
      }
      variants.set(variant.id, fields);
    }
    variantsByEvent.set(event.name, variants);
  }

  const seenBindings = new Set<string>();
  const bindingsByRule = new Map<string, Map<string, ValidLiteralEntry>>();
  for (const binding of inventory.bindings) {
    if (
      !isPlainObject(binding) ||
      typeof binding.event !== 'string' ||
      !IDENTIFIER_PATTERN.test(binding.event) ||
      typeof binding.variantId !== 'string' ||
      !IDENTIFIER_PATTERN.test(binding.variantId) ||
      typeof binding.discriminatorField !== 'string' ||
      !IDENTIFIER_PATTERN.test(binding.discriminatorField)
    )
      fail();
    const variants = variantsByEvent.get(binding.event);
    if (!variants?.has(binding.variantId)) fail();
    const literal = normalizeLiteral(binding.literal);
    const bindingKey = `${binding.event}\0${binding.variantId}\0${binding.discriminatorField}\0${literal.key}`;
    if (seenBindings.has(bindingKey)) fail();
    seenBindings.add(bindingKey);

    const rKey = ruleKey(binding.event, binding.discriminatorField);
    let byLiteral = bindingsByRule.get(rKey);
    if (!byLiteral) {
      byLiteral = new Map<string, ValidLiteralEntry>();
      bindingsByRule.set(rKey, byLiteral);
    }
    let entry = byLiteral.get(literal.key);
    if (!entry) {
      entry = {
        type: literal.type,
        key: literal.key,
        digest: literal.digest,
        variantIds: [],
      };
      byLiteral.set(literal.key, entry);
    }
    entry.variantIds.push(binding.variantId);
  }

  for (const byLiteral of bindingsByRule.values()) {
    for (const entry of byLiteral.values()) {
      entry.variantIds.sort(compareStrings);
    }
  }

  return {
    complete: inventory.complete,
    version: contract.version,
    variantsByEvent,
    bindingsByRule,
  };
}

interface ValidDispatchRule {
  readonly event: string;
  readonly discriminatorField: string;
  readonly cases: Map<string, string>;
  readonly fallbackDecoderId?: string;
}

interface ValidConsumer {
  readonly id: string;
  readonly schemaVersion: string;
  readonly decoders: Map<string, readonly string[]>;
  readonly dispatches: readonly ValidDispatchRule[];
}

function validateConsumers(
  consumers: readonly LogConsumerVariantDispatchConsumer[],
): readonly ValidConsumer[] {
  if (!Array.isArray(consumers) || consumers.length > CONSUMER_LIMIT) fail();
  const consumerIds = new Set<string>();
  let decoderCount = 0;
  let dispatchCount = 0;
  let caseCount = 0;
  const validated: ValidConsumer[] = [];

  for (const consumer of consumers) {
    if (
      !isPlainObject(consumer) ||
      typeof consumer.id !== 'string' ||
      !IDENTIFIER_PATTERN.test(consumer.id) ||
      consumerIds.has(consumer.id) ||
      typeof consumer.schemaVersion !== 'string' ||
      !VERSION_PATTERN.test(consumer.schemaVersion) ||
      !Array.isArray(consumer.decoders) ||
      !Array.isArray(consumer.dispatches)
    )
      fail();
    consumerIds.add(consumer.id);

    const decoders = new Map<string, readonly string[]>();
    for (const decoder of consumer.decoders) {
      if (
        ++decoderCount > DECODER_LIMIT ||
        !isPlainObject(decoder) ||
        typeof decoder.id !== 'string' ||
        !IDENTIFIER_PATTERN.test(decoder.id) ||
        decoders.has(decoder.id) ||
        !Array.isArray(decoder.requiredFields)
      )
        fail();
      const fields = new Set<string>();
      for (const field of decoder.requiredFields) {
        if (typeof field !== 'string' || !IDENTIFIER_PATTERN.test(field) || fields.has(field))
          fail();
        fields.add(field);
      }
      decoders.set(decoder.id, [...fields].sort(compareStrings));
    }

    const seenRules = new Set<string>();
    const dispatches: ValidDispatchRule[] = [];
    for (const rule of consumer.dispatches) {
      if (
        ++dispatchCount > DISPATCH_LIMIT ||
        !isPlainObject(rule) ||
        typeof rule.event !== 'string' ||
        !IDENTIFIER_PATTERN.test(rule.event) ||
        typeof rule.discriminatorField !== 'string' ||
        !IDENTIFIER_PATTERN.test(rule.discriminatorField) ||
        !Array.isArray(rule.cases)
      )
        fail();
      const rKey = ruleKey(rule.event, rule.discriminatorField);
      if (seenRules.has(rKey)) fail();
      seenRules.add(rKey);

      if (rule.fallbackDecoderId !== undefined) {
        if (
          typeof rule.fallbackDecoderId !== 'string' ||
          !IDENTIFIER_PATTERN.test(rule.fallbackDecoderId) ||
          !decoders.has(rule.fallbackDecoderId)
        )
          fail();
      }

      const cases = new Map<string, string>();
      for (const item of rule.cases) {
        if (
          ++caseCount > CASE_LIMIT ||
          !isPlainObject(item) ||
          typeof item.decoderId !== 'string' ||
          !IDENTIFIER_PATTERN.test(item.decoderId) ||
          !decoders.has(item.decoderId)
        )
          fail();
        const literal = normalizeLiteral(item.literal);
        if (cases.has(literal.key)) fail();
        cases.set(literal.key, item.decoderId);
      }

      dispatches.push({
        event: rule.event,
        discriminatorField: rule.discriminatorField,
        cases,
        ...(rule.fallbackDecoderId !== undefined
          ? { fallbackDecoderId: rule.fallbackDecoderId }
          : {}),
      });
    }

    validated.push({
      id: consumer.id,
      schemaVersion: consumer.schemaVersion,
      decoders,
      dispatches,
    });
  }

  return validated;
}

function missingRequiredFields(
  fields: Map<string, LogFieldContract> | undefined,
  requiredFields: readonly string[],
): string[] {
  if (!fields) return [...requiredFields];
  return requiredFields.filter((name) => {
    const field = fields.get(name);
    return !field?.required || field.nullable;
  });
}

function pushDiagnostic(
  diagnostics: Extract<LogConsumerVariantDispatchDiagnostic, { consumerId: string }>[],
  diagnostic: Extract<LogConsumerVariantDispatchDiagnostic, { consumerId: string }>,
): void {
  if (diagnostics.length >= DIAGNOSTIC_LIMIT) fail();
  diagnostics.push(diagnostic);
}

/**
 * Compares explicit discriminator-to-decoder mappings against versioned variant inventories.
 * Does not inspect raw logs, infer consumer behavior, or emit raw discriminator literals.
 */
export function compareLogConsumerVariantDispatch(
  input: LogConsumerVariantDispatchInput,
): LogConsumerVariantDispatchResult {
  if (!isPlainObject(input)) fail();
  const before = validateInventory(input.before);
  const after = validateInventory(input.after);
  const consumers = validateConsumers(input.consumers);

  if (!before.complete || !after.complete) {
    return {
      validatorVersion: LOG_CONSUMER_VARIANT_DISPATCH_VERSION,
      beforeVersion: before.version,
      afterVersion: after.version,
      status: 'inconclusive',
      evidenceCeiling: 'static_tool',
      diagnostics: [{ code: 'inconclusive' }],
    };
  }

  const diagnostics: Extract<LogConsumerVariantDispatchDiagnostic, { consumerId: string }>[] = [];
  let hasAmbiguity = false;

  for (const consumer of consumers) {
    for (const rule of consumer.dispatches) {
      const rKey = ruleKey(rule.event, rule.discriminatorField);
      const afterBindings = after.bindingsByRule.get(rKey);
      if (!afterBindings) continue;
      const beforeBindings = before.bindingsByRule.get(rKey);
      const afterVariants = after.variantsByEvent.get(rule.event);
      const beforeVariants = before.variantsByEvent.get(rule.event);

      for (const entry of afterBindings.values()) {
        const matchedCaseDecoder = rule.cases.get(entry.key);
        const route: 'case' | 'fallback' | undefined =
          matchedCaseDecoder !== undefined
            ? 'case'
            : rule.fallbackDecoderId !== undefined
              ? 'fallback'
              : undefined;
        const decoderId =
          route === 'case'
            ? matchedCaseDecoder
            : route === 'fallback'
              ? rule.fallbackDecoderId
              : undefined;
        if (route === undefined || decoderId === undefined) continue;

        const requiredFields = consumer.decoders.get(decoderId)!;
        const beforeEntry = beforeBindings?.get(entry.key);
        const beforeOwners = beforeEntry?.variantIds ?? [];

        if (entry.variantIds.length > 1) {
          hasAmbiguity = true;
          pushDiagnostic(diagnostics, {
            code: 'ambiguous-discriminator',
            consumerId: consumer.id,
            schemaVersion: consumer.schemaVersion,
            event: rule.event,
            discriminatorField: rule.discriminatorField,
            decoderId,
            route,
            literalType: entry.type,
            literalDigest: entry.digest,
            variantIds: [...entry.variantIds],
            state: beforeOwners.length > 1 ? 'existing-mismatch' : 'newly-incompatible',
          });
          continue;
        }

        const afterVariantId = entry.variantIds[0]!;
        const missingAfter = missingRequiredFields(
          afterVariants?.get(afterVariantId),
          requiredFields,
        );
        if (missingAfter.length === 0) continue;

        const state: 'existing-mismatch' | 'newly-incompatible' =
          beforeOwners.length === 1 &&
          missingRequiredFields(beforeVariants?.get(beforeOwners[0]!), requiredFields).length > 0
            ? 'existing-mismatch'
            : 'newly-incompatible';

        pushDiagnostic(diagnostics, {
          code: 'missing-required-fields',
          consumerId: consumer.id,
          schemaVersion: consumer.schemaVersion,
          event: rule.event,
          discriminatorField: rule.discriminatorField,
          decoderId,
          route,
          literalType: entry.type,
          literalDigest: entry.digest,
          variantId: afterVariantId,
          missingFields: missingAfter,
          state,
        });
      }
    }
  }

  diagnostics.sort(
    (a, b) =>
      compareStrings(a.consumerId, b.consumerId) ||
      compareStrings(a.event, b.event) ||
      compareStrings(a.discriminatorField, b.discriminatorField) ||
      compareStrings(a.decoderId, b.decoderId) ||
      compareStrings(a.route, b.route) ||
      compareStrings(a.literalType, b.literalType) ||
      compareStrings(a.literalDigest, b.literalDigest) ||
      compareStrings(a.code, b.code),
  );

  return {
    validatorVersion: LOG_CONSUMER_VARIANT_DISPATCH_VERSION,
    beforeVersion: before.version,
    afterVersion: after.version,
    status: hasAmbiguity ? 'inconclusive' : 'complete',
    evidenceCeiling: 'static_tool',
    diagnostics,
  };
}
