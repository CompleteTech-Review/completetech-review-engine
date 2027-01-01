/** Offline comparison of normalized Prometheus unit-test references and a rule inventory. */
export const PROMETHEUS_RULE_UNIT_EXPECTATIONS_VERSION = '1.0.0';

const MAX_RULES = 10_000;
const MAX_SUITES = 2_000;
const MAX_GROUPS = 10_000;
const MAX_TESTS = 20_000;
const MAX_FILES = 5_000;
const MAX_TEXT = 1_024;

export interface PrometheusRuleUnitRule {
  readonly kind?: 'alert' | 'recording';
  readonly file: string;
  readonly group: string;
  readonly alert: string;
}

export interface PrometheusRuleUnitTest {
  readonly evalTime: string;
  readonly alert: string;
  readonly expectedAlerts: readonly string[];
}

export interface PrometheusRuleUnitSuite {
  readonly file: string;
  readonly ruleFiles: readonly string[];
  readonly groups: readonly {
    readonly name: string;
    readonly tests: readonly PrometheusRuleUnitTest[];
  }[];
}

export interface PrometheusRuleUnitExpectationsInput {
  readonly inventory:
    | {
        readonly status: 'complete' | 'incomplete';
        readonly revision: string;
        readonly rules: readonly PrometheusRuleUnitRule[];
      }
    | { readonly status: 'unavailable' };
  readonly suites: readonly PrometheusRuleUnitSuite[];
}

export interface PrometheusRuleUnitReference {
  readonly suite: string;
  readonly group: string;
  readonly evalTime: string;
  readonly alert: string;
  readonly expectedAlerts: readonly string[];
  readonly status: 'matched' | 'stale' | 'ambiguous' | 'unverified' | 'unavailable';
}

export interface PrometheusRuleUnitDiagnostic {
  readonly code: 'stale-alert-test' | 'ambiguous-alert-test';
  readonly suite: string;
  readonly group: string;
  readonly evalTime: string;
  readonly alert: string;
  readonly candidateRules: readonly PrometheusRuleUnitRule[];
}

const invalid = (): never => {
  throw new Error('invalid prometheus rule unit expectations input');
};
const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const safeText = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length > 0 &&
  value.length <= MAX_TEXT &&
  !Array.from(value).some((character) => {
    const code = character.codePointAt(0)!;
    return code < 32 || code === 127;
  });
const safePath = (value: unknown): value is string =>
  safeText(value) &&
  !value.startsWith('/') &&
  !/^[A-Za-z]:/.test(value) &&
  value.split('/').every((part) => part !== '' && part !== '.' && part !== '..');
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** Returns deterministic diagnostics only; it never parses YAML or invokes promtool. */
export function comparePrometheusRuleUnitExpectations(input: PrometheusRuleUnitExpectationsInput) {
  if (
    !isRecord(input) ||
    !Array.isArray(input.suites) ||
    input.suites.length > MAX_SUITES ||
    !isRecord(input.inventory)
  )
    return invalid();
  const inventory = input.inventory;
  if (inventory.status === 'unavailable') {
    if (Object.keys(inventory).some((key) => key !== 'status')) return invalid();
    if (input.suites.length !== 0) return invalid();
    return {
      validatorVersion: PROMETHEUS_RULE_UNIT_EXPECTATIONS_VERSION,
      evidenceCeiling: 'static_tool' as const,
      status: 'unavailable' as const,
      references: [] as const,
      diagnostics: [] as const,
    };
  }
  if (
    (inventory.status !== 'complete' && inventory.status !== 'incomplete') ||
    !safeText(inventory.revision) ||
    !Array.isArray(inventory.rules) ||
    inventory.rules.length > MAX_RULES
  )
    return invalid();

  const rules: PrometheusRuleUnitRule[] = [];
  const ruleKeys = new Set<string>();
  for (const item of inventory.rules) {
    if (
      !isRecord(item) ||
      !safePath(item.file) ||
      !safeText(item.group) ||
      !safeText(item.alert) ||
      (item.kind !== undefined && item.kind !== 'alert' && item.kind !== 'recording')
    )
      return invalid();
    const key = JSON.stringify([item.kind ?? 'alert', item.file, item.group, item.alert]);
    if (ruleKeys.has(key)) return invalid();
    ruleKeys.add(key);
    rules.push({
      kind: item.kind ?? 'alert',
      file: item.file,
      group: item.group,
      alert: item.alert,
    });
  }

  let groupCount = 0;
  let testCount = 0;
  const suiteFiles = new Set<string>();
  const referenceKeys = new Set<string>();
  const refs: PrometheusRuleUnitReference[] = [];
  for (const suite of input.suites) {
    if (
      !isRecord(suite) ||
      !safePath(suite.file) ||
      suiteFiles.has(suite.file) ||
      !Array.isArray(suite.ruleFiles) ||
      suite.ruleFiles.length > MAX_FILES ||
      !Array.isArray(suite.groups)
    )
      return invalid();
    suiteFiles.add(suite.file);
    const scope = new Set<string>();
    for (const file of suite.ruleFiles) {
      if (!safePath(file)) return invalid();
      scope.add(file); // repeated rule-file entries do not create duplicate candidates
    }
    groupCount += suite.groups.length;
    if (groupCount > MAX_GROUPS) return invalid();
    const groupNames = new Set<string>();
    for (const group of suite.groups) {
      if (
        !isRecord(group) ||
        !safeText(group.name) ||
        groupNames.has(group.name) ||
        !Array.isArray(group.tests)
      )
        return invalid();
      groupNames.add(group.name);
      testCount += group.tests.length;
      if (testCount > MAX_TESTS) return invalid();
      for (const test of group.tests) {
        if (
          !isRecord(test) ||
          !safeText(test.evalTime) ||
          !safeText(test.alert) ||
          !Array.isArray(test.expectedAlerts) ||
          test.expectedAlerts.length > MAX_RULES ||
          test.expectedAlerts.some((name) => !safeText(name))
        )
          return invalid();
        const key = JSON.stringify([suite.file, group.name, test.evalTime, test.alert]);
        if (referenceKeys.has(key)) return invalid();
        referenceKeys.add(key);
        const candidates = rules.filter(
          (rule) => rule.kind !== 'recording' && rule.alert === test.alert && scope.has(rule.file),
        );
        const status =
          inventory.status === 'incomplete'
            ? ('unverified' as const)
            : candidates.length === 0
              ? ('stale' as const)
              : candidates.length > 1
                ? ('ambiguous' as const)
                : ('matched' as const);
        refs.push({
          suite: suite.file,
          group: group.name,
          evalTime: test.evalTime,
          alert: test.alert,
          expectedAlerts: [...test.expectedAlerts],
          status,
        });
      }
    }
  }
  refs.sort(
    (a, b) =>
      compare(a.suite, b.suite) ||
      compare(a.group, b.group) ||
      compare(a.evalTime, b.evalTime) ||
      compare(a.alert, b.alert),
  );
  const diagnostics: PrometheusRuleUnitDiagnostic[] = refs.flatMap((ref) => {
    if (ref.status !== 'stale' && ref.status !== 'ambiguous') return [];
    const scope = input.suites.find((suite) => suite.file === ref.suite)!.ruleFiles;
    const candidates = rules.filter(
      (rule) => rule.kind !== 'recording' && rule.alert === ref.alert && scope.includes(rule.file),
    );
    return [
      {
        code: ref.status === 'stale' ? 'stale-alert-test' : 'ambiguous-alert-test',
        suite: ref.suite,
        group: ref.group,
        evalTime: ref.evalTime,
        alert: ref.alert,
        candidateRules: candidates,
      },
    ];
  });
  return {
    validatorVersion: PROMETHEUS_RULE_UNIT_EXPECTATIONS_VERSION,
    evidenceCeiling: 'static_tool' as const,
    status: inventory.status === 'complete' ? ('compared' as const) : ('incomplete' as const),
    references: refs,
    diagnostics,
  };
}
