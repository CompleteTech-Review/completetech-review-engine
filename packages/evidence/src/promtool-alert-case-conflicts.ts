import { repositoryRelativePath } from './changed-lines.js';
import type { PromtoolRuleLocation } from './promtool-rule-evidence.js';
import { unsafeCharacters } from './sarif.js';

export const PROMTOOL_ALERT_CASE_CONFLICTS_VERSION = '1.0.0';

const MAX_CASES = 20_000;
const MAX_FIELDS = 100;
const MAX_TEXT = 1_024;
const MAX_CONFLICTS = 1_000;

type Fields = Readonly<Record<string, string>>;

interface AlertScope {
  /** Caller-pinned identity of the rule inventory including its revision. */
  readonly ruleInventoryId: string;
  readonly ruleFile: string;
  readonly testFile: string;
  readonly scenarioId: string;
  readonly evaluationTimeMs: number;
  readonly group: string;
  readonly alert: string;
}

export type PromtoolAlertCase = Omit<AlertScope, 'group'> & {
  readonly group?: string;
  readonly location: PromtoolRuleLocation;
} & (
    | {
        readonly expectation?: 'no_alert';
        readonly finalLabels?: never;
        readonly expectedAnnotations?: never;
      }
    | {
        readonly expectation: 'firing';
        readonly finalLabels: Fields;
        readonly expectedAnnotations?: Fields;
      }
  );

export type PromtoolAlertCaseConflict = AlertScope &
  (
    | {
        readonly kind: 'no_alert_vs_firing';
        readonly noAlert: PromtoolRuleLocation;
        readonly firing: PromtoolRuleLocation;
      }
    | {
        readonly kind: 'annotation_mismatch';
        readonly finalLabels: Fields;
        readonly annotation: string;
        readonly locations: readonly [PromtoolRuleLocation, PromtoolRuleLocation];
      }
  );

interface Annotation {
  value: string;
  first: PromtoolRuleLocation;
  differing?: PromtoolRuleLocation;
}

interface AlertGroup {
  scope: AlertScope;
  noAlert?: PromtoolRuleLocation;
  firing?: PromtoolRuleLocation;
  instances: Map<string, { finalLabels: Fields; annotations: Map<string, Annotation> }>;
}

function invalid(): never {
  throw new Error('invalid promtool alert case input');
}

function record(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function identifier(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length <= MAX_TEXT &&
    value.trim() !== '' &&
    !unsafeCharacters(value)
  );
}

function validPath(value: unknown): boolean {
  if (!identifier(value)) return false;
  try {
    return repositoryRelativePath(value, 'invalid_input') === value;
  } catch {
    return false;
  }
}

function integer(value: unknown, minimum: number): boolean {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= minimum;
}

function validateFields(fields: unknown, budget: { entries: number; characters: number }) {
  if (!record(fields)) invalid();
  const keys = Object.keys(fields);
  budget.entries -= keys.length;
  if (keys.length > MAX_FIELDS || budget.entries < 0) invalid();
  for (const key of keys) {
    const value = fields[key];
    if (
      !identifier(key) ||
      typeof value !== 'string' ||
      value.length > MAX_TEXT ||
      unsafeCharacters(value)
    )
      invalid();
    budget.characters -= key.length + value.length;
    if (budget.characters < 0) invalid();
  }
}

function validateCases(cases: readonly PromtoolAlertCase[]) {
  if (!Array.isArray(cases) || cases.length > MAX_CASES) invalid();
  const budget = { entries: 100_000, characters: 8_000_000 };
  for (const item of cases) {
    if (
      !record(item) ||
      !identifier(item.ruleInventoryId) ||
      !validPath(item.ruleFile) ||
      !validPath(item.testFile) ||
      !identifier(item.scenarioId) ||
      !integer(item.evaluationTimeMs, 0) ||
      (item.group !== undefined && !identifier(item.group)) ||
      !identifier(item.alert) ||
      !record(item.location) ||
      !integer(item.location.line, 1) ||
      (item.location.column !== undefined && !integer(item.location.column, 1))
    )
      invalid();
    if (item.expectation === 'firing') {
      validateFields(item.finalLabels, budget);
      if (item.expectedAnnotations !== undefined) validateFields(item.expectedAnnotations, budget);
    } else if (
      (item.expectation !== undefined && item.expectation !== 'no_alert') ||
      item.finalLabels !== undefined ||
      item.expectedAnnotations !== undefined
    )
      invalid();
  }
}

function observeInstance(
  group: AlertGroup,
  labels: Fields,
  annotations: Fields,
  location: PromtoolRuleLocation,
) {
  const finalLabels = Object.fromEntries(
    Object.keys(labels)
      .sort()
      .map((key) => [key, labels[key]!]),
  );
  const key = JSON.stringify(finalLabels);
  let instance = group.instances.get(key);
  if (!instance) {
    instance = { finalLabels, annotations: new Map() };
    group.instances.set(key, instance);
  }
  for (const [name, value] of Object.entries(annotations)) {
    const prior = instance.annotations.get(name);
    if (!prior) instance.annotations.set(name, { value, first: location });
    else if (value !== prior.value) prior.differing ??= location;
  }
}

function* conflictsFor(group: AlertGroup): Generator<PromtoolAlertCaseConflict> {
  const { scope, noAlert, firing, instances } = group;
  if (noAlert && firing) yield { ...scope, kind: 'no_alert_vs_firing', noAlert, firing };
  for (const key of [...instances.keys()].sort()) {
    const { finalLabels, annotations } = instances.get(key)!;
    for (const annotation of [...annotations.keys()].sort()) {
      const { first, differing } = annotations.get(annotation)!;
      if (differing) {
        yield {
          ...scope,
          kind: 'annotation_mismatch',
          finalLabels,
          annotation,
          locations: [first, differing],
        };
      }
    }
  }
}

/** Compares normalized expectations only. No test execution or outcome is inferred. */
export function findPromtoolAlertCaseConflicts(input: {
  readonly cases: readonly PromtoolAlertCase[];
}) {
  if (!record(input)) invalid();
  validateCases(input.cases);
  const groups = new Map<string, AlertGroup>();
  let omittedCount = 0;
  let unresolvedGroupCount = 0;

  // Visit source locations in order so duplicate observations cannot change the witnesses.
  const cases = [...input.cases].sort(
    ({ location: a }, { location: b }) => a.line - b.line || (a.column ?? 0) - (b.column ?? 0),
  );
  for (const item of cases) {
    if (item.expectation === undefined) {
      omittedCount++;
      continue;
    }
    const { ruleInventoryId, ruleFile, testFile, scenarioId, evaluationTimeMs, group, alert } =
      item;
    if (group === undefined) {
      unresolvedGroupCount++;
      continue;
    }
    const scope = {
      ruleInventoryId,
      ruleFile,
      testFile,
      scenarioId,
      evaluationTimeMs,
      group,
      alert,
    };
    const key = JSON.stringify(scope);
    let entry = groups.get(key);
    if (!entry) {
      entry = { scope, instances: new Map() };
      groups.set(key, entry);
    }
    const { line, column } = item.location;
    const location = column === undefined ? { line } : { line, column };
    if (item.expectation === 'no_alert') {
      entry.noAlert ??= location;
    } else {
      entry.firing ??= location;
      if (item.expectedAnnotations)
        observeInstance(entry, item.finalLabels, item.expectedAnnotations, location);
    }
  }

  const conflicts: PromtoolAlertCaseConflict[] = [];
  let truncated = false;
  outer: for (const key of [...groups.keys()].sort()) {
    for (const conflict of conflictsFor(groups.get(key)!)) {
      if (conflicts.length === MAX_CONFLICTS) {
        truncated = true;
        break outer;
      }
      conflicts.push(conflict);
    }
  }
  return {
    validatorVersion: PROMTOOL_ALERT_CASE_CONFLICTS_VERSION,
    evidenceCeiling: 'static_tool' as const,
    omittedCount,
    unresolvedGroupCount,
    conflicts,
    truncated,
  };
}
