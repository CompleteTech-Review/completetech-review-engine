/** Compares explicit recording-rule dependency order in caller-normalized inventories. */
export const RECORDING_RULE_ORDER_VERSION = '1.0.0';

const RULE_LIMIT = 10_000;
const EDGE_LIMIT = 20_000;
const NAME_LIMIT = 512;
const FILE_LIMIT = 1_024;

export interface RecordingRuleOrderRule {
  readonly ruleset: string;
  readonly group: string;
  readonly kind: 'recording' | 'alert';
  readonly name: string;
  readonly file: string;
  /** Zero-based position in the caller-normalized sequential group. */
  readonly order: number;
}

export interface RecordingRuleDependencyEdge {
  readonly consumer: Pick<RecordingRuleOrderRule, 'ruleset' | 'group' | 'kind' | 'name' | 'file'>;
  /** Recording name explicitly resolved by the caller in the consumer's file and group. */
  readonly producerName: string;
}

export type RecordingRuleOrderInventory =
  | {
      readonly status: 'complete';
      readonly rules: readonly RecordingRuleOrderRule[];
      readonly dependencies: readonly RecordingRuleDependencyEdge[];
    }
  | { readonly status: 'omitted' }
  | { readonly status: 'parse_failed' };

export interface RecordingRuleOrderLocation {
  readonly file: string;
  readonly group: string;
  readonly name: string;
  readonly order: number;
}

export interface RecordingRuleOrderInversion {
  readonly ruleset: string;
  readonly group: string;
  readonly producer: string;
  readonly consumer: string;
  readonly base: {
    readonly producer: RecordingRuleOrderLocation;
    readonly consumer: RecordingRuleOrderLocation;
  };
  readonly head: {
    readonly producer: RecordingRuleOrderLocation;
    readonly consumer: RecordingRuleOrderLocation;
  };
  readonly evidenceLevel: 'static_tool';
}

export type RecordingRuleOrderResult =
  | {
      readonly validatorVersion: typeof RECORDING_RULE_ORDER_VERSION;
      readonly evidenceCeiling: 'static_tool';
      readonly status: 'compared';
      readonly inversions: readonly RecordingRuleOrderInversion[];
    }
  | {
      readonly validatorVersion: typeof RECORDING_RULE_ORDER_VERSION;
      readonly evidenceCeiling: 'static_tool';
      readonly status: 'incomplete';
      readonly unavailable: readonly ('base' | 'head')[];
      readonly inversions: readonly [];
    };

type Identity = Pick<RecordingRuleOrderRule, 'ruleset' | 'group' | 'kind' | 'name' | 'file'>;
type NormalizedRule = RecordingRuleOrderRule;
type NormalizedInventory =
  | {
      readonly status: 'complete';
      readonly rules: readonly NormalizedRule[];
      readonly dependencies: readonly RecordingRuleDependencyEdge[];
    }
  | { readonly status: 'omitted' | 'parse_failed' };

const invalid = (): never => {
  throw new Error('invalid normalized input');
};
const compareText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

function validName(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= NAME_LIMIT &&
    /^[A-Za-z0-9_:@][A-Za-z0-9_:@./-]*$/.test(value) &&
    value.split('/').every((part) => part !== '' && part !== '.' && part !== '..')
  );
}

function validFile(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= FILE_LIMIT &&
    !value.startsWith('/') &&
    !/^[A-Za-z]:/.test(value) &&
    value.split('/').every((part) => part !== '' && part !== '.' && part !== '..')
  );
}

function identityKey(rule: Identity): string {
  return JSON.stringify([rule.ruleset, rule.group, rule.kind, rule.name, rule.file]);
}

function normalizeInventory(value: unknown): NormalizedInventory {
  if (!isRecord(value)) return invalid();
  if (value.status === 'omitted' || value.status === 'parse_failed')
    return { status: value.status };
  if (
    value.status !== 'complete' ||
    !Array.isArray(value.rules) ||
    value.rules.length > RULE_LIMIT ||
    !Array.isArray(value.dependencies) ||
    value.dependencies.length > EDGE_LIMIT
  )
    return invalid();

  const identities = new Set<string>();
  const rules: NormalizedRule[] = [];
  for (const item of value.rules) {
    if (
      !isRecord(item) ||
      !validName(item.ruleset) ||
      !validName(item.group) ||
      (item.kind !== 'recording' && item.kind !== 'alert') ||
      !validName(item.name) ||
      !validFile(item.file) ||
      !Number.isSafeInteger(item.order) ||
      (item.order as number) < 0
    )
      return invalid();
    const rule: NormalizedRule = {
      ruleset: item.ruleset,
      group: item.group,
      kind: item.kind,
      name: item.name,
      file: item.file,
      order: item.order as number,
    };
    const key = identityKey(rule);
    if (identities.has(key)) return invalid();
    identities.add(key);
    rules.push(rule);
  }

  const dependencies: RecordingRuleDependencyEdge[] = [];
  const edgeKeys = new Set<string>();
  for (const item of value.dependencies) {
    if (
      !isRecord(item) ||
      !isRecord(item.consumer) ||
      !validName(item.consumer.ruleset) ||
      !validName(item.consumer.group) ||
      (item.consumer.kind !== 'recording' && item.consumer.kind !== 'alert') ||
      !validName(item.consumer.name) ||
      !validFile(item.consumer.file) ||
      !validName(item.producerName)
    )
      return invalid();
    const consumer: Identity = {
      ruleset: item.consumer.ruleset,
      group: item.consumer.group,
      kind: item.consumer.kind,
      name: item.consumer.name,
      file: item.consumer.file,
    };
    if (!identities.has(identityKey(consumer))) return invalid();
    const key = JSON.stringify([identityKey(consumer), item.producerName]);
    if (edgeKeys.has(key)) return invalid();
    edgeKeys.add(key);
    dependencies.push({ consumer, producerName: item.producerName });
  }
  return { status: 'complete', rules, dependencies };
}

function location(rule: NormalizedRule): RecordingRuleOrderLocation {
  return { file: rule.file, group: rule.group, name: rule.name, order: rule.order };
}

/** Reports newly inverted direct dependencies; unknown resolution or order yields no finding. */
export function compareRecordingRuleOrder(input: {
  readonly base: RecordingRuleOrderInventory;
  readonly head: RecordingRuleOrderInventory;
}): RecordingRuleOrderResult {
  if (!isRecord(input)) return invalid();
  const base = normalizeInventory(input.base);
  const head = normalizeInventory(input.head);
  if (base.status !== 'complete' || head.status !== 'complete') {
    const unavailable: ('base' | 'head')[] = [];
    if (base.status !== 'complete') unavailable.push('base');
    if (head.status !== 'complete') unavailable.push('head');
    return {
      validatorVersion: RECORDING_RULE_ORDER_VERSION,
      evidenceCeiling: 'static_tool',
      status: 'incomplete',
      unavailable,
      inversions: [],
    };
  }

  const byIdentity = (inventory: typeof base) =>
    new Map(inventory.rules.map((rule) => [identityKey(rule), rule]));
  const baseRules = byIdentity(base);
  const headRules = byIdentity(head);
  const headEdges = new Set(
    head.dependencies.map((edge) =>
      JSON.stringify([identityKey(edge.consumer), edge.producerName]),
    ),
  );
  const byNameInScope = (rules: readonly NormalizedRule[], consumer: Identity, name: string) =>
    rules.filter(
      (rule) =>
        rule.kind === 'recording' &&
        rule.ruleset === consumer.ruleset &&
        rule.group === consumer.group &&
        rule.file === consumer.file &&
        rule.name === name,
    );
  const results: RecordingRuleOrderInversion[] = [];

  for (const edge of base.dependencies) {
    const consumerKey = identityKey(edge.consumer);
    if (!headEdges.has(JSON.stringify([consumerKey, edge.producerName]))) continue;
    const baseConsumer = baseRules.get(consumerKey);
    const headConsumer = headRules.get(consumerKey);
    if (!baseConsumer || !headConsumer) continue;
    const beforeProducers = byNameInScope(base.rules, edge.consumer, edge.producerName);
    const afterProducers = byNameInScope(head.rules, edge.consumer, edge.producerName);
    if (beforeProducers.length !== 1 || afterProducers.length !== 1) continue;
    const beforeProducer = beforeProducers[0]!;
    const afterProducer = afterProducers[0]!;
    if (identityKey(beforeProducer) !== identityKey(afterProducer)) continue;
    const tied = (
      rules: readonly NormalizedRule[],
      first: NormalizedRule,
      second: NormalizedRule,
    ) =>
      rules.some(
        (rule) =>
          rule.ruleset === first.ruleset &&
          rule.group === first.group &&
          rule.file === first.file &&
          (rule.order === first.order || rule.order === second.order) &&
          rule !== first &&
          rule !== second,
      );
    if (
      beforeProducer.order === baseConsumer.order ||
      afterProducer.order === headConsumer.order ||
      tied(base.rules, beforeProducer, baseConsumer) ||
      tied(head.rules, afterProducer, headConsumer)
    )
      continue;
    if (beforeProducer.order > baseConsumer.order || afterProducer.order < headConsumer.order)
      continue;
    results.push({
      ruleset: edge.consumer.ruleset,
      group: edge.consumer.group,
      producer: edge.producerName,
      consumer: edge.consumer.name,
      base: { producer: location(beforeProducer), consumer: location(baseConsumer) },
      head: { producer: location(afterProducer), consumer: location(headConsumer) },
      evidenceLevel: 'static_tool',
    });
  }
  results.sort(
    (a, b) =>
      compareText(a.ruleset, b.ruleset) ||
      compareText(a.group, b.group) ||
      compareText(a.producer, b.producer) ||
      compareText(a.consumer, b.consumer) ||
      compareText(a.base.producer.file, b.base.producer.file) ||
      compareText(a.base.consumer.file, b.base.consumer.file) ||
      compareText(a.head.producer.file, b.head.producer.file) ||
      compareText(a.head.consumer.file, b.head.consumer.file) ||
      a.base.producer.order - b.base.producer.order ||
      a.base.consumer.order - b.base.consumer.order ||
      a.head.producer.order - b.head.producer.order ||
      a.head.consumer.order - b.head.consumer.order,
  );
  return {
    validatorVersion: RECORDING_RULE_ORDER_VERSION,
    evidenceCeiling: 'static_tool',
    status: 'compared',
    inversions: results,
  };
}
