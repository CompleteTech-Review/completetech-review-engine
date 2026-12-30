/** Offline comparison of finite string domains declared by log producers and consumers. */

export const LOG_ENUM_COMPATIBILITY_VERSION = '1.0.0';

export interface LogEnumReference {
  readonly path: string;
  readonly line: number;
}

export interface LogEnumValueDeclaration {
  readonly value: string;
  readonly reference: LogEnumReference;
}

export interface LogEnumProducerInventory {
  readonly complete: boolean;
  readonly version: string;
  readonly events: readonly {
    readonly name: string;
    readonly fields: readonly {
      readonly name: string;
      readonly values: readonly LogEnumValueDeclaration[];
    }[];
  }[];
}

export interface LogEnumConsumerContract {
  readonly name: string;
  /** True only when the supplied values are the consumer's entire accepted domain. */
  readonly closed: boolean;
  readonly expectations: readonly {
    readonly event: string;
    readonly field: string;
    readonly values: readonly LogEnumValueDeclaration[];
  }[];
}

export interface LogEnumCompatibilityInput {
  readonly before: LogEnumProducerInventory;
  readonly after: LogEnumProducerInventory;
  readonly consumers: readonly LogEnumConsumerContract[];
}

export type LogEnumCompatibilityFinding =
  | { readonly code: 'inconclusive'; readonly reason: 'incomplete-producer' }
  | {
      readonly code: 'inconclusive';
      readonly reason: 'open-consumer' | 'unknown-field';
      readonly event: string;
      readonly field: string;
      readonly consumer: string;
    }
  | {
      readonly code: 'existing-mismatch' | 'regression';
      readonly event: string;
      readonly field: string;
      readonly consumer: string;
      readonly beforeOutsideCount: number;
      readonly afterOutsideCount: number;
      readonly newlyOutsideCount: number;
      readonly references: readonly LogEnumReference[];
    };

export interface LogEnumCompatibilityResult {
  readonly version: typeof LOG_ENUM_COMPATIBILITY_VERSION;
  readonly beforeVersion: string;
  readonly afterVersion: string;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceCeiling: 'static_tool';
  readonly findings: readonly LogEnumCompatibilityFinding[];
}

const EVENT_LIMIT = 1_000;
const FIELD_LIMIT = 10_000;
const CONSUMER_LIMIT = 500;
const DECLARATION_LIMIT = 100_000;
const FINDING_LIMIT = 20_000;
const VERSION = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/;
const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_.-]{0,127}$/;

type Domain = Map<string, Set<string>>;
type RefMap = Map<string, Map<string, Map<string, LogEnumReference>>>;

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

function validReference(value: unknown): value is LogEnumReference {
  return (
    plain(value) &&
    typeof value.path === 'string' &&
    value.path.length <= 512 &&
    /^(?!\/)(?!.*(?:^|\/)\.\.(?:\/|$))[A-Za-z0-9_./-]+$/.test(value.path) &&
    Number.isSafeInteger(value.line) &&
    (value.line as number) > 0
  );
}

function parseProducer(input: LogEnumProducerInventory): {
  complete: boolean;
  version: string;
  events: Map<string, Domain>;
  refs: Map<string, RefMap>;
} {
  if (
    !plain(input) ||
    typeof input.complete !== 'boolean' ||
    typeof input.version !== 'string' ||
    !VERSION.test(input.version) ||
    !Array.isArray(input.events) ||
    input.events.length > EVENT_LIMIT
  )
    fail();
  const events = new Map<string, Domain>();
  const refs = new Map<string, RefMap>();
  let fields = 0;
  let declarations = 0;
  for (const event of input.events) {
    if (
      !plain(event) ||
      typeof event.name !== 'string' ||
      !IDENTIFIER.test(event.name) ||
      events.has(event.name) ||
      !Array.isArray(event.fields)
    )
      fail();
    const domain = new Map<string, Set<string>>();
    const eventRefs: RefMap = new Map();
    for (const field of event.fields) {
      if (
        ++fields > FIELD_LIMIT ||
        !plain(field) ||
        typeof field.name !== 'string' ||
        !IDENTIFIER.test(field.name) ||
        domain.has(field.name) ||
        !Array.isArray(field.values)
      )
        fail();
      const values = new Set<string>();
      const valueRefs = new Map<string, Map<string, LogEnumReference>>();
      for (const declaration of field.values) {
        if (
          ++declarations > DECLARATION_LIMIT ||
          !plain(declaration) ||
          typeof declaration.value !== 'string' ||
          declaration.value.length > 100_000 ||
          !validReference(declaration.reference)
        )
          fail();
        values.add(declaration.value);
        const key = `${declaration.reference.path}\0${declaration.reference.line}`;
        const declarationRefs =
          valueRefs.get(declaration.value) ?? new Map<string, LogEnumReference>();
        declarationRefs.set(key, {
          path: declaration.reference.path,
          line: declaration.reference.line,
        });
        valueRefs.set(declaration.value, declarationRefs);
      }
      domain.set(field.name, values);
      eventRefs.set(field.name, valueRefs);
    }
    events.set(event.name, domain);
    refs.set(event.name, eventRefs);
  }
  return { complete: input.complete, version: input.version, events, refs };
}

function parseConsumers(consumers: readonly LogEnumConsumerContract[]): LogEnumConsumerContract[] {
  if (!Array.isArray(consumers) || consumers.length > CONSUMER_LIMIT) fail();
  const names = new Set<string>();
  let fields = 0;
  let declarations = 0;
  for (const consumer of consumers) {
    if (
      !plain(consumer) ||
      typeof consumer.name !== 'string' ||
      !IDENTIFIER.test(consumer.name) ||
      names.has(consumer.name) ||
      typeof consumer.closed !== 'boolean' ||
      !Array.isArray(consumer.expectations)
    )
      fail();
    names.add(consumer.name);
    const keys = new Set<string>();
    for (const expectation of consumer.expectations) {
      if (
        ++fields > FIELD_LIMIT ||
        !plain(expectation) ||
        typeof expectation.event !== 'string' ||
        !IDENTIFIER.test(expectation.event) ||
        typeof expectation.field !== 'string' ||
        !IDENTIFIER.test(expectation.field) ||
        !Array.isArray(expectation.values)
      )
        fail();
      const key = `${expectation.event}\0${expectation.field}`;
      if (keys.has(key)) fail();
      keys.add(key);
      for (const declaration of expectation.values) {
        if (
          ++declarations > DECLARATION_LIMIT ||
          !plain(declaration) ||
          typeof declaration.value !== 'string' ||
          declaration.value.length > 100_000 ||
          !validReference(declaration.reference)
        )
          fail();
      }
    }
  }
  return [...consumers];
}

function compareReferences(a: LogEnumReference, b: LogEnumReference): number {
  return cmp(a.path, b.path) || a.line - b.line;
}

export function compareLogEnumCompatibility(
  input: LogEnumCompatibilityInput,
): LogEnumCompatibilityResult {
  if (!plain(input)) fail();
  const before = parseProducer(input.before);
  const after = parseProducer(input.after);
  const consumers = parseConsumers(input.consumers);
  if (!before.complete || !after.complete) {
    return {
      version: LOG_ENUM_COMPATIBILITY_VERSION,
      beforeVersion: before.version,
      afterVersion: after.version,
      status: 'inconclusive',
      evidenceCeiling: 'static_tool',
      findings: [{ code: 'inconclusive', reason: 'incomplete-producer' }],
    };
  }
  const findings: LogEnumCompatibilityFinding[] = [];
  const push = (finding: LogEnumCompatibilityFinding) => {
    if (findings.length >= FINDING_LIMIT) fail();
    findings.push(finding);
  };
  for (const consumer of consumers) {
    for (const expectation of consumer.expectations) {
      if (!consumer.closed) {
        push({
          code: 'inconclusive',
          reason: 'open-consumer',
          event: expectation.event,
          field: expectation.field,
          consumer: consumer.name,
        });
        continue;
      }
      const prior = before.events.get(expectation.event)?.get(expectation.field);
      const current = after.events.get(expectation.event)?.get(expectation.field);
      if (!prior || !current) {
        push({
          code: 'inconclusive',
          reason: 'unknown-field',
          event: expectation.event,
          field: expectation.field,
          consumer: consumer.name,
        });
        continue;
      }
      const accepted = new Set(expectation.values.map((item) => item.value));
      const priorOutside = new Set([...prior].filter((value) => !accepted.has(value)));
      const currentOutside = new Set([...current].filter((value) => !accepted.has(value)));
      const newlyOutside = new Set([...currentOutside].filter((value) => !prior.has(value)));
      if (priorOutside.size === 0 && currentOutside.size === 0) continue;
      const refs = new Map<string, LogEnumReference>();
      for (const value of currentOutside) {
        for (const [key, reference] of after.refs
          .get(expectation.event)
          ?.get(expectation.field)
          ?.get(value) ?? [])
          refs.set(key, reference);
      }
      push({
        code: newlyOutside.size > 0 ? 'regression' : 'existing-mismatch',
        event: expectation.event,
        field: expectation.field,
        consumer: consumer.name,
        beforeOutsideCount: priorOutside.size,
        afterOutsideCount: currentOutside.size,
        newlyOutsideCount: newlyOutside.size,
        references: [...refs.values()].sort(compareReferences),
      });
    }
  }
  findings.sort(
    (a, b) =>
      cmp('event' in a ? a.event : '', 'event' in b ? b.event : '') ||
      cmp('field' in a ? a.field : '', 'field' in b ? b.field : '') ||
      cmp('consumer' in a ? a.consumer : '', 'consumer' in b ? b.consumer : '') ||
      cmp(a.code, b.code),
  );
  return {
    version: LOG_ENUM_COMPATIBILITY_VERSION,
    beforeVersion: before.version,
    afterVersion: after.version,
    status: findings.some((finding) => finding.code === 'inconclusive')
      ? 'inconclusive'
      : 'complete',
    evidenceCeiling: 'static_tool',
    findings,
  };
}
