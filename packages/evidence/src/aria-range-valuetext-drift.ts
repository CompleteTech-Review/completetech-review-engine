import { mapAriaRuleEvidence } from './aria-rule-evidence.js';
import type {
  AriaExecutionProvenance,
  AriaRuleMapping,
  AriaLocation,
} from './aria-rule-evidence.js';

const MAX_ITEMS = 1000;
const ID = /^[A-Za-z0-9_@][A-Za-z0-9_@./:-]{0,127}$/u;
const LOCALE = /^[A-Za-z0-9][A-Za-z0-9-]{0,63}$/u;

export interface AriaRangeValueSnapshot {
  readonly documentId: string;
  readonly widgetId: string;
  readonly role: string;
  readonly locale: string;
  readonly scale: string;
  readonly value: number | string;
  /** Omission means the optional accessible value text was absent. */
  readonly valueText?: string;
  readonly location: AriaLocation;
}

export interface AriaRangeValueLabel {
  readonly widgetId: string;
  readonly role: string;
  readonly locale: string;
  readonly scale: string;
  readonly value: number | string;
  readonly label: string;
}

export interface AriaRangeValueTextDiagnostic {
  readonly rule: string;
  readonly location: AriaLocation;
  readonly documentId: string;
  readonly widgetId: string;
  readonly role: string;
  readonly locale: string;
  readonly scale: string;
  readonly previousValue: number | string;
  readonly value: number | string;
  readonly actualText: string;
  readonly expectedText: string;
  readonly mapping: 'mapped';
  readonly findingType?: 'semantics' | 'aria';
  readonly wcag: readonly string[];
  readonly evidenceLevel: 'static_tool';
  readonly evidence: { readonly source: 'static_tool'; readonly tier: 0 };
}

function validId(value: unknown): value is string {
  return typeof value === 'string' && ID.test(value);
}

function numericKey(value: unknown): string | null {
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : null;
  if (
    typeof value !== 'string' ||
    value.length > 128 ||
    !/^-?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/u.test(value)
  )
    return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? String(parsed) : null;
}

function widgetKey(item: Pick<AriaRangeValueSnapshot, 'documentId' | 'widgetId'>): string {
  return JSON.stringify([item.documentId, item.widgetId]);
}

function contractKey(item: AriaRangeValueLabel): string {
  return JSON.stringify([
    item.widgetId,
    item.role,
    item.locale,
    item.scale,
    numericKey(item.value),
  ]);
}

function hasControlCharacter(value: string): boolean {
  return [...value].some((character) => {
    const code = character.codePointAt(0)!;
    return code < 32 || (code >= 127 && code <= 159);
  });
}

/** Compare two caller supplied static snapshots against an explicit value-to-label table. */
export function detectAriaRangeValueTextDrift(input: {
  readonly provenance: AriaExecutionProvenance;
  readonly mappings: { readonly version: string; readonly rules: readonly AriaRuleMapping[] };
  readonly rule: string;
  readonly before: readonly AriaRangeValueSnapshot[];
  readonly after: readonly AriaRangeValueSnapshot[];
  readonly labels: readonly AriaRangeValueLabel[];
}): {
  readonly validatorVersion: '1.0.0';
  readonly mappingVersion: string;
  readonly diagnostics: readonly AriaRangeValueTextDiagnostic[];
  readonly inconclusive: number;
} {
  if (
    !input ||
    !Array.isArray(input.before) ||
    !Array.isArray(input.after) ||
    !Array.isArray(input.labels) ||
    input.before.length > MAX_ITEMS ||
    input.after.length > MAX_ITEMS ||
    input.labels.length > MAX_ITEMS ||
    !validId(input.rule)
  )
    throw new Error('invalid normalized input');

  // Validate provenance and the supplied rule map before assigning any evidence.
  mapAriaRuleEvidence(input.provenance, input.mappings, []);
  const validateSnapshots = (items: readonly AriaRangeValueSnapshot[]) => {
    const seen = new Set<string>();
    for (const item of items) {
      if (
        !item ||
        !validId(item.documentId) ||
        !validId(item.widgetId) ||
        !validId(item.role) ||
        typeof item.locale !== 'string' ||
        !LOCALE.test(item.locale) ||
        !validId(item.scale) ||
        numericKey(item.value) === null ||
        (item.valueText !== undefined &&
          (typeof item.valueText !== 'string' || item.valueText.length > 4096)) ||
        !item.location ||
        seen.has(widgetKey(item))
      )
        throw new Error('invalid normalized input');
      seen.add(widgetKey(item));
    }
  };
  validateSnapshots(input.before);
  validateSnapshots(input.after);

  const labelByKey = new Map<string, string>();
  for (const entry of input.labels) {
    if (
      !entry ||
      !validId(entry.widgetId) ||
      !validId(entry.role) ||
      !LOCALE.test(entry.locale) ||
      !validId(entry.scale) ||
      numericKey(entry.value) === null ||
      typeof entry.label !== 'string' ||
      entry.label.length === 0 ||
      entry.label.length > 4096 ||
      hasControlCharacter(entry.label)
    )
      throw new Error('invalid normalized input');
    const key = contractKey(entry);
    if (labelByKey.has(key)) throw new Error('invalid normalized input');
    labelByKey.set(key, entry.label);
  }

  const beforeByWidget = new Map(input.before.map((item) => [widgetKey(item), item]));
  const candidates: Array<{
    previous: AriaRangeValueSnapshot;
    current: AriaRangeValueSnapshot;
    expected: string;
  }> = [];
  let inconclusive = 0;
  for (const current of input.after) {
    const previous = beforeByWidget.get(widgetKey(current));
    if (
      !previous ||
      previous.role !== current.role ||
      previous.locale !== current.locale ||
      previous.scale !== current.scale
    )
      continue;
    const previousValue = numericKey(previous.value)!;
    const currentValue = numericKey(current.value)!;
    if (previousValue === currentValue || current.valueText === undefined) continue;
    const previousLabel = labelByKey.get(contractKey({ ...previous, value: previousValue }));
    const expected = labelByKey.get(contractKey({ ...current, value: currentValue }));
    if (previousLabel === undefined || expected === undefined) {
      inconclusive++;
      continue;
    }
    // A finding requires a previously correct label and an unambiguously incorrect new label.
    if (previous.valueText === previousLabel && current.valueText !== expected)
      candidates.push({ previous, current, expected });
  }

  const mapped = mapAriaRuleEvidence(
    input.provenance,
    input.mappings,
    candidates.map(({ current }) => ({
      rule: input.rule,
      location: current.location,
    })),
  );
  const diagnostics = candidates.flatMap(({ previous, current, expected }, index) => {
    const evidence = mapped.diagnostics[index]!;
    if (evidence.mapping !== 'mapped') return [];
    return [
      {
        rule: input.rule,
        location: evidence.location,
        documentId: current.documentId,
        widgetId: current.widgetId,
        role: current.role,
        locale: current.locale,
        scale: current.scale,
        previousValue: previous.value,
        value: current.value,
        actualText: current.valueText!,
        expectedText: expected,
        mapping: 'mapped' as const,
        ...(evidence.findingType ? { findingType: evidence.findingType } : {}),
        wcag: evidence.wcag,
        evidenceLevel: 'static_tool' as const,
        evidence: { source: 'static_tool' as const, tier: 0 as const },
      },
    ];
  });
  return {
    validatorVersion: '1.0.0',
    mappingVersion: mapped.mappingVersion,
    diagnostics,
    inconclusive,
  };
}
