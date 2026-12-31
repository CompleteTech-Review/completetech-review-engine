/** Compares caller-parsed Prometheus annotation references without evaluating templates. */
export const PROMETHEUS_ALERT_TEMPLATE_VALUES_VERSION = '1.0.0';

const MAX_RULES = 2_000;
const MAX_ANNOTATIONS = 20_000;
const MAX_PARTS = 100_000;
const MAX_TEXT = 1_024;
const FILE = /^[A-Za-z0-9_./-]{1,512}$/;
const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const invalid = (): never => {
  throw new Error('invalid Prometheus alert template values input');
};
const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const safeText = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= MAX_TEXT;
const safeFile = (value: unknown): value is string =>
  typeof value === 'string' &&
  FILE.test(value) &&
  !value.startsWith('/') &&
  !value.split('/').some((part) => part === '.' || part === '..');

export interface PrometheusAlertTemplateLocation {
  readonly line: number;
  readonly column: number;
}

export type PrometheusAlertTemplatePart =
  | { readonly kind: 'literal'; readonly text: string }
  | { readonly kind: 'value' }
  | { readonly kind: 'label'; readonly name: string }
  | { readonly kind: 'unsupported' };

export interface PrometheusAlertTemplateAnnotation {
  readonly key: string;
  readonly location: PrometheusAlertTemplateLocation;
  readonly parts: readonly PrometheusAlertTemplatePart[];
}

export interface PrometheusAlertTemplateRule {
  readonly file: string;
  readonly group: string;
  readonly alert: string;
  readonly annotations: readonly PrometheusAlertTemplateAnnotation[];
}

export interface PrometheusAlertTemplateInventory {
  readonly complete: boolean;
  readonly rules: readonly PrometheusAlertTemplateRule[];
}

export type PrometheusAlertTemplateValuesDiagnostic =
  | {
      readonly code: 'lost-value-reference';
      readonly file: string;
      readonly group: string;
      readonly alert: string;
      readonly annotation: string;
      readonly beforeLocation: PrometheusAlertTemplateLocation;
      readonly afterLocation: PrometheusAlertTemplateLocation;
    }
  | {
      readonly code: 'unsupported-template';
      readonly file: string;
      readonly group: string;
      readonly alert: string;
      readonly annotation: string;
      readonly location: PrometheusAlertTemplateLocation;
      readonly side: 'before' | 'after';
    }
  | { readonly code: 'incomplete-inventory' };

function validLocation(value: unknown): value is PrometheusAlertTemplateLocation {
  return (
    record(value) &&
    Number.isSafeInteger(value.line) &&
    (value.line as number) > 0 &&
    Number.isSafeInteger(value.column) &&
    (value.column as number) > 0
  );
}

function ruleKey(rule: PrometheusAlertTemplateRule): string {
  return JSON.stringify([rule.file, rule.group, rule.alert]);
}

function validateInventory(value: unknown): Map<string, PrometheusAlertTemplateRule> {
  if (!record(value) || typeof value.complete !== 'boolean' || !Array.isArray(value.rules))
    return invalid();
  if (value.rules.length > MAX_RULES) return invalid();
  const rules = new Map<string, PrometheusAlertTemplateRule>();
  let annotationCount = 0;
  let partCount = 0;
  for (const candidate of value.rules) {
    if (
      !record(candidate) ||
      !safeFile(candidate.file) ||
      !safeText(candidate.group) ||
      !safeText(candidate.alert) ||
      !Array.isArray(candidate.annotations)
    )
      return invalid();
    const annotations: PrometheusAlertTemplateAnnotation[] = [];
    const annotationKeys = new Set<string>();
    for (const rawAnnotation of candidate.annotations) {
      if (
        ++annotationCount > MAX_ANNOTATIONS ||
        !record(rawAnnotation) ||
        !safeText(rawAnnotation.key) ||
        !validLocation(rawAnnotation.location) ||
        !Array.isArray(rawAnnotation.parts)
      )
        return invalid();
      if (annotationKeys.has(rawAnnotation.key)) return invalid();
      annotationKeys.add(rawAnnotation.key);
      const parts: PrometheusAlertTemplatePart[] = [];
      for (const rawPart of rawAnnotation.parts) {
        if (++partCount > MAX_PARTS || !record(rawPart)) return invalid();
        if (rawPart.kind === 'literal' && safeText(rawPart.text)) {
          parts.push({ kind: 'literal', text: rawPart.text });
        } else if (rawPart.kind === 'value' && Object.keys(rawPart).length === 1) {
          parts.push({ kind: 'value' });
        } else if (rawPart.kind === 'label' && safeText(rawPart.name)) {
          parts.push({ kind: 'label', name: rawPart.name });
        } else if (rawPart.kind === 'unsupported' && Object.keys(rawPart).length === 1) {
          parts.push({ kind: 'unsupported' });
        } else {
          return invalid();
        }
      }
      annotations.push({
        key: rawAnnotation.key,
        location: {
          line: rawAnnotation.location.line as number,
          column: rawAnnotation.location.column as number,
        },
        parts,
      });
    }
    const rule = {
      file: candidate.file,
      group: candidate.group,
      alert: candidate.alert,
      annotations,
    } as PrometheusAlertTemplateRule;
    const key = ruleKey(rule);
    if (rules.has(key)) return invalid();
    rules.set(key, rule);
  }
  return rules;
}

/** Compares retained annotation reference inventories; callers parse templates and own completeness. */
export function comparePrometheusAlertTemplateValues(input: {
  readonly before: PrometheusAlertTemplateInventory;
  readonly after: PrometheusAlertTemplateInventory;
}): {
  readonly validatorVersion: typeof PROMETHEUS_ALERT_TEMPLATE_VALUES_VERSION;
  readonly evidenceCeiling: 'static_tool';
  readonly status: 'complete' | 'inconclusive';
  readonly diagnostics: readonly PrometheusAlertTemplateValuesDiagnostic[];
} {
  if (!record(input)) return invalid();
  const beforeInventory = input.before;
  const afterInventory = input.after;
  const before = validateInventory(beforeInventory);
  const after = validateInventory(afterInventory);
  if (!beforeInventory.complete || !afterInventory.complete) {
    return {
      validatorVersion: PROMETHEUS_ALERT_TEMPLATE_VALUES_VERSION,
      evidenceCeiling: 'static_tool',
      status: 'inconclusive',
      diagnostics: [{ code: 'incomplete-inventory' }],
    };
  }

  const diagnostics: PrometheusAlertTemplateValuesDiagnostic[] = [];
  for (const key of [...before.keys()].filter((item) => after.has(item)).sort(compare)) {
    const oldRule = before.get(key)!;
    const newRule = after.get(key)!;
    const newAnnotations = new Map(newRule.annotations.map((item) => [item.key, item]));
    for (const oldAnnotation of oldRule.annotations) {
      const newAnnotation = newAnnotations.get(oldAnnotation.key);
      if (!newAnnotation) continue;
      const oldUnsupported = oldAnnotation.parts.some((part) => part.kind === 'unsupported');
      const newUnsupported = newAnnotation.parts.some((part) => part.kind === 'unsupported');
      if (oldUnsupported || newUnsupported) {
        diagnostics.push({
          code: 'unsupported-template',
          file: oldRule.file,
          group: oldRule.group,
          alert: oldRule.alert,
          annotation: oldAnnotation.key,
          location: newUnsupported ? newAnnotation.location : oldAnnotation.location,
          side: newUnsupported ? 'after' : 'before',
        });
        continue;
      }
      const oldValues = oldAnnotation.parts.filter((part) => part.kind === 'value').length;
      const newValues = newAnnotation.parts.filter((part) => part.kind === 'value').length;
      if (oldValues > 0 && newValues === 0) {
        diagnostics.push({
          code: 'lost-value-reference',
          file: oldRule.file,
          group: oldRule.group,
          alert: oldRule.alert,
          annotation: oldAnnotation.key,
          beforeLocation: oldAnnotation.location,
          afterLocation: newAnnotation.location,
        });
      }
    }
  }
  const diagnosticKey = (item: PrometheusAlertTemplateValuesDiagnostic): string => {
    if (item.code === 'incomplete-inventory') return JSON.stringify(['', '', '', '', item.code]);
    return JSON.stringify([item.file, item.group, item.alert, item.annotation, item.code]);
  };
  diagnostics.sort((a, b) => compare(diagnosticKey(a), diagnosticKey(b)));
  return {
    validatorVersion: PROMETHEUS_ALERT_TEMPLATE_VALUES_VERSION,
    evidenceCeiling: 'static_tool',
    status: diagnostics.some((item) => item.code !== 'lost-value-reference')
      ? 'inconclusive'
      : 'complete',
    diagnostics,
  };
}
