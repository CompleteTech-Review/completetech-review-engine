/** Checks explicit vector matching labels on retained Prometheus rules from caller-normalized observations. */
export const PROMETHEUS_VECTOR_MATCH_LABELS_VERSION = '1.0.0';

const RULE_LIMIT = 10_000;
const MATCH_LIMIT_PER_RULE = 64;
const LABEL_LIMIT = 256;
const NAME_MAX_LENGTH = 512;
const MATCH_ID_MAX_LENGTH = 128;
const FILE_MAX_LENGTH = 1_024;
const NAME_PATTERN = /^[A-Za-z0-9_:@][A-Za-z0-9_:@./-]*$/;
const MATCH_ID_PATTERN = /^[A-Za-z0-9_][A-Za-z0-9_.:/-]*$/;
const LABEL_KEY_PATTERN = /^[A-Za-z_][A-Za-z0-9_]{0,255}$/;

export interface PrometheusVectorMatchSource {
  readonly file: string;
  readonly line: number;
}

export type PrometheusRuleKind = 'alert' | 'recording';
export type PrometheusVectorMatchSide = 'left' | 'right';

export type PrometheusOperandLabelSet =
  | { readonly status: 'complete'; readonly labels: readonly string[] }
  | { readonly status: 'incomplete' }
  | { readonly status: 'dynamic' };

export interface PrometheusVectorOperandObservation {
  readonly comparable: boolean;
  readonly labelSet: PrometheusOperandLabelSet;
  readonly source: PrometheusVectorMatchSource;
}

export type PrometheusVectorMatchModifier =
  | {
      readonly kind: 'on';
      readonly labels: readonly string[];
      readonly dynamicLabels?: boolean;
    }
  | {
      readonly kind: 'ignoring' | 'implicit' | 'unsupported';
    };

export interface PrometheusVectorMatchObservation {
  readonly id: string;
  readonly modifier: PrometheusVectorMatchModifier;
  readonly left: PrometheusVectorOperandObservation;
  readonly right: PrometheusVectorOperandObservation;
  readonly source: PrometheusVectorMatchSource;
}

export interface PrometheusExpressionRuleObservation {
  readonly ruleset: string;
  readonly group: string;
  readonly kind: PrometheusRuleKind;
  readonly name: string;
  readonly source: PrometheusVectorMatchSource;
  readonly matches: readonly PrometheusVectorMatchObservation[];
}

export type PrometheusExpressionInventory =
  | {
      readonly status: 'complete';
      readonly rules: readonly PrometheusExpressionRuleObservation[];
    }
  | { readonly status: 'omitted' }
  | { readonly status: 'parse_failed' };

export type PrometheusVectorMatchUnassessedReason =
  | 'unsupported_modifier'
  | 'implicit_matching'
  | 'non_comparable_operands'
  | 'dynamic_labels'
  | 'incomplete_label_set';

export interface PrometheusVectorMatchMissingLabelDiagnostic {
  readonly ruleset: string;
  readonly group: string;
  readonly kind: PrometheusRuleKind;
  readonly name: string;
  readonly matchId: string;
  readonly side: PrometheusVectorMatchSide;
  readonly label: string;
  readonly source: PrometheusVectorMatchSource;
  readonly ruleSource: PrometheusVectorMatchSource;
  readonly evidenceLevel: 'static_tool';
}

export interface PrometheusVectorMatchUnassessedEntry {
  readonly ruleset: string;
  readonly group: string;
  readonly kind: PrometheusRuleKind;
  readonly name: string;
  readonly matchId: string;
  readonly reason: PrometheusVectorMatchUnassessedReason;
  readonly snapshot: 'base' | 'head';
  readonly side?: PrometheusVectorMatchSide;
  readonly source: PrometheusVectorMatchSource;
  readonly ruleSource: PrometheusVectorMatchSource;
}

export type PrometheusVectorMatchLabelsResult =
  | {
      readonly validatorVersion: typeof PROMETHEUS_VECTOR_MATCH_LABELS_VERSION;
      readonly evidenceCeiling: 'static_tool';
      readonly status: 'compared' | 'partial';
      readonly diagnostics: readonly PrometheusVectorMatchMissingLabelDiagnostic[];
      readonly unassessed: readonly PrometheusVectorMatchUnassessedEntry[];
    }
  | {
      readonly validatorVersion: typeof PROMETHEUS_VECTOR_MATCH_LABELS_VERSION;
      readonly evidenceCeiling: 'static_tool';
      readonly status: 'incomplete';
      readonly unavailable: readonly ('base' | 'head')[];
      readonly diagnostics: readonly [];
      readonly unassessed: readonly [];
    };

interface NormalizedOperand {
  readonly comparable: boolean;
  readonly labelSet:
    | { readonly status: 'complete'; readonly labels: ReadonlySet<string> }
    | { readonly status: 'incomplete' | 'dynamic' };
  readonly source: PrometheusVectorMatchSource;
}

interface NormalizedMatch {
  readonly id: string;
  readonly modifier:
    | {
        readonly kind: 'on';
        readonly labels: ReadonlySet<string>;
        readonly dynamicLabels: boolean;
      }
    | {
        readonly kind: 'ignoring' | 'implicit' | 'unsupported';
      };
  readonly left: NormalizedOperand;
  readonly right: NormalizedOperand;
  readonly source: PrometheusVectorMatchSource;
}

interface NormalizedRule {
  readonly ruleset: string;
  readonly group: string;
  readonly kind: PrometheusRuleKind;
  readonly name: string;
  readonly source: PrometheusVectorMatchSource;
  readonly matches: ReadonlyMap<string, NormalizedMatch>;
}

type NormalizedInventory =
  | { readonly status: 'complete'; readonly rules: ReadonlyMap<string, NormalizedRule> }
  | { readonly status: 'omitted' | 'parse_failed' };

type MatchAssessment =
  | {
      readonly assessable: true;
      readonly matchLabels: ReadonlySet<string>;
      readonly leftLabels: ReadonlySet<string>;
      readonly rightLabels: ReadonlySet<string>;
    }
  | {
      readonly assessable: false;
      readonly reason: PrometheusVectorMatchUnassessedReason;
      readonly side?: PrometheusVectorMatchSide;
      readonly source: PrometheusVectorMatchSource;
    };

const invalid = (): never => {
  throw new Error('invalid normalized input');
};

const compareStrings = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function validName(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= NAME_MAX_LENGTH &&
    NAME_PATTERN.test(value) &&
    value.split('/').every((part) => part !== '' && part !== '.' && part !== '..')
  );
}

function validMatchId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= MATCH_ID_MAX_LENGTH &&
    MATCH_ID_PATTERN.test(value) &&
    value.split('/').every((part) => part !== '' && part !== '.' && part !== '..')
  );
}

function validFile(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= FILE_MAX_LENGTH &&
    !value.startsWith('/') &&
    !/^[A-Za-z]:/.test(value) &&
    value.split('/').every((part) => part !== '' && part !== '.' && part !== '..')
  );
}

function normalizeSource(value: unknown): PrometheusVectorMatchSource {
  if (
    !isPlainRecord(value) ||
    !validFile(value.file) ||
    !Number.isSafeInteger(value.line) ||
    (value.line as number) < 1
  ) {
    return invalid();
  }
  return { file: value.file, line: value.line as number };
}

function normalizeLabelSet(value: unknown): Set<string> {
  if (!Array.isArray(value) || value.length > LABEL_LIMIT) return invalid();
  const labels = new Set<string>();
  for (const label of value) {
    if (typeof label !== 'string' || !LABEL_KEY_PATTERN.test(label) || labels.has(label)) {
      return invalid();
    }
    labels.add(label);
  }
  return labels;
}

function normalizeOperand(value: unknown): NormalizedOperand {
  if (!isPlainRecord(value) || typeof value.comparable !== 'boolean') return invalid();
  const source = normalizeSource(value.source);
  if (!isPlainRecord(value.labelSet)) return invalid();
  if (value.labelSet.status === 'incomplete' || value.labelSet.status === 'dynamic') {
    return {
      comparable: value.comparable,
      labelSet: { status: value.labelSet.status },
      source,
    };
  }
  if (value.labelSet.status === 'complete') {
    return {
      comparable: value.comparable,
      labelSet: { status: 'complete', labels: normalizeLabelSet(value.labelSet.labels) },
      source,
    };
  }
  return invalid();
}

function normalizeModifier(value: unknown): NormalizedMatch['modifier'] {
  if (!isPlainRecord(value)) return invalid();
  if (value.kind === 'ignoring' || value.kind === 'implicit' || value.kind === 'unsupported') {
    return { kind: value.kind };
  }
  if (value.kind === 'on') {
    if (value.dynamicLabels !== undefined && typeof value.dynamicLabels !== 'boolean') {
      return invalid();
    }
    return {
      kind: 'on',
      labels: normalizeLabelSet(value.labels),
      dynamicLabels: value.dynamicLabels === true,
    };
  }
  return invalid();
}

function normalizeMatch(value: unknown): NormalizedMatch {
  if (!isPlainRecord(value) || !validMatchId(value.id)) return invalid();
  return {
    id: value.id,
    modifier: normalizeModifier(value.modifier),
    left: normalizeOperand(value.left),
    right: normalizeOperand(value.right),
    source: normalizeSource(value.source),
  };
}

function logicalRuleKey(
  ruleset: string,
  group: string,
  kind: PrometheusRuleKind,
  name: string,
): string {
  return JSON.stringify([ruleset, group, kind, name]);
}

function normalizeInventory(value: unknown): NormalizedInventory {
  if (!isPlainRecord(value)) return invalid();
  if (value.status === 'omitted' || value.status === 'parse_failed') {
    return { status: value.status };
  }
  if (
    value.status !== 'complete' ||
    !Array.isArray(value.rules) ||
    value.rules.length > RULE_LIMIT
  ) {
    return invalid();
  }

  const rules = new Map<string, NormalizedRule>();
  for (const candidate of value.rules) {
    if (
      !isPlainRecord(candidate) ||
      !validName(candidate.ruleset) ||
      !validName(candidate.group) ||
      (candidate.kind !== 'alert' && candidate.kind !== 'recording') ||
      !validName(candidate.name) ||
      !Array.isArray(candidate.matches) ||
      candidate.matches.length > MATCH_LIMIT_PER_RULE
    ) {
      return invalid();
    }

    const id = logicalRuleKey(candidate.ruleset, candidate.group, candidate.kind, candidate.name);
    if (rules.has(id)) return invalid();

    const matches = new Map<string, NormalizedMatch>();
    for (const rawMatch of candidate.matches) {
      const match = normalizeMatch(rawMatch);
      if (matches.has(match.id)) return invalid();
      matches.set(match.id, match);
    }

    rules.set(id, {
      ruleset: candidate.ruleset,
      group: candidate.group,
      kind: candidate.kind,
      name: candidate.name,
      source: normalizeSource(candidate.source),
      matches,
    });
  }

  return { status: 'complete', rules };
}

function assessMatch(match: NormalizedMatch): MatchAssessment {
  if (match.modifier.kind === 'implicit') {
    return { assessable: false, reason: 'implicit_matching', source: match.source };
  }
  if (match.modifier.kind !== 'on') {
    return { assessable: false, reason: 'unsupported_modifier', source: match.source };
  }
  if (match.modifier.dynamicLabels) {
    return { assessable: false, reason: 'dynamic_labels', source: match.source };
  }
  if (!match.left.comparable) {
    return {
      assessable: false,
      reason: 'non_comparable_operands',
      side: 'left',
      source: match.left.source,
    };
  }
  if (!match.right.comparable) {
    return {
      assessable: false,
      reason: 'non_comparable_operands',
      side: 'right',
      source: match.right.source,
    };
  }
  if (match.left.labelSet.status !== 'complete') {
    return {
      assessable: false,
      reason: match.left.labelSet.status === 'dynamic' ? 'dynamic_labels' : 'incomplete_label_set',
      side: 'left',
      source: match.left.source,
    };
  }
  if (match.right.labelSet.status !== 'complete') {
    return {
      assessable: false,
      reason: match.right.labelSet.status === 'dynamic' ? 'dynamic_labels' : 'incomplete_label_set',
      side: 'right',
      source: match.right.source,
    };
  }

  return {
    assessable: true,
    matchLabels: match.modifier.labels,
    leftLabels: match.left.labelSet.labels,
    rightLabels: match.right.labelSet.labels,
  };
}

function unassessedEntry(
  rule: NormalizedRule,
  matchId: string,
  snapshot: 'base' | 'head',
  assessment: Extract<MatchAssessment, { assessable: false }>,
): PrometheusVectorMatchUnassessedEntry {
  const base: PrometheusVectorMatchUnassessedEntry = {
    ruleset: rule.ruleset,
    group: rule.group,
    kind: rule.kind,
    name: rule.name,
    matchId,
    reason: assessment.reason,
    snapshot,
    source: assessment.source,
    ruleSource: rule.source,
  };
  return assessment.side ? { ...base, side: assessment.side } : base;
}

/**
 * Checks explicit `on(...)` vector matching labels on retained Prometheus rules.
 * Reports newly missing matching labels on complete, comparable operands and separates
 * them from ordinary output label loss and unassessed observations.
 */
export function checkPrometheusVectorMatchLabels(input: {
  readonly base: PrometheusExpressionInventory;
  readonly head: PrometheusExpressionInventory;
}): PrometheusVectorMatchLabelsResult {
  if (!isPlainRecord(input)) return invalid();
  const base = normalizeInventory(input.base);
  const head = normalizeInventory(input.head);

  if (base.status !== 'complete' || head.status !== 'complete') {
    const unavailable: ('base' | 'head')[] = [];
    if (base.status !== 'complete') unavailable.push('base');
    if (head.status !== 'complete') unavailable.push('head');
    return {
      validatorVersion: PROMETHEUS_VECTOR_MATCH_LABELS_VERSION,
      evidenceCeiling: 'static_tool',
      status: 'incomplete',
      unavailable,
      diagnostics: [],
      unassessed: [],
    };
  }

  const diagnostics: PrometheusVectorMatchMissingLabelDiagnostic[] = [];
  const unassessed: PrometheusVectorMatchUnassessedEntry[] = [];

  for (const [id, baseRule] of base.rules) {
    const headRule = head.rules.get(id);
    if (!headRule) continue;

    for (const [matchId, headMatch] of headRule.matches) {
      const headAssessment = assessMatch(headMatch);
      if (!headAssessment.assessable) {
        unassessed.push(unassessedEntry(headRule, matchId, 'head', headAssessment));
        continue;
      }

      const baseMatch = baseRule.matches.get(matchId);
      const baseAssessment = baseMatch ? assessMatch(baseMatch) : undefined;
      if (baseAssessment && !baseAssessment.assessable) {
        unassessed.push(unassessedEntry(baseRule, matchId, 'base', baseAssessment));
        continue;
      }

      const sides: readonly (readonly [
        PrometheusVectorMatchSide,
        ReadonlySet<string>,
        PrometheusVectorMatchSource,
        ReadonlySet<string> | undefined,
      ])[] = [
        ['left', headAssessment.leftLabels, headMatch.left.source, baseAssessment?.leftLabels],
        ['right', headAssessment.rightLabels, headMatch.right.source, baseAssessment?.rightLabels],
      ];

      for (const label of headAssessment.matchLabels) {
        for (const [side, headLabels, operandSource, baseLabels] of sides) {
          if (headLabels.has(label)) continue;
          const alreadyMissing =
            baseAssessment !== undefined &&
            baseLabels !== undefined &&
            baseAssessment.matchLabels.has(label) &&
            !baseLabels.has(label);
          if (alreadyMissing) continue;

          diagnostics.push({
            ruleset: headRule.ruleset,
            group: headRule.group,
            kind: headRule.kind,
            name: headRule.name,
            matchId,
            side,
            label,
            source: operandSource,
            ruleSource: headRule.source,
            evidenceLevel: 'static_tool',
          });
        }
      }
    }
  }

  diagnostics.sort(
    (a, b) =>
      compareStrings(a.ruleset, b.ruleset) ||
      compareStrings(a.group, b.group) ||
      compareStrings(a.kind, b.kind) ||
      compareStrings(a.name, b.name) ||
      compareStrings(a.matchId, b.matchId) ||
      compareStrings(a.side, b.side) ||
      compareStrings(a.label, b.label) ||
      compareStrings(a.source.file, b.source.file) ||
      a.source.line - b.source.line,
  );

  unassessed.sort(
    (a, b) =>
      compareStrings(a.ruleset, b.ruleset) ||
      compareStrings(a.group, b.group) ||
      compareStrings(a.kind, b.kind) ||
      compareStrings(a.name, b.name) ||
      compareStrings(a.matchId, b.matchId) ||
      compareStrings(a.snapshot, b.snapshot) ||
      compareStrings(a.side ?? '', b.side ?? '') ||
      compareStrings(a.reason, b.reason) ||
      compareStrings(a.source.file, b.source.file) ||
      a.source.line - b.source.line,
  );

  return {
    validatorVersion: PROMETHEUS_VECTOR_MATCH_LABELS_VERSION,
    evidenceCeiling: 'static_tool',
    status: unassessed.length > 0 ? 'partial' : 'compared',
    diagnostics,
    unassessed,
  };
}
