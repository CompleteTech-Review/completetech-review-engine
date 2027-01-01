import { repositoryRelativePath } from './changed-lines.js';

/** Bounded comparison of caller-normalized ARIA shortcut evidence. */
export const ARIA_KEYSHORTCUTS_PARITY_VERSION = '1.0.0';
const LIMIT = 1000;
const MODIFIERS = ['Control', 'Alt', 'Shift', 'Meta'] as const;
const modifierOrder = new Map<string, number>(
  MODIFIERS.map((modifier, index) => [modifier, index]),
);

export interface AriaKeyshortcutsParityLocation {
  readonly path: string;
  readonly line: number;
  readonly column?: number;
}

export interface AriaKeyshortcutsParityControl {
  readonly documentId: string;
  readonly controlId: string;
  readonly declarations: readonly {
    readonly chord: string;
    readonly location: AriaKeyshortcutsParityLocation;
  }[];
  /** Chords resolved by the caller as active explicit bindings. */
  readonly bindings: readonly string[];
  readonly bindingsComplete: boolean;
  readonly dynamicHandler: boolean;
}

export interface AriaKeyshortcutsParitySnapshot {
  readonly complete: boolean;
  readonly controls: readonly AriaKeyshortcutsParityControl[];
}

export interface AriaKeyshortcutsParityResult {
  readonly status: 'complete' | 'inconclusive';
  readonly findings: readonly {
    readonly code: 'declared-shortcut-unbound';
    readonly documentId: string;
    readonly controlId: string;
    readonly chord: string;
    readonly location: AriaKeyshortcutsParityLocation;
    readonly evidenceLevel: 'static_tool';
    readonly evidence: { readonly source: 'static_tool'; readonly tier: 0 };
  }[];
  readonly inconclusiveControls: number;
  readonly evidenceCeiling: 'static_tool';
}

function invalid(): never {
  throw new Error('invalid normalized input');
}

const identifier = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= 256;

function locationIsValid(value: unknown): value is AriaKeyshortcutsParityLocation {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const location = value as AriaKeyshortcutsParityLocation;
  if (
    typeof location.path !== 'string' ||
    !Number.isSafeInteger(location.line) ||
    location.line < 1 ||
    (location.column !== undefined &&
      (!Number.isSafeInteger(location.column) || location.column < 1))
  )
    return false;
  try {
    repositoryRelativePath(location.path, 'invalid_input');
    return true;
  } catch {
    return false;
  }
}

/** Normalize known modifier order without interpreting platform-specific key aliases. */
function normalizeChord(chord: string): string | undefined {
  if (chord.length === 0 || chord.length > 128) return undefined;
  const parts = chord.split('+');
  if (parts.some((part) => part.length === 0 || !/^[A-Za-z0-9_-]+$/.test(part))) return undefined;
  const key = parts.at(-1)!;
  const modifiers = parts.slice(0, -1);
  if (modifiers.some((modifier) => !modifierOrder.has(modifier))) return undefined;
  if (new Set(modifiers).size !== modifiers.length) return undefined;
  const ordered = [...modifiers].sort((a, b) => modifierOrder.get(a)! - modifierOrder.get(b)!);
  return [...ordered, key].join('+');
}

function compareLocations(
  left: AriaKeyshortcutsParityLocation,
  right: AriaKeyshortcutsParityLocation,
): number {
  return (
    left.path.localeCompare(right.path) ||
    left.line - right.line ||
    (left.column ?? 0) - (right.column ?? 0)
  );
}

function validateSnapshot(snapshot: AriaKeyshortcutsParitySnapshot): void {
  if (
    !snapshot ||
    typeof snapshot.complete !== 'boolean' ||
    !Array.isArray(snapshot.controls) ||
    snapshot.controls.length > LIMIT
  )
    invalid();
  const identities = new Set<string>();
  for (const control of snapshot.controls) {
    if (
      !control ||
      !identifier(control.documentId) ||
      !identifier(control.controlId) ||
      !Array.isArray(control.declarations) ||
      control.declarations.length > LIMIT ||
      !Array.isArray(control.bindings) ||
      control.bindings.length > LIMIT ||
      typeof control.bindingsComplete !== 'boolean' ||
      typeof control.dynamicHandler !== 'boolean'
    )
      invalid();
    const identity = JSON.stringify([control.documentId, control.controlId]);
    if (identities.has(identity)) invalid();
    identities.add(identity);
    for (const declaration of control.declarations) {
      if (
        !declaration ||
        typeof declaration.chord !== 'string' ||
        declaration.chord.length === 0 ||
        declaration.chord.length > 128 ||
        !locationIsValid(declaration.location)
      )
        invalid();
    }
    if (
      control.bindings.some(
        (binding: unknown) => typeof binding !== 'string' || binding.length > 128,
      )
    )
      invalid();
  }
}

/** Compare complete normalized snapshots; callers resolve controls and active bindings. */
export function compareAriaKeyshortcutsParity(
  before: AriaKeyshortcutsParitySnapshot,
  after: AriaKeyshortcutsParitySnapshot,
): AriaKeyshortcutsParityResult {
  validateSnapshot(before);
  validateSnapshot(after);
  if (!before.complete || !after.complete) {
    return {
      status: 'inconclusive',
      findings: [],
      inconclusiveControls: 0,
      evidenceCeiling: 'static_tool',
    };
  }

  const oldControls = new Map(
    before.controls.map((control) => [
      JSON.stringify([control.documentId, control.controlId]),
      control,
    ]),
  );
  const findings: AriaKeyshortcutsParityResult['findings'][number][] = [];
  let inconclusiveControls = 0;
  for (const current of after.controls) {
    const previous = oldControls.get(JSON.stringify([current.documentId, current.controlId]));
    if (!previous) continue;
    const oldDeclared = new Set(
      previous.declarations.map(({ chord }) => normalizeChord(chord)).filter(Boolean),
    );
    const oldBound = new Set(previous.bindings.map(normalizeChord).filter(Boolean));
    const currentDeclared = new Map<string, AriaKeyshortcutsParityLocation>();
    for (const declaration of current.declarations) {
      const normalized = normalizeChord(declaration.chord);
      if (!normalized) continue;
      const priorLocation = currentDeclared.get(normalized);
      if (!priorLocation || compareLocations(declaration.location, priorLocation) < 0)
        currentDeclared.set(normalized, declaration.location);
    }
    const retainedEstablished = [...currentDeclared.keys()].filter(
      (chord) => oldDeclared.has(chord) && oldBound.has(chord),
    );
    if (retainedEstablished.length === 0) continue;
    if (
      previous.dynamicHandler ||
      current.dynamicHandler ||
      !previous.bindingsComplete ||
      !current.bindingsComplete
    ) {
      inconclusiveControls++;
      continue;
    }
    const currentBound = new Set(current.bindings.map(normalizeChord).filter(Boolean));
    for (const chord of retainedEstablished) {
      if (currentBound.has(chord)) continue;
      findings.push({
        code: 'declared-shortcut-unbound',
        documentId: current.documentId,
        controlId: current.controlId,
        chord,
        location: currentDeclared.get(chord)!,
        evidenceLevel: 'static_tool',
        evidence: { source: 'static_tool', tier: 0 },
      });
    }
  }
  findings.sort(
    (a, b) =>
      a.documentId.localeCompare(b.documentId) ||
      a.controlId.localeCompare(b.controlId) ||
      a.chord.localeCompare(b.chord) ||
      compareLocations(a.location, b.location),
  );
  return {
    status: inconclusiveControls > 0 ? 'inconclusive' : 'complete',
    findings,
    inconclusiveControls,
    evidenceCeiling: 'static_tool',
  };
}
