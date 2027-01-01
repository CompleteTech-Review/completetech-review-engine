import type {
  PrometheusAlertInventory,
  PrometheusAlertLabel,
  PrometheusAlertRule,
  PrometheusAlertSourceLocation,
} from './prometheus-alert-labels.js';
import { assertProvenance, type TrustedToolProvenance } from './sarif.js';

/** Internal offline check for firing promtool expectations collapsed by alert rule label changes. */
export const PROMETHEUS_ALERT_LABEL_TEST_COLLISIONS_VERSION = '1.0.0';

export interface PrometheusAlertTestSeriesExpectation {
  /** Caller-supplied stable reference to the expected series within the test case. */
  readonly seriesId: string;
  /** Expected series labels before rule label assignments are projected. */
  readonly labels: Readonly<Record<string, string>>;
  /** True when the normalizer retained the complete label set for this series. */
  readonly complete: boolean;
}

export interface PrometheusAlertLabelTestCase {
  readonly id: string;
  /** Optional when a normalizer did not retain the rule file path. */
  readonly file?: string | undefined;
  /** Optional when a normalizer did not retain the rule group name. */
  readonly group?: string | undefined;
  readonly alert: string;
  /** Evaluation instant identifier within the promtool test case. */
  readonly evalTime: string;
  readonly expectation: 'firing' | 'no_alert';
  readonly outcome: 'passed' | 'failed';
  readonly series: readonly PrometheusAlertTestSeriesExpectation[];
}

export interface PrometheusAlertLabelTestCollisionsInput {
  readonly before: PrometheusAlertInventory;
  readonly after: PrometheusAlertInventory;
  readonly cases: readonly PrometheusAlertLabelTestCase[];
  /** Optional trusted execution provenance; `evidenceLevel: 'static_tool'` is only set when valid provenance is supplied. */
  readonly provenance?: TrustedToolProvenance;
}

export interface PrometheusAlertLabelTestCollision {
  readonly caseId: string;
  readonly evalTime: string;
  readonly file: string;
  readonly group: string;
  readonly alert: string;
  readonly seriesIds: readonly string[];
  readonly changedLabels: readonly string[];
}

export type PrometheusAlertLabelTestCollisionDiagnostic =
  | {
      readonly code: 'unresolved-template';
      readonly caseId: string;
      readonly evalTime: string;
      readonly file: string;
      readonly group: string;
      readonly alert: string;
      readonly label?: string;
      readonly seriesId?: string;
      readonly side: 'before' | 'after' | 'series';
    }
  | {
      readonly code: 'ambiguous-rule-match';
      readonly caseId: string;
      readonly evalTime: string;
      readonly alert: string;
      readonly file?: string;
      readonly group?: string;
    }
  | {
      readonly code: 'incomplete-label-set';
      readonly side: 'before' | 'after' | 'series';
      readonly caseId?: string;
      readonly evalTime?: string;
      readonly file?: string;
      readonly group?: string;
      readonly alert?: string;
      readonly seriesId?: string;
    };

export interface PrometheusAlertLabelTestCollisionsResult {
  readonly validatorVersion: typeof PROMETHEUS_ALERT_LABEL_TEST_COLLISIONS_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel?: 'static_tool';
  readonly collisions: readonly PrometheusAlertLabelTestCollision[];
  readonly truncated: boolean;
  readonly diagnostics: readonly PrometheusAlertLabelTestCollisionDiagnostic[];
}

const LIMIT_RULES = 2_000;
const LIMIT_LABELS = 20_000;
const LIMIT_CASES = 20_000;
const LIMIT_SERIES = 20_000;
const LIMIT_SERIES_LABELS = 64;
const LIMIT_COLLISIONS = 1_000;
const LIMIT_TEXT = 1_024;
const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_.-]{0,127}$/;
const FILE = /^[A-Za-z0-9_./-]{1,512}$/;
const SIMPLE_LABEL_TEMPLATE = /^\{\{\s*\$labels\.([A-Za-z_][A-Za-z0-9_]{0,127})\s*\}\}$/;

function order(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function hasControlChar(value: string): boolean {
  for (const character of value) {
    const code = character.codePointAt(0)!;
    if (code < 32 || code === 127) return true;
  }
  return false;
}

function hasTemplateDelimiter(value: string): boolean {
  return value.includes('{{') || value.includes('}}');
}

function validText(value: unknown, pattern: RegExp): value is string {
  return typeof value === 'string' && pattern.test(value);
}

function boundedText(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= LIMIT_TEXT &&
    !hasControlChar(value)
  );
}

function validFile(value: unknown): value is string {
  return (
    validText(value, FILE) &&
    !value.startsWith('/') &&
    !/^[A-Za-z]:/.test(value) &&
    value.split('/').every((part) => part !== '' && part !== '.' && part !== '..')
  );
}

function validLocation(value: unknown): value is PrometheusAlertSourceLocation {
  return (
    isRecord(value) &&
    Number.isSafeInteger(value.line) &&
    (value.line as number) > 0 &&
    Number.isSafeInteger(value.column) &&
    (value.column as number) > 0
  );
}

function validateInventory(value: PrometheusAlertInventory): PrometheusAlertRule[] {
  if (!isRecord(value) || typeof value.complete !== 'boolean' || !Array.isArray(value.rules))
    throw new Error('invalid inventory');
  if (value.rules.length > LIMIT_RULES) throw new Error('invalid or oversized input');

  const rules: PrometheusAlertRule[] = [];
  let labelCount = 0;
  for (const rawRule of value.rules) {
    if (
      !isRecord(rawRule) ||
      !validFile(rawRule.file) ||
      !boundedText(rawRule.group) ||
      !boundedText(rawRule.alert) ||
      !validLocation(rawRule.location) ||
      typeof rawRule.complete !== 'boolean' ||
      !Array.isArray(rawRule.labels)
    )
      throw new Error('invalid alert rule');

    const seen = new Set<string>();
    const labels: PrometheusAlertLabel[] = [];
    for (const label of rawRule.labels) {
      if (++labelCount > LIMIT_LABELS) throw new Error('invalid or oversized input');
      if (
        !isRecord(label) ||
        !validText(label.name, IDENTIFIER) ||
        typeof label.value !== 'string' ||
        label.value.length > LIMIT_TEXT ||
        hasControlChar(label.value) ||
        typeof label.dynamic !== 'boolean' ||
        !validLocation(label.location)
      )
        throw new Error('invalid alert label');
      if (seen.has(label.name)) throw new Error('duplicate alert label');
      seen.add(label.name);
      labels.push({
        name: label.name,
        value: label.value,
        dynamic: label.dynamic,
        location: { line: label.location.line, column: label.location.column },
      });
    }
    rules.push({
      file: rawRule.file,
      group: rawRule.group,
      alert: rawRule.alert,
      location: { line: rawRule.location.line, column: rawRule.location.column },
      complete: rawRule.complete,
      labels,
    });
  }
  return rules;
}

interface NormalizedSeries {
  readonly seriesId: string;
  readonly labels: ReadonlyMap<string, string>;
  readonly complete: boolean;
}

interface NormalizedCase {
  readonly id: string;
  readonly file?: string | undefined;
  readonly group?: string | undefined;
  readonly alert: string;
  readonly evalTime: string;
  readonly expectation: 'firing' | 'no_alert';
  readonly outcome: 'passed' | 'failed';
  readonly series: readonly NormalizedSeries[];
}

function validateCases(rawCases: unknown): NormalizedCase[] {
  if (!Array.isArray(rawCases) || rawCases.length > LIMIT_CASES)
    throw new Error('invalid or oversized input');

  const caseKeys = new Set<string>();
  const cases: NormalizedCase[] = [];
  let totalSeries = 0;
  for (const rawCase of rawCases) {
    if (
      !isRecord(rawCase) ||
      !boundedText(rawCase.id) ||
      (rawCase.file !== undefined && !validFile(rawCase.file)) ||
      (rawCase.group !== undefined && !boundedText(rawCase.group)) ||
      !boundedText(rawCase.alert) ||
      !boundedText(rawCase.evalTime) ||
      (rawCase.expectation !== 'firing' && rawCase.expectation !== 'no_alert') ||
      (rawCase.outcome !== 'passed' && rawCase.outcome !== 'failed') ||
      !Array.isArray(rawCase.series)
    )
      throw new Error('invalid test case');

    const key = JSON.stringify([
      rawCase.id,
      rawCase.file ?? null,
      rawCase.group ?? null,
      rawCase.alert,
      rawCase.evalTime,
    ]);
    if (caseKeys.has(key)) throw new Error('duplicate test case');
    caseKeys.add(key);

    const seriesIds = new Set<string>();
    const series: NormalizedSeries[] = [];
    for (const rawSeries of rawCase.series) {
      if (++totalSeries > LIMIT_SERIES) throw new Error('invalid or oversized input');
      if (
        !isRecord(rawSeries) ||
        !boundedText(rawSeries.seriesId) ||
        !isRecord(rawSeries.labels) ||
        typeof rawSeries.complete !== 'boolean'
      )
        throw new Error('invalid test series');
      if (seriesIds.has(rawSeries.seriesId)) throw new Error('duplicate series id');
      seriesIds.add(rawSeries.seriesId);

      const entries = Object.entries(rawSeries.labels);
      if (entries.length > LIMIT_SERIES_LABELS) throw new Error('invalid or oversized input');
      const labels = new Map<string, string>();
      for (const [name, value] of entries) {
        if (
          !validText(name, IDENTIFIER) ||
          typeof value !== 'string' ||
          value.length > LIMIT_TEXT ||
          hasControlChar(value)
        )
          throw new Error('invalid series label');
        labels.set(name, value);
      }
      series.push({ seriesId: rawSeries.seriesId, labels, complete: rawSeries.complete });
    }

    cases.push({
      id: rawCase.id,
      ...(rawCase.file === undefined ? {} : { file: rawCase.file }),
      ...(rawCase.group === undefined ? {} : { group: rawCase.group }),
      alert: rawCase.alert,
      evalTime: rawCase.evalTime,
      expectation: rawCase.expectation,
      outcome: rawCase.outcome,
      series,
    });
  }
  return cases;
}

function matchingRules(
  rules: readonly PrometheusAlertRule[],
  item: NormalizedCase,
): PrometheusAlertRule[] {
  return rules.filter(
    (rule) =>
      rule.alert === item.alert &&
      (item.file === undefined || rule.file === item.file) &&
      (item.group === undefined || rule.group === item.group),
  );
}

type RuleProjection =
  | { readonly ok: true; readonly labels: Map<string, string>; readonly canonical: string }
  | { readonly ok: false; readonly label: string };

function canonicalizeLabels(labels: ReadonlyMap<string, string>): string {
  const entries = [...labels.entries()].sort((a, b) => order(a[0], b[0]));
  return JSON.stringify(entries);
}

function projectRuleLabels(
  seriesLabels: ReadonlyMap<string, string>,
  ruleLabels: readonly PrometheusAlertLabel[],
): RuleProjection {
  const projected = new Map<string, string>(seriesLabels);
  for (const ruleLabel of ruleLabels) {
    if (!ruleLabel.dynamic) {
      if (hasTemplateDelimiter(ruleLabel.value)) return { ok: false, label: ruleLabel.name };
      projected.set(ruleLabel.name, ruleLabel.value);
      continue;
    }
    const match = SIMPLE_LABEL_TEMPLATE.exec(ruleLabel.value);
    if (!match) return { ok: false, label: ruleLabel.name };
    const sourceName = match[1]!;
    if (!seriesLabels.has(sourceName)) return { ok: false, label: ruleLabel.name };
    projected.set(ruleLabel.name, seriesLabels.get(sourceName)!);
  }
  return { ok: true, labels: projected, canonical: canonicalizeLabels(projected) };
}

function diagnosticKey(item: PrometheusAlertLabelTestCollisionDiagnostic): string {
  return JSON.stringify([
    item.code,
    'side' in item ? item.side : '',
    item.caseId ?? '',
    item.evalTime ?? '',
    item.file ?? '',
    item.group ?? '',
    item.alert ?? '',
    'label' in item ? (item.label ?? '') : '',
    'seriesId' in item ? (item.seriesId ?? '') : '',
  ]);
}

function collisionKey(item: PrometheusAlertLabelTestCollision): string {
  return JSON.stringify([
    item.caseId,
    item.evalTime,
    item.file,
    item.group,
    item.alert,
    item.seriesIds,
  ]);
}

/**
 * Compares explicit before and after Prometheus alert rule label assignments against
 * caller-supplied expected firing series labels within the same case, alert, and
 * evaluation instant. Does not evaluate PromQL, run `promtool`, or assert alert delivery.
 */
export function comparePrometheusAlertLabelTestCollisions(
  input: PrometheusAlertLabelTestCollisionsInput,
): PrometheusAlertLabelTestCollisionsResult {
  if (!isRecord(input)) throw new Error('invalid input');
  const hasProvenance = input.provenance !== undefined;
  if (hasProvenance) assertProvenance(input.provenance!);

  const beforeRules = validateInventory(input.before);
  const afterRules = validateInventory(input.after);
  const cases = validateCases(input.cases);
  const provenanceField = hasProvenance ? ({ evidenceLevel: 'static_tool' } as const) : {};

  if (!input.before.complete || !input.after.complete) {
    const diagnostics: PrometheusAlertLabelTestCollisionDiagnostic[] = [];
    if (!input.before.complete) diagnostics.push({ code: 'incomplete-label-set', side: 'before' });
    if (!input.after.complete) diagnostics.push({ code: 'incomplete-label-set', side: 'after' });
    return {
      validatorVersion: PROMETHEUS_ALERT_LABEL_TEST_COLLISIONS_VERSION,
      status: 'inconclusive',
      ...provenanceField,
      collisions: [],
      truncated: false,
      diagnostics,
    };
  }

  const diagnostics: PrometheusAlertLabelTestCollisionDiagnostic[] = [];
  const seenDiagnostics = new Set<string>();
  const addDiagnostic = (diagnostic: PrometheusAlertLabelTestCollisionDiagnostic): void => {
    const key = diagnosticKey(diagnostic);
    if (seenDiagnostics.has(key)) return;
    seenDiagnostics.add(key);
    diagnostics.push(diagnostic);
  };
  const collisions: PrometheusAlertLabelTestCollision[] = [];

  for (const item of cases) {
    if (item.expectation !== 'firing' || item.outcome !== 'passed') continue;

    const beforeMatches = matchingRules(beforeRules, item);
    const afterMatches = matchingRules(afterRules, item);
    if (beforeMatches.length > 1 || afterMatches.length > 1) {
      addDiagnostic({
        code: 'ambiguous-rule-match',
        caseId: item.id,
        evalTime: item.evalTime,
        alert: item.alert,
        ...(item.file === undefined ? {} : { file: item.file }),
        ...(item.group === undefined ? {} : { group: item.group }),
      });
      continue;
    }
    if (beforeMatches.length !== 1 || afterMatches.length !== 1) continue;

    const beforeRule = beforeMatches[0]!;
    const afterRule = afterMatches[0]!;
    if (!beforeRule.complete || !afterRule.complete) {
      addDiagnostic({
        code: 'incomplete-label-set',
        side: !beforeRule.complete ? 'before' : 'after',
        caseId: item.id,
        evalTime: item.evalTime,
        file: beforeRule.file,
        group: beforeRule.group,
        alert: beforeRule.alert,
      });
      continue;
    }

    let caseInconclusive = false;
    for (const series of item.series) {
      if (!series.complete) {
        addDiagnostic({
          code: 'incomplete-label-set',
          side: 'series',
          caseId: item.id,
          evalTime: item.evalTime,
          file: beforeRule.file,
          group: beforeRule.group,
          alert: beforeRule.alert,
          seriesId: series.seriesId,
        });
        caseInconclusive = true;
        continue;
      }
      for (const [labelName, labelValue] of series.labels) {
        if (hasTemplateDelimiter(labelValue)) {
          addDiagnostic({
            code: 'unresolved-template',
            caseId: item.id,
            evalTime: item.evalTime,
            file: beforeRule.file,
            group: beforeRule.group,
            alert: beforeRule.alert,
            label: labelName,
            seriesId: series.seriesId,
            side: 'series',
          });
          caseInconclusive = true;
        }
      }
    }
    if (caseInconclusive) continue;

    interface ProjectedSeries {
      readonly seriesId: string;
      readonly before: Map<string, string>;
      readonly beforeCanonical: string;
      readonly after: Map<string, string>;
      readonly afterCanonical: string;
    }
    const projected: ProjectedSeries[] = [];
    for (const series of item.series) {
      const beforeProj = projectRuleLabels(series.labels, beforeRule.labels);
      if (!beforeProj.ok) {
        addDiagnostic({
          code: 'unresolved-template',
          caseId: item.id,
          evalTime: item.evalTime,
          file: beforeRule.file,
          group: beforeRule.group,
          alert: beforeRule.alert,
          label: beforeProj.label,
          side: 'before',
        });
        caseInconclusive = true;
        continue;
      }
      const afterProj = projectRuleLabels(series.labels, afterRule.labels);
      if (!afterProj.ok) {
        addDiagnostic({
          code: 'unresolved-template',
          caseId: item.id,
          evalTime: item.evalTime,
          file: afterRule.file,
          group: afterRule.group,
          alert: afterRule.alert,
          label: afterProj.label,
          side: 'after',
        });
        caseInconclusive = true;
        continue;
      }
      projected.push({
        seriesId: series.seriesId,
        before: beforeProj.labels,
        beforeCanonical: beforeProj.canonical,
        after: afterProj.labels,
        afterCanonical: afterProj.canonical,
      });
    }
    if (caseInconclusive) continue;

    const afterGroups = new Map<string, ProjectedSeries[]>();
    for (const entry of projected) {
      const group = afterGroups.get(entry.afterCanonical);
      if (group) group.push(entry);
      else afterGroups.set(entry.afterCanonical, [entry]);
    }

    for (const members of afterGroups.values()) {
      if (members.length < 2) continue;
      const distinctBefore = new Set(members.map((member) => member.beforeCanonical));
      if (distinctBefore.size < 2) continue;

      const labelNames = new Set<string>();
      for (const member of members) {
        for (const name of member.before.keys()) labelNames.add(name);
        for (const name of member.after.keys()) labelNames.add(name);
      }

      const changedLabels: string[] = [];
      for (const name of [...labelNames].sort(order)) {
        const beforeValues = new Set(members.map((member) => member.before.get(name)));
        if (beforeValues.size > 1) changedLabels.push(name);
      }

      collisions.push({
        caseId: item.id,
        evalTime: item.evalTime,
        file: beforeRule.file,
        group: beforeRule.group,
        alert: beforeRule.alert,
        seriesIds: members.map((member) => member.seriesId).sort(order),
        changedLabels,
      });
    }
  }

  collisions.sort((a, b) => order(collisionKey(a), collisionKey(b)));
  diagnostics.sort((a, b) => order(diagnosticKey(a), diagnosticKey(b)));

  const truncated = collisions.length > LIMIT_COLLISIONS;
  return {
    validatorVersion: PROMETHEUS_ALERT_LABEL_TEST_COLLISIONS_VERSION,
    status: diagnostics.length > 0 ? 'inconclusive' : 'complete',
    ...provenanceField,
    collisions: collisions.slice(0, LIMIT_COLLISIONS),
    truncated,
    diagnostics,
  };
}
