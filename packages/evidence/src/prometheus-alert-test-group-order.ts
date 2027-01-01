/** Checks offline promtool test inputs for newly reversed group_eval_order dependencies. */
export const PROMETHEUS_ALERT_TEST_GROUP_ORDER_VERSION = '1.0.0';

const MAX_GROUPS = 10_000;
const MAX_RULES = 20_000;
const MAX_TESTS = 10_000;
const MAX_GROUP_ORDER_ENTRIES = 10_000;
const MAX_DEPENDENCIES = 20_000;
const MAX_TEXT = 1_024;

const compareText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const invalid = (): never => {
  throw new Error('invalid Prometheus alert test group order input');
};
const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const safeText = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= MAX_TEXT;
const safePath = (value: unknown): value is string =>
  safeText(value) &&
  !value.startsWith('/') &&
  !/^[A-Za-z]:/.test(value) &&
  value.split('/').every((part) => part !== '' && part !== '.' && part !== '..');
const groupKey = (file: string, group: string): string => JSON.stringify([file, group]);
const recordingKey = (rule: PrometheusRecordingRuleProducer): string =>
  JSON.stringify([rule.file, rule.group, rule.record]);
const alertKey = (rule: PrometheusAlertRuleConsumer): string =>
  JSON.stringify([rule.file, rule.group, rule.alert]);
const dependencyKey = (dep: PrometheusSameTickDependency): string =>
  JSON.stringify([recordingKey(dep.recordingRule), alertKey(dep.alertRule)]);

const INVENTORY_STATUSES = new Set(['incomplete', 'unavailable', 'parse_failed']);
const DEPENDENCY_TIMINGS = new Set(['same_tick', 'prior_tick', 'unknown']);

export interface PrometheusGroupIdentity {
  readonly file: string;
  readonly group: string;
}

export interface PrometheusRecordingRuleProducer {
  readonly file: string;
  readonly group: string;
  readonly record: string;
}

export interface PrometheusAlertRuleConsumer {
  readonly file: string;
  readonly group: string;
  readonly alert: string;
}

export type PrometheusRuleInventory =
  | {
      readonly status: 'complete';
      readonly groups: readonly PrometheusGroupIdentity[];
      readonly recordingRules: readonly PrometheusRecordingRuleProducer[];
      readonly alertRules: readonly PrometheusAlertRuleConsumer[];
    }
  | { readonly status: 'incomplete' | 'unavailable' | 'parse_failed' };

export interface PrometheusSameTickDependency {
  readonly recordingRule: PrometheusRecordingRuleProducer;
  readonly alertRule: PrometheusAlertRuleConsumer;
  readonly timing: 'same_tick' | 'prior_tick' | 'unknown';
}

export interface PrometheusTestGroupOrderCase {
  readonly id: string;
  readonly groupEvalOrder: readonly PrometheusGroupIdentity[];
  readonly dependencies: readonly PrometheusSameTickDependency[];
}

export type PrometheusTestInventory =
  | {
      readonly status: 'complete';
      readonly tests: readonly PrometheusTestGroupOrderCase[];
    }
  | { readonly status: 'incomplete' | 'unavailable' | 'parse_failed' };

export interface PrometheusRevisionInput {
  readonly rules: PrometheusRuleInventory;
  readonly tests: PrometheusTestInventory;
}

export interface PrometheusAlertTestGroupOrderInput {
  readonly before: PrometheusRevisionInput;
  readonly after: PrometheusRevisionInput;
}

export interface PrometheusGroupOrderReversal {
  readonly testId: string;
  readonly producerGroup: PrometheusGroupIdentity;
  readonly consumerGroup: PrometheusGroupIdentity;
  readonly recordingRule: PrometheusRecordingRuleProducer;
  readonly alert: string;
  readonly beforeProducerIndex: number;
  readonly beforeConsumerIndex: number;
  readonly afterProducerIndex: number;
  readonly afterConsumerIndex: number;
}

export type PrometheusGroupOrderInconclusiveReason =
  | 'missing_test_in_before'
  | 'missing_rule_identity'
  | 'missing_order_entry'
  | 'unknown_dependency_timing';

export interface PrometheusGroupOrderInconclusive {
  readonly testId: string;
  readonly reason: PrometheusGroupOrderInconclusiveReason;
  readonly producerGroup: PrometheusGroupIdentity;
  readonly consumerGroup: PrometheusGroupIdentity;
  readonly recordingRule: PrometheusRecordingRuleProducer;
  readonly alert: string;
}

export type PrometheusAlertTestGroupOrderResult =
  | {
      readonly validatorVersion: typeof PROMETHEUS_ALERT_TEST_GROUP_ORDER_VERSION;
      readonly evidenceCeiling: 'static_tool';
      readonly status: 'compared' | 'inconclusive';
      readonly reversals: readonly PrometheusGroupOrderReversal[];
      readonly inconclusive: readonly PrometheusGroupOrderInconclusive[];
    }
  | {
      readonly validatorVersion: typeof PROMETHEUS_ALERT_TEST_GROUP_ORDER_VERSION;
      readonly evidenceCeiling: 'static_tool';
      readonly status: 'uncertain';
      readonly reason: 'incomplete_inventory';
      readonly unavailable: readonly string[];
      readonly reversals: readonly [];
      readonly inconclusive: readonly [];
    };

interface NormalizedRuleInventory {
  readonly status: 'complete';
  readonly groups: ReadonlySet<string>;
  readonly recordingRules: ReadonlySet<string>;
  readonly alertRules: ReadonlySet<string>;
}

interface NormalizedTestCase {
  readonly id: string;
  readonly orderIndex: ReadonlyMap<string, number>;
  readonly dependencies: readonly PrometheusSameTickDependency[];
}

interface NormalizedTestInventory {
  readonly status: 'complete';
  readonly tests: ReadonlyMap<string, NormalizedTestCase>;
}

function normalizeGroupIdentity(value: unknown): PrometheusGroupIdentity {
  if (!isRecord(value) || !safePath(value.file) || !safeText(value.group)) return invalid();
  return { file: value.file, group: value.group };
}

function normalizeRecordingRule(value: unknown): PrometheusRecordingRuleProducer {
  if (
    !isRecord(value) ||
    !safePath(value.file) ||
    !safeText(value.group) ||
    !safeText(value.record)
  ) {
    return invalid();
  }
  return { file: value.file, group: value.group, record: value.record };
}

function normalizeAlertRule(value: unknown): PrometheusAlertRuleConsumer {
  if (
    !isRecord(value) ||
    !safePath(value.file) ||
    !safeText(value.group) ||
    !safeText(value.alert)
  ) {
    return invalid();
  }
  return { file: value.file, group: value.group, alert: value.alert };
}

function normalizeRuleInventory(
  value: unknown,
): NormalizedRuleInventory | { readonly status: 'unavailable' } {
  if (!isRecord(value) || typeof value.status !== 'string') return invalid();
  if (INVENTORY_STATUSES.has(value.status)) return { status: 'unavailable' };
  if (value.status !== 'complete') return invalid();
  if (
    !Array.isArray(value.groups) ||
    value.groups.length > MAX_GROUPS ||
    !Array.isArray(value.recordingRules) ||
    value.recordingRules.length > MAX_RULES ||
    !Array.isArray(value.alertRules) ||
    value.alertRules.length > MAX_RULES
  ) {
    return invalid();
  }

  const groups = new Set<string>();
  for (const raw of value.groups) {
    const group = normalizeGroupIdentity(raw);
    const key = groupKey(group.file, group.group);
    if (groups.has(key)) return invalid();
    groups.add(key);
  }

  const recordingRules = new Set<string>();
  for (const raw of value.recordingRules) {
    const rule = normalizeRecordingRule(raw);
    if (!groups.has(groupKey(rule.file, rule.group))) return invalid();
    const key = recordingKey(rule);
    if (recordingRules.has(key)) return invalid();
    recordingRules.add(key);
  }

  const alertRules = new Set<string>();
  for (const raw of value.alertRules) {
    const rule = normalizeAlertRule(raw);
    if (!groups.has(groupKey(rule.file, rule.group))) return invalid();
    const key = alertKey(rule);
    if (alertRules.has(key)) return invalid();
    alertRules.add(key);
  }

  return { status: 'complete', groups, recordingRules, alertRules };
}

function normalizeTestInventory(
  value: unknown,
): NormalizedTestInventory | { readonly status: 'unavailable' } {
  if (!isRecord(value) || typeof value.status !== 'string') return invalid();
  if (INVENTORY_STATUSES.has(value.status)) return { status: 'unavailable' };
  if (value.status !== 'complete') return invalid();
  if (!Array.isArray(value.tests) || value.tests.length > MAX_TESTS) return invalid();

  const tests = new Map<string, NormalizedTestCase>();
  for (const raw of value.tests) {
    if (
      !isRecord(raw) ||
      !safeText(raw.id) ||
      !Array.isArray(raw.groupEvalOrder) ||
      raw.groupEvalOrder.length > MAX_GROUP_ORDER_ENTRIES ||
      !Array.isArray(raw.dependencies) ||
      raw.dependencies.length > MAX_DEPENDENCIES
    ) {
      return invalid();
    }
    if (tests.has(raw.id)) return invalid();

    const orderIndex = new Map<string, number>();
    for (let index = 0; index < raw.groupEvalOrder.length; index++) {
      const entry = normalizeGroupIdentity(raw.groupEvalOrder[index]);
      const key = groupKey(entry.file, entry.group);
      if (orderIndex.has(key)) return invalid();
      orderIndex.set(key, index);
    }

    const depKeys = new Set<string>();
    const dependencies: PrometheusSameTickDependency[] = [];
    for (const rawDep of raw.dependencies) {
      if (
        !isRecord(rawDep) ||
        typeof rawDep.timing !== 'string' ||
        !DEPENDENCY_TIMINGS.has(rawDep.timing)
      ) {
        return invalid();
      }
      const dep: PrometheusSameTickDependency = {
        recordingRule: normalizeRecordingRule(rawDep.recordingRule),
        alertRule: normalizeAlertRule(rawDep.alertRule),
        timing: rawDep.timing as PrometheusSameTickDependency['timing'],
      };
      const key = dependencyKey(dep);
      if (depKeys.has(key)) return invalid();
      depKeys.add(key);
      dependencies.push(dep);
    }

    tests.set(raw.id, { id: raw.id, orderIndex, dependencies });
  }

  return { status: 'complete', tests };
}

function compareFindingIdentity(
  a: Pick<
    PrometheusGroupOrderReversal,
    'testId' | 'producerGroup' | 'consumerGroup' | 'recordingRule' | 'alert'
  >,
  b: Pick<
    PrometheusGroupOrderReversal,
    'testId' | 'producerGroup' | 'consumerGroup' | 'recordingRule' | 'alert'
  >,
): number {
  return (
    compareText(a.testId, b.testId) ||
    compareText(a.producerGroup.file, b.producerGroup.file) ||
    compareText(a.producerGroup.group, b.producerGroup.group) ||
    compareText(a.consumerGroup.file, b.consumerGroup.file) ||
    compareText(a.consumerGroup.group, b.consumerGroup.group) ||
    compareText(a.recordingRule.record, b.recordingRule.record) ||
    compareText(a.alert, b.alert)
  );
}

/**
 * Compares caller-normalized promtool test inputs across two revisions for a newly reversed
 * `group_eval_order` that places an alert consumer ahead of its recording rule producer at a
 * shared evaluation tick. It does not parse PromQL, infer evaluation cadence, or execute rules.
 */
export function comparePrometheusAlertTestGroupOrder(
  input: PrometheusAlertTestGroupOrderInput,
): PrometheusAlertTestGroupOrderResult {
  if (!isRecord(input) || !isRecord(input.before) || !isRecord(input.after)) return invalid();

  const beforeRules = normalizeRuleInventory(input.before.rules);
  const beforeTests = normalizeTestInventory(input.before.tests);
  const afterRules = normalizeRuleInventory(input.after.rules);
  const afterTests = normalizeTestInventory(input.after.tests);

  const unavailable: string[] = [];
  if (beforeRules.status !== 'complete') unavailable.push('before.rules');
  if (beforeTests.status !== 'complete') unavailable.push('before.tests');
  if (afterRules.status !== 'complete') unavailable.push('after.rules');
  if (afterTests.status !== 'complete') unavailable.push('after.tests');
  unavailable.sort(compareText);

  if (
    beforeRules.status !== 'complete' ||
    beforeTests.status !== 'complete' ||
    afterRules.status !== 'complete' ||
    afterTests.status !== 'complete'
  ) {
    return {
      validatorVersion: PROMETHEUS_ALERT_TEST_GROUP_ORDER_VERSION,
      evidenceCeiling: 'static_tool',
      status: 'uncertain',
      reason: 'incomplete_inventory',
      unavailable,
      reversals: [],
      inconclusive: [],
    };
  }

  const reversals: PrometheusGroupOrderReversal[] = [];
  const inconclusive: PrometheusGroupOrderInconclusive[] = [];

  for (const afterTest of afterTests.tests.values()) {
    const beforeTest = beforeTests.tests.get(afterTest.id);
    for (const dep of afterTest.dependencies) {
      if (dep.timing === 'prior_tick') continue;

      const producerGroup: PrometheusGroupIdentity = {
        file: dep.recordingRule.file,
        group: dep.recordingRule.group,
      };
      const consumerGroup: PrometheusGroupIdentity = {
        file: dep.alertRule.file,
        group: dep.alertRule.group,
      };
      const base = {
        testId: afterTest.id,
        producerGroup,
        consumerGroup,
        recordingRule: dep.recordingRule,
        alert: dep.alertRule.alert,
      };

      if (dep.timing === 'unknown') {
        inconclusive.push({ ...base, reason: 'unknown_dependency_timing' });
        continue;
      }

      if (!beforeTest) {
        inconclusive.push({ ...base, reason: 'missing_test_in_before' });
        continue;
      }

      const recKey = recordingKey(dep.recordingRule);
      const alKey = alertKey(dep.alertRule);
      if (
        !beforeRules.recordingRules.has(recKey) ||
        !afterRules.recordingRules.has(recKey) ||
        !beforeRules.alertRules.has(alKey) ||
        !afterRules.alertRules.has(alKey)
      ) {
        inconclusive.push({ ...base, reason: 'missing_rule_identity' });
        continue;
      }

      const prodGroupKey = groupKey(producerGroup.file, producerGroup.group);
      const consGroupKey = groupKey(consumerGroup.file, consumerGroup.group);
      if (prodGroupKey === consGroupKey) continue;

      const beforeProducerIndex = beforeTest.orderIndex.get(prodGroupKey);
      const beforeConsumerIndex = beforeTest.orderIndex.get(consGroupKey);
      const afterProducerIndex = afterTest.orderIndex.get(prodGroupKey);
      const afterConsumerIndex = afterTest.orderIndex.get(consGroupKey);

      if (
        beforeProducerIndex === undefined ||
        beforeConsumerIndex === undefined ||
        afterProducerIndex === undefined ||
        afterConsumerIndex === undefined
      ) {
        inconclusive.push({ ...base, reason: 'missing_order_entry' });
        continue;
      }

      if (beforeProducerIndex < beforeConsumerIndex && afterConsumerIndex < afterProducerIndex) {
        reversals.push({
          ...base,
          beforeProducerIndex,
          beforeConsumerIndex,
          afterProducerIndex,
          afterConsumerIndex,
        });
      }
    }
  }

  reversals.sort(compareFindingIdentity);
  inconclusive.sort((a, b) => compareFindingIdentity(a, b) || compareText(a.reason, b.reason));

  return {
    validatorVersion: PROMETHEUS_ALERT_TEST_GROUP_ORDER_VERSION,
    evidenceCeiling: 'static_tool',
    status: inconclusive.length > 0 ? 'inconclusive' : 'compared',
    reversals,
    inconclusive,
  };
}
