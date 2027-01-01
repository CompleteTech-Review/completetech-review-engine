/** Compares caller-decoded rule expectations with caller-resolved suite files. */
export const PROMETHEUS_RULE_TEST_GAPS_VERSION = '1.0.0';

const MAX_SUITES = 1_000;
const MAX_RULES = 10_000;
const MAX_FILES = 5_000;
const MAX_EXPECTATIONS = 20_000;
const MAX_TEXT = 1_024;

export interface PrometheusRuleDefinition {
  readonly file: string;
  readonly group: string;
  readonly name: string;
  readonly kind: 'alert' | 'recording';
}

export interface PrometheusRuleExpectation {
  readonly id: string;
  readonly group: string;
  readonly name: string;
  readonly kind: 'alert' | 'recording';
}

export interface PrometheusRuleTestSuite {
  readonly id: string;
  readonly inventory:
    | { readonly status: 'complete' | 'partial'; readonly ruleFiles: readonly string[] }
    | { readonly status: 'unavailable' };
  readonly expectations: readonly PrometheusRuleExpectation[];
}

export type PrometheusRuleDefinitions =
  | { readonly status: 'complete' | 'partial'; readonly rules: readonly PrometheusRuleDefinition[] }
  | { readonly status: 'unavailable' };

const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const invalid = (): never => {
  throw new Error('invalid prometheus rule test gap input');
};
const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const safeText = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= MAX_TEXT;
const safePath = (value: unknown): value is string =>
  safeText(value) &&
  !value.startsWith('/') &&
  !/^[A-Za-z]:/.test(value) &&
  value.split('/').every((part) => part !== '' && part !== '.' && part !== '..');

/** Projects static suite selection gaps; it does not run or evaluate promtool tests. */
export function comparePrometheusRuleTestGaps(input: {
  readonly suites: readonly PrometheusRuleTestSuite[];
  readonly definitions: PrometheusRuleDefinitions;
}) {
  if (!record(input) || !Array.isArray(input.suites) || input.suites.length > MAX_SUITES)
    return invalid();
  const { definitions } = input;
  if (!record(definitions)) return invalid();
  const rules: PrometheusRuleDefinition[] = [];
  if (definitions.status === 'unavailable') {
    if (Object.keys(definitions).some((key) => key !== 'status')) return invalid();
  } else {
    if (
      (definitions.status !== 'complete' && definitions.status !== 'partial') ||
      !Array.isArray(definitions.rules) ||
      definitions.rules.length > MAX_RULES
    )
      return invalid();
    const identities = new Set<string>();
    for (const candidate of definitions.rules) {
      if (
        !record(candidate) ||
        !safePath(candidate.file) ||
        !safeText(candidate.group) ||
        !safeText(candidate.name) ||
        (candidate.kind !== 'alert' && candidate.kind !== 'recording')
      )
        return invalid();
      const identity = JSON.stringify([
        candidate.file,
        candidate.group,
        candidate.name,
        candidate.kind,
      ]);
      if (identities.has(identity)) return invalid();
      identities.add(identity);
      rules.push({
        file: candidate.file,
        group: candidate.group,
        name: candidate.name,
        kind: candidate.kind,
      });
    }
  }

  let expectationCount = 0;
  const suiteIds = new Set<string>();
  const suites = input.suites
    .map((candidate) => {
      if (
        !record(candidate) ||
        !safeText(candidate.id) ||
        !record(candidate.inventory) ||
        !Array.isArray(candidate.expectations)
      )
        return invalid();
      const inventory = candidate.inventory;
      if (suiteIds.has(candidate.id)) return invalid();
      suiteIds.add(candidate.id);
      expectationCount += candidate.expectations.length;
      if (expectationCount > MAX_EXPECTATIONS) return invalid();
      let files: Set<string> | undefined;
      if (inventory.status === 'unavailable') {
        if (Object.keys(inventory).some((key) => key !== 'status')) return invalid();
      } else {
        if (
          (inventory.status !== 'complete' && inventory.status !== 'partial') ||
          !Array.isArray(inventory.ruleFiles) ||
          inventory.ruleFiles.length > MAX_FILES
        )
          return invalid();
        files = new Set<string>();
        for (const file of inventory.ruleFiles) {
          if (!safePath(file) || files.has(file)) return invalid();
          files.add(file);
        }
      }
      const expectationIds = new Set<string>();
      const expectations = candidate.expectations
        .map((item) => {
          if (
            !record(item) ||
            !safeText(item.id) ||
            !safeText(item.group) ||
            !safeText(item.name) ||
            (item.kind !== 'alert' && item.kind !== 'recording')
          )
            return invalid();
          if (expectationIds.has(item.id)) return invalid();
          expectationIds.add(item.id);
          const matching = rules.filter(
            (rule) =>
              rule.group === item.group && rule.name === item.name && rule.kind === item.kind,
          );
          const selected = matching.filter((rule) => files?.has(rule.file));
          const status =
            definitions.status === 'unavailable' || inventory.status === 'unavailable'
              ? 'unavailable'
              : matching.length > 1
                ? 'ambiguous'
                : selected.length === 1
                  ? 'selected'
                  : matching.length === 1 &&
                      inventory.status === 'complete' &&
                      definitions.status === 'complete'
                    ? 'omitted'
                    : matching.length === 0 && definitions.status === 'complete'
                      ? 'missing_definition'
                      : 'indeterminate';
          return {
            id: item.id,
            group: item.group,
            name: item.name,
            kind: item.kind,
            status,
            definitions: matching
              .map(({ file, group }) => ({ file, group }))
              .sort((a, b) => compare(a.file, b.file) || compare(a.group, b.group)),
            ...(status === 'omitted' && matching[0]
              ? { definition: { file: matching[0].file, group: matching[0].group } }
              : {}),
          };
        })
        .sort((a, b) => compare(a.id, b.id));
      return { id: candidate.id, expectations };
    })
    .sort((a, b) => compare(a.id, b.id));

  return {
    validatorVersion: PROMETHEUS_RULE_TEST_GAPS_VERSION,
    evidenceCeiling: 'static_tool' as const,
    suites,
  };
}
