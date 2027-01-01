/**
 * Offline comparison of caller-normalized Prometheus alert rules and promtool
 * test group inventories to detect retained expectations that lose a required
 * external label supplied to an annotation template.
 */
import { assertProvenance, unsafeCharacters, type TrustedToolProvenance } from './sarif.js';

export const PROMETHEUS_ALERT_TEST_EXTERNAL_LABELS_VERSION = '1.0.0';

const MAX_RULES = 2_000;
const MAX_ANNOTATIONS = 20_000;
const MAX_TEST_GROUPS = 2_000;
const MAX_EXPECTATIONS = 20_000;
const MAX_LABEL_KEYS_PER_LIST = 256;
const MAX_TOTAL_LABEL_KEYS = 100_000;
const MAX_RULE_FILES_PER_GROUP = 500;
const MAX_DIAGNOSTICS = 20_000;
const MAX_PATH = 512;
const MAX_TEXT = 1_024;

const LABEL_KEY_PATTERN = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
const ANNOTATION_KEY_PATTERN = /^[A-Za-z_][A-Za-z0-9_.-]{0,127}$/;

const INPUT_KEYS = new Set(['before', 'after', 'provenance']);
const SNAPSHOT_KEYS = new Set(['rules', 'testGroups']);
const RULE_INVENTORY_KEYS = new Set(['complete', 'rules']);
const RULE_KEYS = new Set(['file', 'group', 'alert', 'complete', 'annotations']);
const ANNOTATION_KEYS = new Set(['key', 'complete', 'externalLabelKeys', 'seriesLabelKeys']);
const TEST_GROUP_INVENTORY_KEYS = new Set(['complete', 'testGroups']);
const TEST_GROUP_KEYS = new Set([
  'file',
  'group',
  'complete',
  'ruleFiles',
  'externalLabelKeys',
  'seriesLabelKeys',
  'expectations',
]);
const EXPECTATION_KEYS = new Set(['id', 'alert', 'ruleFile', 'ruleGroup', 'seriesLabelKeys']);

export interface PrometheusAlertRuleIdentity {
  readonly file: string;
  readonly group: string;
  readonly alert: string;
}

export interface PrometheusAlertTestCaseIdentity {
  readonly file: string;
  readonly group: string;
  readonly id: string;
}

export interface PrometheusAlertAnnotationExternalLabelSpec {
  readonly key: string;
  /** False when the annotation contains arbitrary or unparsed template constructs. */
  readonly complete: boolean;
  /** Explicit external label keys referenced via `$externalLabels.<key>`. */
  readonly externalLabelKeys: readonly string[];
  /**
   * Optional explicit series/alert label keys referenced via `$labels.<key>`.
   * Strictly separate from `externalLabelKeys` and never treated as external label requirements.
   */
  readonly seriesLabelKeys?: readonly string[] | undefined;
}

export interface PrometheusAlertRuleExternalLabels {
  readonly file: string;
  readonly group: string;
  readonly alert: string;
  /** False when this rule's annotations were not parsed completely. */
  readonly complete: boolean;
  readonly annotations: readonly PrometheusAlertAnnotationExternalLabelSpec[];
}

export interface PrometheusAlertRuleExternalLabelInventory {
  /** False when rule files or rules in this snapshot were not parsed completely. */
  readonly complete: boolean;
  readonly rules: readonly PrometheusAlertRuleExternalLabels[];
}

export interface PrometheusAlertTestExpectation {
  /** Stable identifier for the test case within its test group. */
  readonly id: string;
  /** Target alert name (`alertname` in promtool `alert_rule_test`). */
  readonly alert: string;
  /** Optional repository-relative rule file path resolved by the caller normalizer. */
  readonly ruleFile?: string | undefined;
  /** Optional rule group name resolved by the caller normalizer. */
  readonly ruleGroup?: string | undefined;
  /**
   * Optional series/expected label keys attached to this expectation (for example `exp_labels`).
   * Strictly separate from test group `externalLabelKeys`.
   */
  readonly seriesLabelKeys?: readonly string[] | undefined;
}

export interface PromtoolTestGroupExternalLabels {
  /** Repository-relative promtool unit test file path. */
  readonly file: string;
  /** Stable test group identifier within the test file. */
  readonly group: string;
  /** False when the test group, its external label keys, or its expectations were not parsed completely. */
  readonly complete: boolean;
  /** Optional repository-relative rule files loaded by this test file/group (`rule_files`). */
  readonly ruleFiles?: readonly string[] | undefined;
  /** Keys declared in the test group's `external_labels` mapping (keys only; values are not accepted). */
  readonly externalLabelKeys: readonly string[];
  /**
   * Optional series label keys declared on `input_series` in this test group.
   * Strictly separate from `externalLabelKeys` and never satisfies `$externalLabels.<key>`.
   */
  readonly seriesLabelKeys?: readonly string[] | undefined;
  readonly expectations: readonly PrometheusAlertTestExpectation[];
}

export interface PromtoolTestGroupInventory {
  /** False when promtool test files or groups in this snapshot were not parsed completely. */
  readonly complete: boolean;
  readonly testGroups: readonly PromtoolTestGroupExternalLabels[];
}

export interface PrometheusAlertTestExternalLabelsSnapshot {
  readonly rules: PrometheusAlertRuleExternalLabelInventory;
  readonly testGroups: PromtoolTestGroupInventory;
}

export interface PrometheusAlertTestExternalLabelsInput {
  readonly before: PrometheusAlertTestExternalLabelsSnapshot;
  readonly after: PrometheusAlertTestExternalLabelsSnapshot;
  /**
   * Optional trusted execution provenance supplied by the caller's tool boundary.
   * Static evidence attribution (`source`, `evidenceLevel`, `tier`, `tool`) is
   * attached only when valid provenance is supplied, capped at `static_tool`.
   */
  readonly provenance?: TrustedToolProvenance | undefined;
}

export type PrometheusAlertTestExternalLabelsDiagnostic =
  | {
      readonly code: 'missing-external-label';
      readonly rule: PrometheusAlertRuleIdentity;
      readonly annotation: string;
      readonly externalLabel: string;
      readonly testCase: PrometheusAlertTestCaseIdentity;
    }
  | {
      readonly code: 'duplicate-rule';
      readonly side: 'before' | 'after';
      readonly rule: PrometheusAlertRuleIdentity;
    }
  | {
      readonly code: 'ambiguous-rule-reference';
      readonly side: 'before' | 'after';
      readonly alert: string;
      readonly ruleFile?: string;
      readonly ruleGroup?: string;
      readonly testCase: PrometheusAlertTestCaseIdentity;
    }
  | {
      readonly code: 'missing-rule-reference';
      readonly side: 'before' | 'after';
      readonly alert: string;
      readonly ruleFile?: string;
      readonly ruleGroup?: string;
      readonly testCase: PrometheusAlertTestCaseIdentity;
    }
  | {
      readonly code: 'incomplete-parsing';
      readonly side: 'before' | 'after';
      readonly scope: 'rules' | 'test-groups';
    }
  | {
      readonly code: 'incomplete-parsing';
      readonly side: 'before' | 'after';
      readonly scope: 'test-group';
      readonly testFile: string;
      readonly testGroup: string;
    }
  | {
      readonly code: 'incomplete-parsing';
      readonly side: 'before' | 'after';
      readonly scope: 'rule';
      readonly rule: PrometheusAlertRuleIdentity;
    }
  | {
      readonly code: 'incomplete-parsing';
      readonly side: 'before' | 'after';
      readonly scope: 'annotation';
      readonly rule: PrometheusAlertRuleIdentity;
      readonly annotation: string;
    };

export interface PrometheusAlertTestExternalLabelsResult {
  readonly validatorVersion: typeof PROMETHEUS_ALERT_TEST_EXTERNAL_LABELS_VERSION;
  readonly evidenceCeiling: 'static_tool';
  readonly status: 'complete' | 'inconclusive';
  readonly source?: 'static_tool';
  readonly evidenceLevel?: 'static_tool';
  readonly tier?: 0 | 1 | 2;
  readonly tool?: { readonly name: string; readonly version: string };
  readonly diagnostics: readonly PrometheusAlertTestExternalLabelsDiagnostic[];
}

interface NormalizedAnnotation {
  readonly key: string;
  readonly complete: boolean;
  readonly externalLabelKeys: ReadonlySet<string>;
}

interface NormalizedRule {
  readonly identity: PrometheusAlertRuleIdentity;
  readonly identityKey: string;
  readonly complete: boolean;
  readonly annotations: ReadonlyMap<string, NormalizedAnnotation>;
}

interface NormalizedExpectation {
  readonly id: string;
  readonly alert: string;
  readonly ruleFile?: string;
  readonly ruleGroup?: string;
}

interface NormalizedTestGroup {
  readonly file: string;
  readonly group: string;
  readonly complete: boolean;
  readonly ruleFiles?: ReadonlySet<string>;
  readonly externalLabelKeys: ReadonlySet<string>;
  readonly expectations: ReadonlyMap<string, NormalizedExpectation>;
}

interface NormalizedSnapshot {
  readonly rulesComplete: boolean;
  readonly rules: readonly NormalizedRule[];
  readonly rulesByAlert: ReadonlyMap<string, readonly NormalizedRule[]>;
  readonly duplicateRuleIdentities: ReadonlyMap<string, PrometheusAlertRuleIdentity>;
  readonly testGroupsComplete: boolean;
  readonly testGroups: readonly NormalizedTestGroup[];
  readonly expectationsByKey: ReadonlyMap<
    string,
    {
      readonly group: NormalizedTestGroup;
      readonly expectation: NormalizedExpectation;
    }
  >;
}

function invalid(message = 'invalid Prometheus alert test external labels input'): never {
  throw new Error(message);
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function assertAllowedKeys(record: Record<string, unknown>, allowed: ReadonlySet<string>): void {
  for (const key of Object.keys(record)) {
    if (!allowed.has(key)) invalid();
  }
}

function safeText(value: unknown): string {
  if (
    typeof value !== 'string' ||
    value.trim().length === 0 ||
    value.length > MAX_TEXT ||
    unsafeCharacters(value)
  ) {
    invalid();
  }
  return value;
}

function safePath(value: unknown): string {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > MAX_PATH ||
    unsafeCharacters(value) ||
    value.startsWith('/') ||
    /^[A-Za-z]:/.test(value) ||
    value.includes('\\') ||
    value.split('/').some((part) => part === '' || part === '.' || part === '..')
  ) {
    invalid();
  }
  return value;
}

function safeKey(value: unknown, pattern: RegExp): string {
  if (typeof value !== 'string' || !pattern.test(value)) invalid();
  return value;
}

function validateLabelKeyList(
  value: unknown,
  counter: { count: number },
  optional = false,
): Set<string> {
  if (value === undefined && optional) return new Set<string>();
  if (!Array.isArray(value) || value.length > MAX_LABEL_KEYS_PER_LIST) invalid();
  const keys = new Set<string>();
  for (let i = 0; i < value.length; i += 1) {
    if (!Object.hasOwn(value, i)) invalid();
    if (++counter.count > MAX_TOTAL_LABEL_KEYS) invalid();
    const key = safeKey(value[i], LABEL_KEY_PATTERN);
    if (keys.has(key)) invalid();
    keys.add(key);
  }
  return keys;
}

function validateRuleFiles(value: unknown): Set<string> | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length > MAX_RULE_FILES_PER_GROUP) invalid();
  const files = new Set<string>();
  for (let i = 0; i < value.length; i += 1) {
    if (!Object.hasOwn(value, i)) invalid();
    const file = safePath(value[i]);
    if (files.has(file)) invalid();
    files.add(file);
  }
  return files;
}

function ruleIdentityKey(identity: PrometheusAlertRuleIdentity): string {
  return JSON.stringify([identity.file, identity.group, identity.alert]);
}

function expectationKey(file: string, group: string, id: string): string {
  return JSON.stringify([file, group, id]);
}

function validateSnapshot(value: unknown): NormalizedSnapshot {
  if (!isPlainRecord(value)) invalid();
  assertAllowedKeys(value, SNAPSHOT_KEYS);

  const rawRulesInventory = value.rules;
  const rawTestGroupsInventory = value.testGroups;
  if (!isPlainRecord(rawRulesInventory) || !isPlainRecord(rawTestGroupsInventory)) invalid();
  assertAllowedKeys(rawRulesInventory, RULE_INVENTORY_KEYS);
  assertAllowedKeys(rawTestGroupsInventory, TEST_GROUP_INVENTORY_KEYS);

  if (
    typeof rawRulesInventory.complete !== 'boolean' ||
    !Array.isArray(rawRulesInventory.rules) ||
    rawRulesInventory.rules.length > MAX_RULES
  ) {
    invalid();
  }
  if (
    typeof rawTestGroupsInventory.complete !== 'boolean' ||
    !Array.isArray(rawTestGroupsInventory.testGroups) ||
    rawTestGroupsInventory.testGroups.length > MAX_TEST_GROUPS
  ) {
    invalid();
  }

  const labelKeyCounter = { count: 0 };
  let annotationCount = 0;
  const rules: NormalizedRule[] = [];
  const rulesByAlert = new Map<string, NormalizedRule[]>();
  const ruleCounts = new Map<string, number>();
  const duplicateRuleIdentities = new Map<string, PrometheusAlertRuleIdentity>();

  for (let i = 0; i < rawRulesInventory.rules.length; i += 1) {
    if (!Object.hasOwn(rawRulesInventory.rules, i)) invalid();
    const rawRule: unknown = rawRulesInventory.rules[i];
    if (!isPlainRecord(rawRule)) invalid();
    assertAllowedKeys(rawRule, RULE_KEYS);
    if (typeof rawRule.complete !== 'boolean' || !Array.isArray(rawRule.annotations)) invalid();

    const identity: PrometheusAlertRuleIdentity = {
      file: safePath(rawRule.file),
      group: safeText(rawRule.group),
      alert: safeText(rawRule.alert),
    };
    const identityKey = ruleIdentityKey(identity);
    const annotations = new Map<string, NormalizedAnnotation>();

    for (let j = 0; j < rawRule.annotations.length; j += 1) {
      if (!Object.hasOwn(rawRule.annotations, j)) invalid();
      if (++annotationCount > MAX_ANNOTATIONS) invalid();
      const rawAnnotation: unknown = rawRule.annotations[j];
      if (!isPlainRecord(rawAnnotation)) invalid();
      assertAllowedKeys(rawAnnotation, ANNOTATION_KEYS);
      if (typeof rawAnnotation.complete !== 'boolean') invalid();
      const key = safeKey(rawAnnotation.key, ANNOTATION_KEY_PATTERN);
      if (annotations.has(key)) invalid();
      const externalLabelKeys = validateLabelKeyList(
        rawAnnotation.externalLabelKeys,
        labelKeyCounter,
      );
      // Validate seriesLabelKeys for contract integrity without mixing them into externalLabelKeys.
      validateLabelKeyList(rawAnnotation.seriesLabelKeys, labelKeyCounter, true);
      annotations.set(key, {
        key,
        complete: rawAnnotation.complete,
        externalLabelKeys,
      });
    }

    const normalizedRule: NormalizedRule = {
      identity,
      identityKey,
      complete: rawRule.complete,
      annotations,
    };
    rules.push(normalizedRule);
    const byAlert = rulesByAlert.get(identity.alert) ?? [];
    byAlert.push(normalizedRule);
    rulesByAlert.set(identity.alert, byAlert);

    const seenCount = (ruleCounts.get(identityKey) ?? 0) + 1;
    ruleCounts.set(identityKey, seenCount);
    if (seenCount > 1) {
      duplicateRuleIdentities.set(identityKey, identity);
    }
  }

  let expectationCount = 0;
  const testGroups: NormalizedTestGroup[] = [];
  const seenTestGroups = new Set<string>();
  const expectationsByKey = new Map<
    string,
    {
      readonly group: NormalizedTestGroup;
      readonly expectation: NormalizedExpectation;
    }
  >();

  for (let i = 0; i < rawTestGroupsInventory.testGroups.length; i += 1) {
    if (!Object.hasOwn(rawTestGroupsInventory.testGroups, i)) invalid();
    const rawGroup: unknown = rawTestGroupsInventory.testGroups[i];
    if (!isPlainRecord(rawGroup)) invalid();
    assertAllowedKeys(rawGroup, TEST_GROUP_KEYS);
    if (typeof rawGroup.complete !== 'boolean' || !Array.isArray(rawGroup.expectations)) invalid();

    const file = safePath(rawGroup.file);
    const group = safeText(rawGroup.group);
    const groupKey = JSON.stringify([file, group]);
    if (seenTestGroups.has(groupKey)) invalid();
    seenTestGroups.add(groupKey);

    const ruleFiles = validateRuleFiles(rawGroup.ruleFiles);
    const externalLabelKeys = validateLabelKeyList(rawGroup.externalLabelKeys, labelKeyCounter);
    // Validate seriesLabelKeys strictly separately; they never satisfy externalLabelKeys.
    validateLabelKeyList(rawGroup.seriesLabelKeys, labelKeyCounter, true);

    const expectations = new Map<string, NormalizedExpectation>();
    const normalizedGroup: NormalizedTestGroup = {
      file,
      group,
      complete: rawGroup.complete,
      ...(ruleFiles === undefined ? {} : { ruleFiles }),
      externalLabelKeys,
      expectations,
    };

    for (let j = 0; j < rawGroup.expectations.length; j += 1) {
      if (!Object.hasOwn(rawGroup.expectations, j)) invalid();
      if (++expectationCount > MAX_EXPECTATIONS) invalid();
      const rawExpectation: unknown = rawGroup.expectations[j];
      if (!isPlainRecord(rawExpectation)) invalid();
      assertAllowedKeys(rawExpectation, EXPECTATION_KEYS);

      const id = safeText(rawExpectation.id);
      if (expectations.has(id)) invalid();
      const alert = safeText(rawExpectation.alert);
      const ruleFile =
        rawExpectation.ruleFile === undefined ? undefined : safePath(rawExpectation.ruleFile);
      const ruleGroup =
        rawExpectation.ruleGroup === undefined ? undefined : safeText(rawExpectation.ruleGroup);
      validateLabelKeyList(rawExpectation.seriesLabelKeys, labelKeyCounter, true);

      const normalizedExpectation: NormalizedExpectation = {
        id,
        alert,
        ...(ruleFile === undefined ? {} : { ruleFile }),
        ...(ruleGroup === undefined ? {} : { ruleGroup }),
      };
      expectations.set(id, normalizedExpectation);
      expectationsByKey.set(expectationKey(file, group, id), {
        group: normalizedGroup,
        expectation: normalizedExpectation,
      });
    }

    testGroups.push(normalizedGroup);
  }

  return {
    rulesComplete: rawRulesInventory.complete,
    rules,
    rulesByAlert,
    duplicateRuleIdentities,
    testGroupsComplete: rawTestGroupsInventory.complete,
    testGroups,
    expectationsByKey,
  };
}

type RuleJoinResult =
  | { readonly kind: 'matched'; readonly rule: NormalizedRule }
  | { readonly kind: 'missing' }
  | { readonly kind: 'duplicate-identity' }
  | { readonly kind: 'ambiguous' };

function joinExpectationToRule(
  expectation: NormalizedExpectation,
  group: NormalizedTestGroup,
  snapshot: NormalizedSnapshot,
): RuleJoinResult {
  const candidates = (snapshot.rulesByAlert.get(expectation.alert) ?? []).filter(
    (rule) =>
      (group.ruleFiles === undefined || group.ruleFiles.has(rule.identity.file)) &&
      (expectation.ruleFile === undefined || rule.identity.file === expectation.ruleFile) &&
      (expectation.ruleGroup === undefined || rule.identity.group === expectation.ruleGroup),
  );
  if (candidates.length === 0) return { kind: 'missing' };
  if (candidates.length === 1) {
    const matched = candidates[0]!;
    if (snapshot.duplicateRuleIdentities.has(matched.identityKey)) {
      return { kind: 'duplicate-identity' };
    }
    return { kind: 'matched', rule: matched };
  }
  const uniqueIdentities = new Set(candidates.map((candidate) => candidate.identityKey));
  if (uniqueIdentities.size === 1) {
    return { kind: 'duplicate-identity' };
  }
  return { kind: 'ambiguous' };
}

function sideRank(side: 'before' | 'after' | undefined): string {
  if (side === 'before') return '0';
  if (side === 'after') return '1';
  return '';
}

function diagnosticSortKey(item: PrometheusAlertTestExternalLabelsDiagnostic): string {
  switch (item.code) {
    case 'missing-external-label':
      return JSON.stringify([
        item.code,
        item.rule.file,
        item.rule.group,
        item.rule.alert,
        item.annotation,
        item.externalLabel,
        item.testCase.file,
        item.testCase.group,
        item.testCase.id,
        '',
        '',
      ]);
    case 'duplicate-rule':
      return JSON.stringify([
        item.code,
        item.rule.file,
        item.rule.group,
        item.rule.alert,
        '',
        '',
        '',
        '',
        '',
        '',
        sideRank(item.side),
      ]);
    case 'ambiguous-rule-reference':
    case 'missing-rule-reference':
      return JSON.stringify([
        item.code,
        item.ruleFile ?? '',
        item.ruleGroup ?? '',
        item.alert,
        '',
        '',
        item.testCase.file,
        item.testCase.group,
        item.testCase.id,
        '',
        sideRank(item.side),
      ]);
    case 'incomplete-parsing':
      switch (item.scope) {
        case 'rules':
        case 'test-groups':
          return JSON.stringify([
            item.code,
            '',
            '',
            '',
            '',
            '',
            '',
            '',
            '',
            item.scope,
            sideRank(item.side),
          ]);
        case 'test-group':
          return JSON.stringify([
            item.code,
            '',
            '',
            '',
            '',
            '',
            item.testFile,
            item.testGroup,
            '',
            item.scope,
            sideRank(item.side),
          ]);
        case 'rule':
          return JSON.stringify([
            item.code,
            item.rule.file,
            item.rule.group,
            item.rule.alert,
            '',
            '',
            '',
            '',
            '',
            item.scope,
            sideRank(item.side),
          ]);
        case 'annotation':
          return JSON.stringify([
            item.code,
            item.rule.file,
            item.rule.group,
            item.rule.alert,
            item.annotation,
            '',
            '',
            '',
            '',
            item.scope,
            sideRank(item.side),
          ]);
      }
  }
}

/**
 * Compares normalized Prometheus alert rule and promtool test group inventories
 * across `before` and `after` snapshots to flag retained expectations that lose
 * a required external label supplied to an annotation template. Does not parse
 * YAML, evaluate Go templates, inspect label values, or execute `promtool`.
 */
export function comparePrometheusAlertTestExternalLabels(
  input: PrometheusAlertTestExternalLabelsInput,
): PrometheusAlertTestExternalLabelsResult {
  if (!isPlainRecord(input)) invalid();
  assertAllowedKeys(input, INPUT_KEYS);

  let provenanceFields:
    | {
        readonly source: 'static_tool';
        readonly evidenceLevel: 'static_tool';
        readonly tier: 0 | 1 | 2;
        readonly tool: { readonly name: string; readonly version: string };
      }
    | Record<string, never> = {};

  if (Object.hasOwn(input, 'provenance') && input.provenance !== undefined) {
    const provenance = input.provenance as TrustedToolProvenance;
    assertProvenance(provenance);
    provenanceFields = {
      source: 'static_tool',
      evidenceLevel: 'static_tool',
      tier: provenance.tier,
      tool: {
        name: provenance.toolName,
        version: provenance.toolVersion,
      },
    };
  }

  const before = validateSnapshot(input.before);
  const after = validateSnapshot(input.after);

  const diagnostics: PrometheusAlertTestExternalLabelsDiagnostic[] = [];
  const emittedKeys = new Set<string>();
  const push = (diagnostic: PrometheusAlertTestExternalLabelsDiagnostic): void => {
    const key = diagnosticSortKey(diagnostic);
    if (emittedKeys.has(key)) return;
    if (diagnostics.length >= MAX_DIAGNOSTICS) invalid('diagnostic limit exceeded');
    emittedKeys.add(key);
    diagnostics.push(diagnostic);
  };

  if (
    !before.rulesComplete ||
    !after.rulesComplete ||
    !before.testGroupsComplete ||
    !after.testGroupsComplete
  ) {
    if (!before.rulesComplete) {
      push({ code: 'incomplete-parsing', side: 'before', scope: 'rules' });
    }
    if (!after.rulesComplete) {
      push({ code: 'incomplete-parsing', side: 'after', scope: 'rules' });
    }
    if (!before.testGroupsComplete) {
      push({ code: 'incomplete-parsing', side: 'before', scope: 'test-groups' });
    }
    if (!after.testGroupsComplete) {
      push({ code: 'incomplete-parsing', side: 'after', scope: 'test-groups' });
    }
    diagnostics.sort((a, b) => compareStrings(diagnosticSortKey(a), diagnosticSortKey(b)));
    return {
      validatorVersion: PROMETHEUS_ALERT_TEST_EXTERNAL_LABELS_VERSION,
      evidenceCeiling: 'static_tool',
      status: 'inconclusive',
      ...provenanceFields,
      diagnostics,
    };
  }

  for (const identity of before.duplicateRuleIdentities.values()) {
    push({
      code: 'duplicate-rule',
      side: 'before',
      rule: { ...identity },
    });
  }
  for (const identity of after.duplicateRuleIdentities.values()) {
    push({
      code: 'duplicate-rule',
      side: 'after',
      rule: { ...identity },
    });
  }

  for (const group of before.testGroups) {
    if (!group.complete) {
      push({
        code: 'incomplete-parsing',
        side: 'before',
        scope: 'test-group',
        testFile: group.file,
        testGroup: group.group,
      });
    }
  }
  for (const group of after.testGroups) {
    if (!group.complete) {
      push({
        code: 'incomplete-parsing',
        side: 'after',
        scope: 'test-group',
        testFile: group.file,
        testGroup: group.group,
      });
    }
  }

  for (const key of [...before.expectationsByKey.keys()].sort(compareStrings)) {
    const beforeEntry = before.expectationsByKey.get(key)!;
    const afterEntry = after.expectationsByKey.get(key);
    if (!afterEntry) continue;

    const { group: beforeGroup, expectation: beforeExpectation } = beforeEntry;
    const { group: afterGroup, expectation: afterExpectation } = afterEntry;
    if (!beforeGroup.complete || !afterGroup.complete) continue;

    const testCase: PrometheusAlertTestCaseIdentity = {
      file: afterGroup.file,
      group: afterGroup.group,
      id: afterExpectation.id,
    };

    const beforeJoin = joinExpectationToRule(beforeExpectation, beforeGroup, before);
    const afterJoin = joinExpectationToRule(afterExpectation, afterGroup, after);

    if (beforeJoin.kind === 'missing') {
      push({
        code: 'missing-rule-reference',
        side: 'before',
        alert: beforeExpectation.alert,
        ...(beforeExpectation.ruleFile === undefined
          ? {}
          : { ruleFile: beforeExpectation.ruleFile }),
        ...(beforeExpectation.ruleGroup === undefined
          ? {}
          : { ruleGroup: beforeExpectation.ruleGroup }),
        testCase,
      });
    } else if (beforeJoin.kind === 'ambiguous') {
      push({
        code: 'ambiguous-rule-reference',
        side: 'before',
        alert: beforeExpectation.alert,
        ...(beforeExpectation.ruleFile === undefined
          ? {}
          : { ruleFile: beforeExpectation.ruleFile }),
        ...(beforeExpectation.ruleGroup === undefined
          ? {}
          : { ruleGroup: beforeExpectation.ruleGroup }),
        testCase,
      });
    }

    if (afterJoin.kind === 'missing') {
      push({
        code: 'missing-rule-reference',
        side: 'after',
        alert: afterExpectation.alert,
        ...(afterExpectation.ruleFile === undefined ? {} : { ruleFile: afterExpectation.ruleFile }),
        ...(afterExpectation.ruleGroup === undefined
          ? {}
          : { ruleGroup: afterExpectation.ruleGroup }),
        testCase,
      });
    } else if (afterJoin.kind === 'ambiguous') {
      push({
        code: 'ambiguous-rule-reference',
        side: 'after',
        alert: afterExpectation.alert,
        ...(afterExpectation.ruleFile === undefined ? {} : { ruleFile: afterExpectation.ruleFile }),
        ...(afterExpectation.ruleGroup === undefined
          ? {}
          : { ruleGroup: afterExpectation.ruleGroup }),
        testCase,
      });
    }

    if (beforeJoin.kind !== 'matched' || afterJoin.kind !== 'matched') continue;

    const beforeRule = beforeJoin.rule;
    const afterRule = afterJoin.rule;

    if (!beforeRule.complete) {
      push({
        code: 'incomplete-parsing',
        side: 'before',
        scope: 'rule',
        rule: { ...beforeRule.identity },
      });
    }
    if (!afterRule.complete) {
      push({
        code: 'incomplete-parsing',
        side: 'after',
        scope: 'rule',
        rule: { ...afterRule.identity },
      });
    }
    if (!beforeRule.complete || !afterRule.complete) continue;

    for (const annotation of beforeRule.annotations.values()) {
      if (!annotation.complete) {
        push({
          code: 'incomplete-parsing',
          side: 'before',
          scope: 'annotation',
          rule: { ...beforeRule.identity },
          annotation: annotation.key,
        });
      }
    }
    for (const annotation of afterRule.annotations.values()) {
      if (!annotation.complete) {
        push({
          code: 'incomplete-parsing',
          side: 'after',
          scope: 'annotation',
          rule: { ...afterRule.identity },
          annotation: annotation.key,
        });
      }
    }

    const sameRuleIdentity = beforeRule.identityKey === afterRule.identityKey;
    for (const afterAnnotation of afterRule.annotations.values()) {
      if (!afterAnnotation.complete) continue;
      const beforeAnnotation = sameRuleIdentity
        ? beforeRule.annotations.get(afterAnnotation.key)
        : undefined;
      if (beforeAnnotation && !beforeAnnotation.complete) continue;

      for (const externalLabel of afterAnnotation.externalLabelKeys) {
        if (afterGroup.externalLabelKeys.has(externalLabel)) continue;
        const existedBefore =
          beforeAnnotation !== undefined &&
          beforeAnnotation.externalLabelKeys.has(externalLabel) &&
          !beforeGroup.externalLabelKeys.has(externalLabel);
        if (!existedBefore) {
          push({
            code: 'missing-external-label',
            rule: { ...afterRule.identity },
            annotation: afterAnnotation.key,
            externalLabel,
            testCase,
          });
        }
      }
    }
  }

  diagnostics.sort((a, b) => compareStrings(diagnosticSortKey(a), diagnosticSortKey(b)));

  return {
    validatorVersion: PROMETHEUS_ALERT_TEST_EXTERNAL_LABELS_VERSION,
    evidenceCeiling: 'static_tool',
    status: diagnostics.some((item) => item.code !== 'missing-external-label')
      ? 'inconclusive'
      : 'complete',
    ...provenanceFields,
    diagnostics,
  };
}
