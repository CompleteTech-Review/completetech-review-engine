import type {
  PrometheusExpressionRuleObservation,
  PrometheusVectorMatchModifier,
  PrometheusVectorMatchSide as Side,
  PrometheusVectorMatchSource as Source,
} from './prometheus-vector-match-labels.js';

export const RECORDING_LABEL_JOIN_CARDINALITY_VERSION = '1.0.0';

const RULE_LIMIT = 10_000;
const MATCH_LIMIT = 64;
const SERIES_LIMIT = 10_000;
const LABEL_LIMIT = 256;
const REPORT_LIMIT = 1_000;
const LABEL_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,255}$/;
const OPERATORS = new Set([
  '+',
  '-',
  '*',
  '/',
  '%',
  '^',
  'atan2',
  '==',
  '!=',
  '>',
  '<',
  '>=',
  '<=',
]);
const SIDES = ['left', 'right'] as const;

export interface JoinSeries {
  readonly id: string;
  readonly labels: Readonly<Record<string, string>>;
}

export interface JoinOperand {
  readonly comparable: boolean;
  readonly source: Source;
  readonly inventory:
    | { readonly status: 'complete'; readonly series: readonly JoinSeries[] }
    | { readonly status: 'incomplete' | 'dynamic' };
}

type Mode = 'one_to_one' | 'group_left' | 'group_right';

export interface JoinMatch {
  readonly id: string;
  readonly operator: string;
  readonly mode: Mode | 'unsupported';
  readonly modifier: PrometheusVectorMatchModifier;
  readonly left: JoinOperand;
  readonly right: JoinOperand;
  readonly source: Source;
}

type RuleIdentity = Omit<PrometheusExpressionRuleObservation, 'source' | 'matches'>;

export interface JoinRule extends RuleIdentity {
  readonly source: Source;
  readonly matches: readonly JoinMatch[];
}

export type JoinInventory =
  | { readonly status: 'complete'; readonly rules: readonly JoinRule[] }
  | { readonly status: 'omitted' | 'parse_failed' | 'incomplete' };

type Snapshot = 'base' | 'head';

interface Provenance extends RuleIdentity {
  readonly matchId: string;
  readonly ruleSource: Source;
  readonly matchSource: Source;
  readonly source: Source;
}

export interface JoinDiagnostic extends Provenance {
  readonly evidenceLevel: 'static_tool';
  readonly operator: string;
  readonly mode: Mode;
  readonly matchingLabels: readonly string[];
  readonly side: Side;
  readonly seriesIds: readonly [string, string];
  readonly oppositeSeriesId: string;
}

export interface JoinUnassessed extends Provenance {
  readonly snapshot: Snapshot;
  readonly side?: Side;
  readonly reason:
    | 'unsupported_operator'
    | 'unsupported_mode'
    | 'implicit_matching'
    | 'unsupported_modifier'
    | 'dynamic_labels'
    | 'non_comparable_operands'
    | 'incomplete_series';
}

export type RecordingLabelJoinCardinalityResult = {
  readonly validatorVersion: typeof RECORDING_LABEL_JOIN_CARDINALITY_VERSION;
  readonly evidenceCeiling: 'static_tool';
  readonly diagnosticsTruncated: boolean;
  readonly unassessedTruncated: boolean;
} & (
  | {
      readonly status: 'compared' | 'partial';
      readonly diagnostics: readonly JoinDiagnostic[];
      readonly unassessed: readonly JoinUnassessed[];
    }
  | {
      readonly status: 'incomplete';
      readonly unavailable: readonly Snapshot[];
      readonly diagnostics: readonly [];
      readonly unassessed: readonly [];
    }
);

function invalid(): never {
  throw new Error('invalid normalized input');
}

function plain(value: unknown): boolean {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function safeSegments(value: string): boolean {
  return value.split('/').every((part) => part !== '' && part !== '.' && part !== '..');
}

function validName(value: string): boolean {
  return (
    typeof value === 'string' &&
    value.length <= 512 &&
    /^[A-Za-z0-9_:@][A-Za-z0-9_:@./-]*$/.test(value) &&
    safeSegments(value)
  );
}

function validId(value: string): boolean {
  return (
    typeof value === 'string' &&
    value.length <= 128 &&
    /^[A-Za-z0-9_][A-Za-z0-9_.:/-]*$/.test(value) &&
    safeSegments(value)
  );
}

function source(value: Source): Source {
  if (
    !plain(value) ||
    typeof value.file !== 'string' ||
    value.file.length > 1024 ||
    /^[A-Za-z]:|[\\\p{Cc}]/u.test(value.file) ||
    !safeSegments(value.file) ||
    !Number.isSafeInteger(value.line) ||
    value.line < 1
  )
    return invalid();
  return { file: value.file, line: value.line };
}

function validateModifier(modifier: PrometheusVectorMatchModifier): void {
  if (!plain(modifier)) return invalid();
  if (modifier.kind === 'on') {
    const { labels, dynamicLabels } = modifier;
    if (
      !Array.isArray(labels) ||
      labels.length > LABEL_LIMIT ||
      (dynamicLabels !== undefined && typeof dynamicLabels !== 'boolean')
    )
      return invalid();
    for (const label of labels) {
      if (typeof label !== 'string' || !LABEL_NAME.test(label)) return invalid();
    }
    if (new Set(labels).size !== labels.length) return invalid();
  } else if (!['implicit', 'ignoring', 'unsupported'].includes(modifier.kind)) return invalid();
}

const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

interface Budget {
  rows: number;
  labelChars: number;
}

function normalizeOperand(operand: JoinOperand, budget: Budget): JoinOperand {
  if (!plain(operand) || typeof operand.comparable !== 'boolean' || !plain(operand.inventory))
    return invalid();
  const { inventory, comparable } = operand;
  const location = source(operand.source);
  if (inventory.status === 'dynamic' || inventory.status === 'incomplete') {
    return { comparable, source: location, inventory };
  }
  if (
    inventory.status !== 'complete' ||
    !Array.isArray(inventory.series) ||
    inventory.series.length > SERIES_LIMIT
  )
    return invalid();
  budget.rows -= inventory.series.length;
  if (budget.rows < 0) return invalid();

  const unique = new Map<string, JoinSeries>();
  for (const row of inventory.series) {
    if (!plain(row) || !validId(row.id) || !plain(row.labels)) return invalid();
    const keys = Object.keys(row.labels);
    if (keys.length > LABEL_LIMIT) return invalid();
    const prior = unique.get(row.id);
    if (prior && Object.keys(prior.labels).length !== keys.length) return invalid();
    for (const key of keys) {
      const value = row.labels[key];
      if (!LABEL_NAME.test(key) || typeof value !== 'string' || value.length > 2048)
        return invalid();
      budget.labelChars -= key.length + value.length;
      if (budget.labelChars < 0 || (prior && prior.labels[key] !== value)) return invalid();
    }
    unique.set(row.id, row);
  }
  const series = [...unique.values()].sort((a, b) => compare(a.id, b.id));
  return { comparable, source: location, inventory: { status: 'complete', series } };
}

interface IndexedRule extends RuleIdentity {
  readonly source: Source;
  readonly matches: ReadonlyMap<string, JoinMatch>;
}

function indexInventory(input: JoinInventory): Map<string, IndexedRule> | undefined {
  if (!plain(input)) return invalid();
  if (
    input.status === 'omitted' ||
    input.status === 'parse_failed' ||
    input.status === 'incomplete'
  )
    return undefined;
  if (input.status !== 'complete' || !Array.isArray(input.rules) || input.rules.length > RULE_LIMIT)
    return invalid();

  const rules = new Map<string, IndexedRule>();
  const budget = { rows: 100_000, labelChars: 8 * 1024 * 1024 };
  for (const rule of input.rules) {
    if (
      !plain(rule) ||
      !validName(rule.ruleset) ||
      !validName(rule.group) ||
      !validName(rule.name) ||
      (rule.kind !== 'alert' && rule.kind !== 'recording') ||
      !Array.isArray(rule.matches) ||
      rule.matches.length > MATCH_LIMIT
    )
      return invalid();
    const { ruleset, group, kind, name } = rule;
    const key = JSON.stringify([ruleset, group, kind, name]);
    if (rules.has(key)) return invalid();
    const matches = new Map<string, JoinMatch>();
    for (const match of rule.matches) {
      if (
        !plain(match) ||
        !validId(match.id) ||
        matches.has(match.id) ||
        typeof match.operator !== 'string' ||
        match.operator.length === 0 ||
        match.operator.length > 128 ||
        !['one_to_one', 'group_left', 'group_right', 'unsupported'].includes(match.mode)
      )
        return invalid();
      validateModifier(match.modifier);
      matches.set(match.id, {
        id: match.id,
        operator: match.operator,
        mode: match.mode,
        modifier: match.modifier,
        source: source(match.source),
        left: normalizeOperand(match.left, budget),
        right: normalizeOperand(match.right, budget),
      });
    }
    rules.set(key, { ruleset, group, kind, name, source: source(rule.source), matches });
  }
  return rules;
}

type Groups = Map<string, string[]>;

interface Projection {
  readonly mode: Mode;
  readonly labels: readonly string[];
  readonly left: Groups;
  readonly right: Groups;
}

function project(series: readonly JoinSeries[], labels: readonly string[]): Groups {
  const groups: Groups = new Map();
  // Both operands use the same sorted tuple. Prometheus equates absent and empty labels.
  for (const row of series) {
    const key = JSON.stringify(
      labels.map((name) => (Object.hasOwn(row.labels, name) ? row.labels[name] : '')),
    );
    const group = groups.get(key);
    if (group) group.push(row.id);
    else groups.set(key, [row.id]);
  }
  return groups;
}

function provenance(rule: IndexedRule, match: JoinMatch, side?: Side): Provenance {
  const { ruleset, group, kind, name } = rule;
  return {
    ruleset,
    group,
    kind,
    name,
    matchId: match.id,
    ruleSource: rule.source,
    matchSource: match.source,
    source: side ? match[side].source : match.source,
  };
}

function assess(
  rule: IndexedRule,
  match: JoinMatch,
  snapshot: Snapshot,
  report: (entry: JoinUnassessed) => void,
): Projection | undefined {
  function skip(reason: JoinUnassessed['reason'], side?: Side): undefined {
    report({ ...provenance(rule, match, side), snapshot, reason, ...(side && { side }) });
    return undefined;
  }
  const { mode, modifier, left, right } = match;
  if (!OPERATORS.has(match.operator)) return skip('unsupported_operator');
  if (mode === 'unsupported') return skip('unsupported_mode');
  if (modifier.kind === 'implicit') return skip('implicit_matching');
  if (modifier.kind !== 'on') return skip('unsupported_modifier');
  if (modifier.dynamicLabels) return skip('dynamic_labels');
  for (const side of SIDES) {
    const operand = match[side];
    if (!operand.comparable) return skip('non_comparable_operands', side);
    if (operand.inventory.status === 'dynamic') return skip('dynamic_labels', side);
  }
  if (left.inventory.status !== 'complete') return skip('incomplete_series', 'left');
  if (right.inventory.status !== 'complete') return skip('incomplete_series', 'right');
  const labels = [...modifier.labels].sort();
  return {
    mode,
    labels,
    left: project(left.inventory.series, labels),
    right: project(right.inventory.series, labels),
  };
}

function requiresUnique(mode: Mode, side: Side): boolean {
  return mode === 'one_to_one' || (mode === 'group_left' ? side === 'right' : side === 'left');
}

function* newWitnesses(base: Projection, head: Projection, side: Side) {
  if (!requiresUnique(head.mode, side)) return;
  const opposite = side === 'left' ? 'right' : 'left';
  const previous = new Map<string, string[]>();
  if (requiresUnique(base.mode, side)) {
    for (const [key, ids] of base[side]) {
      if (ids.length < 2 || !base[opposite].has(key)) continue;
      for (const id of ids) previous.set(id, ids);
    }
  }

  for (const [key, ids] of head[side]) {
    const oppositeSeriesId = head[opposite].get(key)?.[0];
    const first = ids[0];
    if (first === undefined || ids.length < 2 || oppositeSeriesId === undefined) continue;
    // Old groups partition the IDs. If every member shared the first ID's old
    // group, every pair is old. Otherwise one scan finds a new pair.
    const oldGroup = previous.get(first);
    const second = ids.find((id) => id !== first && (!oldGroup || previous.get(id) !== oldGroup));
    if (second !== undefined) yield { seriesIds: [first, second] as const, oppositeSeriesId };
  }
}

/** Compare only retained binary matches in caller-normalized, finite snapshots. */
export function compareRecordingLabelJoinCardinality(input: {
  readonly base: JoinInventory;
  readonly head: JoinInventory;
}): RecordingLabelJoinCardinalityResult {
  if (!plain(input)) return invalid();
  const base = indexInventory(input.base);
  const head = indexInventory(input.head);
  const metadata = {
    validatorVersion: RECORDING_LABEL_JOIN_CARDINALITY_VERSION,
    evidenceCeiling: 'static_tool',
  } as const;
  if (!base || !head) {
    const unavailable: Snapshot[] = [];
    if (!base) unavailable.push('base');
    if (!head) unavailable.push('head');
    return {
      ...metadata,
      status: 'incomplete',
      unavailable,
      diagnostics: [],
      unassessed: [],
      diagnosticsTruncated: false,
      unassessedTruncated: false,
    };
  }

  const diagnostics: JoinDiagnostic[] = [];
  const unassessed: JoinUnassessed[] = [];
  let diagnosticsTruncated = false;
  let unassessedTruncated = false;
  const report = (entry: JoinUnassessed) => {
    if (unassessed.length < REPORT_LIMIT) unassessed.push(entry);
    else unassessedTruncated = true;
  };

  // Traverse in report order so both caps are independent of input order.
  const ordered = [...head.entries()].sort(
    ([, a], [, b]) =>
      compare(a.ruleset, b.ruleset) ||
      compare(a.group, b.group) ||
      compare(a.kind, b.kind) ||
      compare(a.name, b.name),
  );
  for (const [key, rule] of ordered) {
    const prior = base.get(key);
    if (!prior) continue;
    for (const match of [...rule.matches.values()].sort((a, b) => compare(a.id, b.id))) {
      const original = prior.matches.get(match.id);
      if (!original) continue;
      const before = assess(prior, original, 'base', report);
      const after = assess(rule, match, 'head', report);
      if (!before || !after) continue;
      for (const side of SIDES) {
        for (const witness of newWitnesses(before, after, side)) {
          if (diagnostics.length === REPORT_LIMIT) {
            diagnosticsTruncated = true;
            break;
          }
          diagnostics.push({
            ...provenance(rule, match, side),
            side,
            operator: match.operator,
            mode: after.mode,
            matchingLabels: after.labels,
            ...witness,
            evidenceLevel: 'static_tool',
          });
        }
      }
    }
  }
  return {
    ...metadata,
    status: unassessed.length ? 'partial' : 'compared',
    diagnostics,
    unassessed,
    diagnosticsTruncated,
    unassessedTruncated,
  };
}
