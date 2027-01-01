/** Compares caller-normalized literal alert annotation references without evaluating templates or PromQL. */
export const PROMETHEUS_ALERT_TEMPLATE_LABELS_VERSION = '1.0.0';

export interface PrometheusAlertTemplateLocation {
  readonly line: number;
  readonly column: number;
}

export interface PrometheusAlertTemplateReference {
  readonly name: string;
  readonly location: PrometheusAlertTemplateLocation;
}

export interface PrometheusAlertTemplateAnnotation {
  readonly name: string;
  readonly references: readonly PrometheusAlertTemplateReference[];
  readonly indirect: boolean;
  readonly complete: boolean;
  readonly location: PrometheusAlertTemplateLocation;
}

export interface PrometheusAlertTemplateRule {
  readonly file: string;
  readonly group: string;
  readonly rule: string;
  readonly location: PrometheusAlertTemplateLocation;
  readonly complete: boolean;
  readonly annotations: readonly PrometheusAlertTemplateAnnotation[];
  readonly expressionLabels: { readonly complete: boolean; readonly names: readonly string[] };
  readonly ruleLabels: { readonly complete: boolean; readonly names: readonly string[] };
}

export interface PrometheusAlertTemplateInventory {
  readonly complete: boolean;
  readonly rules: readonly PrometheusAlertTemplateRule[];
}

export interface PrometheusAlertTemplateLabelsInput {
  readonly before: PrometheusAlertTemplateInventory;
  readonly after: PrometheusAlertTemplateInventory;
}

export type PrometheusAlertTemplateLabelsDiagnostic =
  | {
      readonly code: 'unresolved-label-reference';
      readonly file: string;
      readonly group: string;
      readonly rule: string;
      readonly annotation: string;
      readonly label: string;
      readonly location: PrometheusAlertTemplateLocation;
    }
  | {
      readonly code:
        | 'indirect-lookup'
        | 'incomplete-expression-analysis'
        | 'incomplete-annotation-analysis'
        | 'incomplete-rule-analysis';
      readonly file: string;
      readonly group: string;
      readonly rule: string;
      readonly annotation: string;
      readonly location: PrometheusAlertTemplateLocation;
    }
  | { readonly code: 'incomplete-inventory' };

const RULE_LIMIT = 2_000;
const ANNOTATION_LIMIT = 10_000;
const TOKEN_LIMIT = 20_000;
const LABEL_LIMIT = 20_000;
const OUTPUT_LIMIT = 10_000;
const LABEL = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
const FILE = /^[A-Za-z0-9_./-]{1,512}$/;
const compareText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const validLocation = (value: unknown): value is PrometheusAlertTemplateLocation =>
  isRecord(value) &&
  Number.isSafeInteger(value.line) &&
  (value.line as number) > 0 &&
  Number.isSafeInteger(value.column) &&
  (value.column as number) > 0;
const identity = (rule: PrometheusAlertTemplateRule): string =>
  JSON.stringify([rule.file, rule.group, rule.rule]);
const validText = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length > 0 &&
  value.length <= 512 &&
  !Array.from(value).some((character) => {
    const code = character.codePointAt(0)!;
    return code < 32 || code === 127;
  });

function invalid(): never {
  throw new Error('invalid normalized input');
}

function normalize(value: unknown): Map<string, PrometheusAlertTemplateRule> {
  if (
    !isRecord(value) ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.rules) ||
    value.rules.length > RULE_LIMIT
  )
    return invalid();
  const result = new Map<string, PrometheusAlertTemplateRule>();
  let annotations = 0;
  let tokens = 0;
  let labels = 0;
  for (const raw of value.rules) {
    if (
      !isRecord(raw) ||
      typeof raw.file !== 'string' ||
      !FILE.test(raw.file) ||
      raw.file.includes('..') ||
      !validText(raw.group) ||
      !validText(raw.rule) ||
      !validLocation(raw.location) ||
      typeof raw.complete !== 'boolean' ||
      !Array.isArray(raw.annotations) ||
      !isRecord(raw.expressionLabels) ||
      typeof raw.expressionLabels.complete !== 'boolean' ||
      !Array.isArray(raw.expressionLabels.names) ||
      !isRecord(raw.ruleLabels) ||
      typeof raw.ruleLabels.complete !== 'boolean' ||
      !Array.isArray(raw.ruleLabels.names)
    )
      return invalid();
    const sourceNames = [raw.expressionLabels.names, raw.ruleLabels.names];
    for (const names of sourceNames) {
      for (const name of names) {
        if (++labels > LABEL_LIMIT || typeof name !== 'string' || !LABEL.test(name))
          return invalid();
      }
    }
    const seenAnnotations = new Set<string>();
    for (const item of raw.annotations) {
      if (
        ++annotations > ANNOTATION_LIMIT ||
        !isRecord(item) ||
        !validText(item.name) ||
        seenAnnotations.has(item.name) ||
        typeof item.indirect !== 'boolean' ||
        typeof item.complete !== 'boolean' ||
        !validLocation(item.location) ||
        !Array.isArray(item.references)
      )
        return invalid();
      seenAnnotations.add(item.name);
      for (const ref of item.references) {
        if (
          ++tokens > TOKEN_LIMIT ||
          !isRecord(ref) ||
          typeof ref.name !== 'string' ||
          !LABEL.test(ref.name) ||
          !validLocation(ref.location)
        )
          return invalid();
      }
    }
    const key = identity(raw as unknown as PrometheusAlertTemplateRule);
    if (result.has(key)) return invalid();
    result.set(key, raw as unknown as PrometheusAlertTemplateRule);
  }
  return result;
}

/** Reports retained literal references that lose every effective expression and rule label source. */
export function comparePrometheusAlertTemplateLabels(input: PrometheusAlertTemplateLabelsInput): {
  readonly validatorVersion: typeof PROMETHEUS_ALERT_TEMPLATE_LABELS_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly diagnostics: readonly PrometheusAlertTemplateLabelsDiagnostic[];
} {
  if (!isRecord(input)) return invalid();
  const before = normalize(input.before);
  const after = normalize(input.after);
  const priorInventory = input.before as PrometheusAlertTemplateInventory;
  const nextInventory = input.after as PrometheusAlertTemplateInventory;
  if (!priorInventory.complete || !nextInventory.complete) {
    return {
      validatorVersion: PROMETHEUS_ALERT_TEMPLATE_LABELS_VERSION,
      status: 'inconclusive',
      diagnostics: [{ code: 'incomplete-inventory' }],
    };
  }
  const diagnostics: PrometheusAlertTemplateLabelsDiagnostic[] = [];
  for (const key of [...before.keys()].filter((id) => after.has(id)).sort(compareText)) {
    const prior = before.get(key)!;
    const next = after.get(key)!;
    if (!prior.complete || !next.complete) {
      diagnostics.push({
        code: 'incomplete-rule-analysis',
        file: next.file,
        group: next.group,
        rule: next.rule,
        annotation: '',
        location: next.location,
      });
      continue;
    }
    const priorAnnotations = new Map(prior.annotations.map((item) => [item.name, item]));
    const nextAnnotations = new Map(next.annotations.map((item) => [item.name, item]));
    const oldLabels = new Set([...prior.expressionLabels.names, ...prior.ruleLabels.names]);
    const newLabels = new Set([...next.expressionLabels.names, ...next.ruleLabels.names]);
    for (const name of [...priorAnnotations.keys()]
      .filter((item) => nextAnnotations.has(item))
      .sort(compareText)) {
      const oldAnnotation = priorAnnotations.get(name)!;
      const newAnnotation = nextAnnotations.get(name)!;
      if (oldAnnotation.indirect || newAnnotation.indirect) {
        const indirectAnnotation = newAnnotation.indirect ? newAnnotation : oldAnnotation;
        diagnostics.push({
          code: 'indirect-lookup',
          file: next.file,
          group: next.group,
          rule: next.rule,
          annotation: name,
          location: indirectAnnotation.location,
        });
      }
      if (!oldAnnotation.complete || !newAnnotation.complete) {
        const incompleteAnnotation = newAnnotation.complete ? oldAnnotation : newAnnotation;
        diagnostics.push({
          code: 'incomplete-annotation-analysis',
          file: next.file,
          group: next.group,
          rule: next.rule,
          annotation: name,
          location: incompleteAnnotation.location,
        });
      }
      if (
        !prior.expressionLabels.complete ||
        !prior.ruleLabels.complete ||
        !next.expressionLabels.complete ||
        !next.ruleLabels.complete
      ) {
        if (newAnnotation.references.length)
          diagnostics.push({
            code: 'incomplete-expression-analysis',
            file: next.file,
            group: next.group,
            rule: next.rule,
            annotation: name,
            location: newAnnotation.location,
          });
        continue;
      }
      if (!oldAnnotation.complete || !newAnnotation.complete || newAnnotation.indirect) continue;
      const previousReferences = new Set(oldAnnotation.references.map((ref) => ref.name));
      const currentReferences = [
        ...new Map(
          [...newAnnotation.references]
            .sort(
              (a, b) =>
                compareText(a.name, b.name) ||
                a.location.line - b.location.line ||
                a.location.column - b.location.column,
            )
            .map((ref) => [ref.name, ref]),
        ).values(),
      ];
      for (const ref of currentReferences) {
        if (
          previousReferences.has(ref.name) &&
          oldLabels.has(ref.name) &&
          !newLabels.has(ref.name)
        ) {
          diagnostics.push({
            code: 'unresolved-label-reference',
            file: next.file,
            group: next.group,
            rule: next.rule,
            annotation: name,
            label: ref.name,
            location: ref.location,
          });
        }
      }
    }
  }
  diagnostics.sort((a, b) => {
    const key = (item: PrometheusAlertTemplateLabelsDiagnostic) =>
      item.code === 'incomplete-inventory'
        ? ''
        : `${item.file}\0${item.group}\0${item.rule}\0${'annotation' in item ? item.annotation : ''}\0${'label' in item ? item.label : ''}\0${item.code}`;
    return compareText(key(a), key(b));
  });
  if (diagnostics.length > OUTPUT_LIMIT) return invalid();
  return {
    validatorVersion: PROMETHEUS_ALERT_TEMPLATE_LABELS_VERSION,
    status: diagnostics.some((item) => item.code !== 'unresolved-label-reference')
      ? 'inconclusive'
      : 'complete',
    diagnostics,
  };
}
