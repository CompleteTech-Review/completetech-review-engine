/** Detect a retained spinbutton accessibility value from bounded normalized snapshots. */
export const ARIA_SPINBUTTON_VALUE_LOSS_VERSION = '1.0.0';
const LIMIT = 1000;
const MAX_DECIMAL_LENGTH = 128;

export type AriaSpinbuttonValueObservation =
  | { readonly kind: 'decimal'; readonly value: string }
  | { readonly kind: 'dynamic' }
  | { readonly kind: 'partial' }
  | { readonly kind: 'formatted' }
  | { readonly kind: 'unresolved' };

export interface AriaSpinbuttonLocation {
  readonly path: string;
  readonly line: number;
  readonly column?: number;
}

export interface AriaSpinbuttonControlObservation {
  readonly id: string;
  readonly treeScope: string;
  readonly editable: boolean;
  readonly inputValue: AriaSpinbuttonValueObservation;
  readonly accessibilityValue: AriaSpinbuttonValueObservation;
  readonly location: AriaSpinbuttonLocation;
}

export interface AriaSpinbuttonSnapshot {
  readonly controls: readonly AriaSpinbuttonControlObservation[];
}

export interface AriaSpinbuttonValueLossInput {
  readonly mappingVersion: string;
  readonly before: AriaSpinbuttonSnapshot;
  readonly after: AriaSpinbuttonSnapshot;
}

export interface AriaSpinbuttonValueLossDiagnostic {
  readonly code: 'retained_accessibility_value';
  readonly id: string;
  readonly treeScope: string;
  readonly location: AriaSpinbuttonLocation;
  readonly evidenceLevel: 'static_tool';
  readonly evidence: { readonly source: 'static_tool'; readonly tier: 0 };
}

export interface AriaSpinbuttonValueLossResult {
  readonly status: 'complete' | 'incomplete';
  readonly mappingVersion: string;
  readonly diagnostics: readonly AriaSpinbuttonValueLossDiagnostic[];
  readonly incompleteControls: number;
  readonly evidenceCeiling: 'static_tool';
}

const validIdentifier = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value);
const validPath = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length > 0 &&
  value.length <= 512 &&
  !value.startsWith('/') &&
  !value.includes('\\') &&
  value.split('/').every((part) => part !== '' && part !== '.' && part !== '..');
const positive = (value: unknown): value is number =>
  Number.isSafeInteger(value) && (value as number) > 0;
const validVersion = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._+-]{0,127}$/.test(value);

function invalid(): never {
  throw new Error('invalid normalized input');
}

function decimal(value: string): { coefficient: bigint; scale: number } | undefined {
  if (value.length > MAX_DECIMAL_LENGTH || !/^-?\d+(?:\.\d+)?$/.test(value)) return undefined;
  const negative = value.startsWith('-');
  const unsigned = negative ? value.slice(1) : value;
  const [whole = '', fraction = ''] = unsigned.split('.');
  const coefficient = BigInt(`${negative ? '-' : ''}${whole}${fraction}`);
  return { coefficient, scale: fraction.length };
}

function equalDecimals(a: string, b: string): boolean {
  const left = decimal(a);
  const right = decimal(b);
  if (!left || !right) return false;
  const scale = Math.max(left.scale, right.scale);
  return (
    left.coefficient * 10n ** BigInt(scale - left.scale) ===
    right.coefficient * 10n ** BigInt(scale - right.scale)
  );
}

function validateObservation(value: AriaSpinbuttonValueObservation): void {
  if (!value || typeof value !== 'object') invalid();
  if (value.kind === 'decimal') {
    if (typeof value.value !== 'string' || !decimal(value.value)) invalid();
    return;
  }
  if (
    value.kind !== 'dynamic' &&
    value.kind !== 'partial' &&
    value.kind !== 'formatted' &&
    value.kind !== 'unresolved'
  )
    invalid();
}

function validateSnapshot(
  snapshot: AriaSpinbuttonSnapshot,
): Map<string, AriaSpinbuttonControlObservation> {
  if (!snapshot || !Array.isArray(snapshot.controls) || snapshot.controls.length > LIMIT) invalid();
  const controls = new Map<string, AriaSpinbuttonControlObservation>();
  for (const control of snapshot.controls) {
    const location = control?.location;
    if (
      !control ||
      !validIdentifier(control.id) ||
      !validIdentifier(control.treeScope) ||
      typeof control.editable !== 'boolean' ||
      !location ||
      !validPath(location.path) ||
      !positive(location.line) ||
      (location.column !== undefined && !positive(location.column))
    )
      invalid();
    validateObservation(control.inputValue);
    validateObservation(control.accessibilityValue);
    const key = `${control.treeScope}\u0000${control.id}`;
    if (controls.has(key)) invalid();
    controls.set(key, control);
  }
  return controls;
}

/** Compare explicit input and accessibility values from two normalized same-snapshot observations. */
export function evaluateAriaSpinbuttonValueLoss(
  input: AriaSpinbuttonValueLossInput,
): AriaSpinbuttonValueLossResult {
  if (!input || !validVersion(input.mappingVersion)) invalid();
  const before = validateSnapshot(input.before);
  const after = validateSnapshot(input.after);
  const diagnostics: AriaSpinbuttonValueLossDiagnostic[] = [];
  let incompleteControls = 0;

  for (const [key, current] of after) {
    if (!current.editable) continue;
    const previous = before.get(key);
    if (!previous || !previous.editable) {
      incompleteControls++;
      continue;
    }
    const values = [
      previous.inputValue,
      previous.accessibilityValue,
      current.inputValue,
      current.accessibilityValue,
    ];
    if (values.some((value) => value.kind !== 'decimal')) {
      incompleteControls++;
      continue;
    }
    const [oldInput, oldAccessibility, newInput, newAccessibility] = values as [
      Extract<AriaSpinbuttonValueObservation, { kind: 'decimal' }>,
      Extract<AriaSpinbuttonValueObservation, { kind: 'decimal' }>,
      Extract<AriaSpinbuttonValueObservation, { kind: 'decimal' }>,
      Extract<AriaSpinbuttonValueObservation, { kind: 'decimal' }>,
    ];
    if (!equalDecimals(oldInput.value, oldAccessibility.value)) continue;
    if (equalDecimals(oldInput.value, newInput.value)) continue;
    if (!equalDecimals(oldAccessibility.value, newAccessibility.value)) continue;
    diagnostics.push({
      code: 'retained_accessibility_value',
      id: current.id,
      treeScope: current.treeScope,
      location: { ...current.location },
      evidenceLevel: 'static_tool',
      evidence: { source: 'static_tool', tier: 0 },
    });
  }

  diagnostics.sort(
    (a, b) =>
      a.location.path.localeCompare(b.location.path) ||
      a.location.line - b.location.line ||
      (a.location.column ?? 0) - (b.location.column ?? 0) ||
      a.treeScope.localeCompare(b.treeScope) ||
      a.id.localeCompare(b.id),
  );
  return {
    status: incompleteControls === 0 ? 'complete' : 'incomplete',
    mappingVersion: input.mappingVersion,
    diagnostics,
    incompleteControls,
    evidenceCeiling: 'static_tool',
  };
}
