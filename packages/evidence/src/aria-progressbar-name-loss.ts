import { repositoryRelativePath } from './changed-lines.js';
import type { AccessibleNameStatus } from './aria-accessible-name-coverage.js';
import type { AriaLocation } from './aria-rule-evidence.js';

/** Internal AccessFirst static comparator for progressbar accessible name loss. */
export const ARIA_PROGRESSBAR_NAME_LOSS_VERSION = '1.0.0';
export const ARIA_PROGRESSBAR_NAME_LOSS_RULE = 'accessfirst/progressbar-name-loss';
export const ARIA_PROGRESSBAR_MAX_ELEMENTS = 1000;
export const ARIA_PROGRESSBAR_MAX_TARGETS = 64;

const IDENTIFIER = /^[A-Za-z0-9_@][A-Za-z0-9_@./:-]{0,127}$/u;
const VALID_NAME_STATUSES: readonly AccessibleNameStatus[] = [
  'missing',
  'resolved',
  'indeterminate',
  'unavailable',
  'unsupported',
];
const VALID_VISIBILITIES = ['exposed', 'hidden', 'unknown'] as const;
const VALID_ELEMENT_KINDS = ['aria', 'native-progress'] as const;
const VALID_TARGET_SOURCES = [
  'aria-label',
  'aria-labelledby',
  'native-label',
  'title',
  'other',
] as const;
const VALID_TARGET_STATUSES = ['present', 'missing', 'unresolved'] as const;

export type ProgressbarVisibility = (typeof VALID_VISIBILITIES)[number];
export type ProgressbarElementKind = (typeof VALID_ELEMENT_KINDS)[number];
export type ProgressbarNameTargetSource = (typeof VALID_TARGET_SOURCES)[number];
export type ProgressbarNameTargetStatus = (typeof VALID_TARGET_STATUSES)[number];
export type ProgressbarNameLossReason = 'missing_target' | 'unresolved_input' | 'missing_name';

export interface AriaProgressbarNameTarget {
  readonly source: ProgressbarNameTargetSource;
  readonly status: ProgressbarNameTargetStatus;
  readonly targetId?: string;
}

export interface AriaProgressbarSnapshotElement {
  /** Caller-supplied document boundary so identical element IDs across documents stay distinct. */
  readonly documentId: string;
  readonly elementId: string;
  readonly elementKind: ProgressbarElementKind;
  /** Resolved role from caller normalization; null means the role is unresolved. */
  readonly role: string | null;
  readonly visibility: ProgressbarVisibility;
  /** Uses the status vocabulary of aria-accessible-name-coverage without reusing its button rule. */
  readonly nameStatus: AccessibleNameStatus;
  /** Explicit flag indicating naming evidence was supplied (required for native <progress> inclusion). */
  readonly namingEvidenceSupplied: boolean;
  /** Optional label/reference evidence supporting multiple labels and missing-target distinction. */
  readonly nameTargets?: readonly AriaProgressbarNameTarget[];
  /** True for indeterminate progress indicators (e.g. without a numeric value). */
  readonly indeterminate?: boolean;
  /** Optional numeric/text value fields accepted from snapshots; never substituted for accessible name. */
  readonly value?: string | number;
  readonly valueText?: string;
  readonly location: AriaLocation;
}

export interface AriaProgressbarSnapshot {
  readonly snapshotId: string;
  readonly complete: boolean;
  readonly elements: readonly AriaProgressbarSnapshotElement[];
}

export interface AriaProgressbarNameLossFinding {
  readonly rule: typeof ARIA_PROGRESSBAR_NAME_LOSS_RULE;
  readonly documentId: string;
  readonly elementId: string;
  readonly elementKind: ProgressbarElementKind;
  readonly baselineNameStatus: 'resolved';
  readonly currentNameStatus: 'missing';
  readonly lossReason: ProgressbarNameLossReason;
  readonly missingTargetIds: readonly string[];
  readonly labelCount: number;
  readonly indeterminate: boolean;
  readonly baselineLocation: AriaLocation;
  readonly currentLocation: AriaLocation;
  readonly evidenceLevel: 'static_tool';
  readonly evidence: { readonly source: 'static_tool'; readonly tier: 0 };
}

export interface AriaProgressbarNameLossResult {
  readonly validatorVersion: typeof ARIA_PROGRESSBAR_NAME_LOSS_VERSION;
  readonly rule: typeof ARIA_PROGRESSBAR_NAME_LOSS_RULE;
  readonly baselineSnapshotId: string;
  readonly currentSnapshotId: string;
  readonly findings: readonly AriaProgressbarNameLossFinding[];
  readonly retained: number;
  readonly hidden: number;
  readonly removed: number;
  readonly roleChanged: number;
  readonly inconclusive: number;
  readonly evidenceClaims: {
    readonly conformance: false;
    readonly browserExecuted: false;
    readonly liveExecution: false;
  };
}

function hasControlCharacter(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code < 32 || code === 127) return true;
  }
  return false;
}

function validLabel(value: unknown, maxLength = 512): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= maxLength &&
    !hasControlCharacter(value)
  );
}

function validIdentifier(value: unknown): value is string {
  return typeof value === 'string' && IDENTIFIER.test(value);
}

function positive(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

function normalizeLocation(value: unknown): AriaLocation {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('invalid normalized input');
  const loc = value as AriaLocation;
  if (
    typeof loc.path !== 'string' ||
    loc.path.length > 512 ||
    !positive(loc.line) ||
    (loc.column !== undefined && !positive(loc.column)) ||
    (loc.endLine !== undefined && (!positive(loc.endLine) || loc.endLine < loc.line)) ||
    (loc.endColumn !== undefined &&
      (!positive(loc.endColumn) ||
        loc.endLine === undefined ||
        (loc.endLine === loc.line && loc.column !== undefined && loc.endColumn < loc.column)))
  )
    throw new Error('invalid normalized input');

  let path: string;
  try {
    path = repositoryRelativePath(loc.path, 'invalid_input');
  } catch {
    throw new Error('invalid normalized input');
  }

  return {
    path,
    line: loc.line,
    ...(loc.column === undefined ? {} : { column: loc.column }),
    ...(loc.endLine === undefined ? {} : { endLine: loc.endLine }),
    ...(loc.endColumn === undefined ? {} : { endColumn: loc.endColumn }),
  };
}

function normalizeTargets(value: unknown): readonly AriaProgressbarNameTarget[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length > ARIA_PROGRESSBAR_MAX_TARGETS)
    throw new Error('invalid normalized input');

  const normalized: AriaProgressbarNameTarget[] = [];
  for (let i = 0; i < value.length; i++) {
    if (!Object.hasOwn(value, i)) throw new Error('invalid normalized input');
    const target = value[i] as AriaProgressbarNameTarget;
    if (
      !target ||
      typeof target !== 'object' ||
      !VALID_TARGET_SOURCES.includes(target.source) ||
      !VALID_TARGET_STATUSES.includes(target.status) ||
      (target.targetId !== undefined && !validLabel(target.targetId))
    )
      throw new Error('invalid normalized input');
    normalized.push({
      source: target.source,
      status: target.status,
      ...(target.targetId === undefined ? {} : { targetId: target.targetId }),
    });
  }
  return normalized;
}

function elementKey(documentId: string, elementId: string): string {
  return JSON.stringify([documentId, elementId]);
}

function indexSnapshot(snapshot: AriaProgressbarSnapshot): {
  readonly snapshotId: string;
  readonly complete: boolean;
  readonly byIdentity: ReadonlyMap<string, AriaProgressbarSnapshotElement>;
} {
  if (
    !snapshot ||
    typeof snapshot !== 'object' ||
    !validIdentifier(snapshot.snapshotId) ||
    typeof snapshot.complete !== 'boolean' ||
    !Array.isArray(snapshot.elements) ||
    snapshot.elements.length > ARIA_PROGRESSBAR_MAX_ELEMENTS
  )
    throw new Error('invalid normalized input');

  const byIdentity = new Map<string, AriaProgressbarSnapshotElement>();
  for (let i = 0; i < snapshot.elements.length; i++) {
    if (!Object.hasOwn(snapshot.elements, i)) throw new Error('invalid normalized input');
    const entry = snapshot.elements[i];
    if (
      !entry ||
      typeof entry !== 'object' ||
      !validLabel(entry.documentId) ||
      !validLabel(entry.elementId) ||
      !VALID_ELEMENT_KINDS.includes(entry.elementKind) ||
      !(entry.role === null || validLabel(entry.role, 128)) ||
      !VALID_VISIBILITIES.includes(entry.visibility) ||
      !VALID_NAME_STATUSES.includes(entry.nameStatus) ||
      typeof entry.namingEvidenceSupplied !== 'boolean' ||
      (entry.indeterminate !== undefined && typeof entry.indeterminate !== 'boolean') ||
      (entry.value !== undefined &&
        !(
          (typeof entry.value === 'number' && Number.isFinite(entry.value)) ||
          (typeof entry.value === 'string' && entry.value.length <= 512)
        )) ||
      (entry.valueText !== undefined &&
        (typeof entry.valueText !== 'string' || entry.valueText.length > 512))
    )
      throw new Error('invalid normalized input');

    const key = elementKey(entry.documentId, entry.elementId);
    if (byIdentity.has(key)) throw new Error('invalid normalized input');

    const nameTargets = normalizeTargets(entry.nameTargets);
    const location = normalizeLocation(entry.location);
    byIdentity.set(key, {
      ...entry,
      location,
      ...(nameTargets === undefined ? {} : { nameTargets }),
    });
  }

  return { snapshotId: snapshot.snapshotId, complete: snapshot.complete, byIdentity };
}

function hasCompleteEvidence(element: AriaProgressbarSnapshotElement): boolean {
  return element.role !== null && element.namingEvidenceSupplied === true;
}

function classifyLossReason(
  targets: readonly AriaProgressbarNameTarget[] | undefined,
  currentComplete: boolean,
): {
  readonly lossReason: ProgressbarNameLossReason;
  readonly missingTargetIds: readonly string[];
} {
  if (!targets || targets.length === 0) {
    return { lossReason: 'missing_name', missingTargetIds: [] };
  }

  const missingIds = new Set<string>();
  let hasMissing = false;
  let hasUnresolved = false;

  for (const target of targets) {
    if (target.status === 'unresolved') {
      hasUnresolved = true;
    } else if (target.status === 'missing') {
      hasMissing = true;
      if (target.targetId !== undefined) missingIds.add(target.targetId);
    }
  }

  const missingTargetIds = [...missingIds].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

  if (hasUnresolved) {
    return { lossReason: 'unresolved_input', missingTargetIds };
  }
  if (hasMissing) {
    return {
      lossReason: currentComplete ? 'missing_target' : 'unresolved_input',
      missingTargetIds,
    };
  }
  return { lossReason: 'missing_name', missingTargetIds: [] };
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Compares two caller-normalized static snapshots to flag previously named, exposed
 * progressbars that no longer have an accessible name. Never substitutes numeric or
 * text progress values for a name, never runs a browser or checker, and makes no
 * conformance claim.
 */
export function evaluateAriaProgressbarNameLoss(
  baselineSnapshot: AriaProgressbarSnapshot,
  currentSnapshot: AriaProgressbarSnapshot,
): AriaProgressbarNameLossResult {
  const baseline = indexSnapshot(baselineSnapshot);
  const current = indexSnapshot(currentSnapshot);

  const findings: AriaProgressbarNameLossFinding[] = [];
  let retained = 0;
  let hidden = 0;
  let removed = 0;
  let roleChanged = 0;
  let inconclusive = 0;

  for (const [key, before] of baseline.byIdentity.entries()) {
    if (!hasCompleteEvidence(before)) {
      inconclusive++;
      continue;
    }
    if (before.role !== 'progressbar') continue;
    if (before.visibility === 'hidden') continue;
    if (before.visibility === 'unknown') {
      inconclusive++;
      continue;
    }
    if (before.nameStatus === 'missing') continue;
    if (before.nameStatus !== 'resolved') {
      inconclusive++;
      continue;
    }

    const after = current.byIdentity.get(key);
    if (!after) {
      if (current.complete) removed++;
      else inconclusive++;
      continue;
    }

    if (!hasCompleteEvidence(after)) {
      inconclusive++;
      continue;
    }
    if (after.role !== 'progressbar') {
      roleChanged++;
      continue;
    }
    if (after.visibility === 'hidden') {
      hidden++;
      continue;
    }
    if (after.visibility === 'unknown') {
      inconclusive++;
      continue;
    }
    if (after.nameStatus === 'resolved') {
      retained++;
      continue;
    }
    if (after.nameStatus !== 'missing') {
      inconclusive++;
      continue;
    }

    const { lossReason, missingTargetIds } = classifyLossReason(
      after.nameTargets,
      current.complete,
    );
    findings.push({
      rule: ARIA_PROGRESSBAR_NAME_LOSS_RULE,
      documentId: after.documentId,
      elementId: after.elementId,
      elementKind: after.elementKind,
      baselineNameStatus: 'resolved',
      currentNameStatus: 'missing',
      lossReason,
      missingTargetIds,
      labelCount: after.nameTargets?.length ?? 0,
      indeterminate: after.indeterminate === true,
      baselineLocation: before.location,
      currentLocation: after.location,
      evidenceLevel: 'static_tool',
      evidence: { source: 'static_tool', tier: 0 },
    });
  }

  findings.sort((left, right) => {
    const a = JSON.stringify([
      left.documentId,
      left.elementId,
      left.currentLocation.path,
      left.currentLocation.line,
      left.currentLocation.column ?? 0,
    ]);
    const b = JSON.stringify([
      right.documentId,
      right.elementId,
      right.currentLocation.path,
      right.currentLocation.line,
      right.currentLocation.column ?? 0,
    ]);
    return compareText(a, b);
  });

  return {
    validatorVersion: ARIA_PROGRESSBAR_NAME_LOSS_VERSION,
    rule: ARIA_PROGRESSBAR_NAME_LOSS_RULE,
    baselineSnapshotId: baseline.snapshotId,
    currentSnapshotId: current.snapshotId,
    findings,
    retained,
    hidden,
    removed,
    roleChanged,
    inconclusive,
    evidenceClaims: {
      conformance: false,
      browserExecuted: false,
      liveExecution: false,
    },
  };
}
