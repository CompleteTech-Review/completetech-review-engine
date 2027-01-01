import { mapAriaRuleEvidence } from './aria-rule-evidence.js';
import {
  indexChangedLines,
  matchChange,
  repositoryRelativePath,
  type ChangedFile,
} from './changed-lines.js';
import type {
  AriaExecutionProvenance,
  AriaLocation,
  AriaRuleMapping,
} from './aria-rule-evidence.js';
import type { AccessibleNameStatus } from './aria-accessible-name-coverage.js';

/** Internal offline comparator for group accessible name loss. */
export const ARIA_RADIOGROUP_NAME_LOSS_VERSION = '1.0.0';
export const ARIA_RADIOGROUP_NAME_LOSS_RULE = 'accessfirst/radiogroup-name-loss';
const MAX_ELEMENTS = 1000;
const ID = /^[A-Za-z0-9_@][A-Za-z0-9_@./:-]{0,127}$/u;
const STATUSES: readonly AccessibleNameStatus[] = [
  'missing',
  'resolved',
  'indeterminate',
  'unavailable',
  'unsupported',
];

export interface AriaRadiogroupTreeElement {
  readonly documentId: string;
  readonly treeScopeId: string;
  readonly stableId: string;
  readonly role: string | null;
  readonly nameStatus: AccessibleNameStatus;
  readonly location: AriaLocation;
  /** Present only for radio options; deliberately separate from the group's name. */
  readonly optionLabel?: string;
  /** Caller supplied owning group identity for a radio option. */
  readonly groupStableId?: string;
  /** Optional caller classification of the naming mechanism; never resolved here. */
  readonly nameSource?:
    'aria-label' | 'aria-labelledby' | 'native-label' | 'title' | 'other' | 'dynamic' | 'unknown';
}

export interface AriaRadiogroupTreeSnapshot {
  readonly snapshotId: string;
  /** Full normalized observation of the relevant document and tree scopes. */
  readonly complete: boolean;
  readonly elements: readonly AriaRadiogroupTreeElement[];
}

export interface AriaRadiogroupNameLossFinding {
  readonly rule: typeof ARIA_RADIOGROUP_NAME_LOSS_RULE;
  readonly documentId: string;
  readonly treeScopeId: string;
  readonly stableId: string;
  readonly baselineNameStatus: 'resolved';
  readonly currentNameStatus: 'missing';
  readonly optionNames: readonly string[];
  readonly baselineLocation: AriaLocation;
  readonly currentLocation: AriaLocation;
  readonly evidenceLevel: 'static_tool';
  readonly evidence: { readonly source: 'static_tool'; readonly tier: 0 };
}

export interface AriaRadiogroupNameLossResult {
  readonly validatorVersion: typeof ARIA_RADIOGROUP_NAME_LOSS_VERSION;
  readonly mappingVersion: string;
  readonly baselineSnapshotId: string;
  readonly currentSnapshotId: string;
  readonly findings: readonly AriaRadiogroupNameLossFinding[];
  readonly diagnostics: ReturnType<typeof mapAriaRuleEvidence>['diagnostics'];
  readonly retained: number;
  readonly inconclusive: number;
  readonly unchanged: number;
  readonly evidenceCeiling: 'static_tool';
}

function invalid(): never {
  throw new Error('invalid normalized input');
}
function validText(value: unknown, max = 512): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= max &&
    !hasControlCharacter(value)
  );
}
function hasControlCharacter(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code < 32 || code === 127) return true;
  }
  return false;
}
function key(
  element: Pick<AriaRadiogroupTreeElement, 'documentId' | 'treeScopeId' | 'stableId'>,
): string {
  return JSON.stringify([element.documentId, element.treeScopeId, element.stableId]);
}
function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
function nameIsUnknown(element: AriaRadiogroupTreeElement): boolean {
  return element.nameSource === 'dynamic' || element.nameSource === 'unknown';
}
function location(value: unknown): AriaLocation {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid();
  const loc = value as AriaLocation;
  if (
    typeof loc.path !== 'string' ||
    loc.path.length > 512 ||
    !Number.isSafeInteger(loc.line) ||
    loc.line < 1 ||
    (loc.column !== undefined && (!Number.isSafeInteger(loc.column) || loc.column < 1)) ||
    (loc.endLine !== undefined && (!Number.isSafeInteger(loc.endLine) || loc.endLine < loc.line)) ||
    (loc.endColumn !== undefined &&
      (!Number.isSafeInteger(loc.endColumn) || loc.endColumn < 1 || loc.endLine === undefined))
  )
    invalid();
  try {
    return {
      path: repositoryRelativePath(loc.path, 'invalid_input'),
      line: loc.line,
      ...(loc.column === undefined ? {} : { column: loc.column }),
      ...(loc.endLine === undefined ? {} : { endLine: loc.endLine }),
      ...(loc.endColumn === undefined ? {} : { endColumn: loc.endColumn }),
    };
  } catch {
    return invalid();
  }
}
function index(snapshot: AriaRadiogroupTreeSnapshot): {
  id: string;
  byKey: Map<string, AriaRadiogroupTreeElement>;
  elements: AriaRadiogroupTreeElement[];
} {
  if (
    !snapshot ||
    typeof snapshot !== 'object' ||
    !validText(snapshot.snapshotId, 128) ||
    !ID.test(snapshot.snapshotId) ||
    snapshot.complete !== true ||
    !Array.isArray(snapshot.elements) ||
    snapshot.elements.length > MAX_ELEMENTS
  )
    invalid();
  const byKey = new Map<string, AriaRadiogroupTreeElement>();
  const elements: AriaRadiogroupTreeElement[] = [];
  for (let i = 0; i < snapshot.elements.length; i++) {
    if (!Object.hasOwn(snapshot.elements, i)) invalid();
    const item = snapshot.elements[i];
    if (
      !item ||
      typeof item !== 'object' ||
      !ID.test(item.documentId) ||
      !ID.test(item.treeScopeId) ||
      !ID.test(item.stableId) ||
      !(item.role === null || validText(item.role, 128)) ||
      !STATUSES.includes(item.nameStatus) ||
      (item.optionLabel !== undefined && !validText(item.optionLabel)) ||
      (item.groupStableId !== undefined && !ID.test(item.groupStableId)) ||
      (item.nameSource !== undefined &&
        ![
          'aria-label',
          'aria-labelledby',
          'native-label',
          'title',
          'other',
          'dynamic',
          'unknown',
        ].includes(item.nameSource))
    )
      invalid();
    const normalized = { ...item, location: location(item.location) };
    const k = key(normalized);
    if (byKey.has(k)) invalid();
    byKey.set(k, normalized);
    elements.push(normalized);
  }
  return { id: snapshot.snapshotId, byKey, elements };
}

/** Compares complete caller-normalized trees. It resolves no names and runs no browser or AT. */
export function evaluateAriaRadiogroupNameLoss(
  provenance: AriaExecutionProvenance,
  mappings: { readonly version: string; readonly rules: readonly AriaRuleMapping[] },
  baselineSnapshot: AriaRadiogroupTreeSnapshot,
  currentSnapshot: AriaRadiogroupTreeSnapshot,
  changedFiles: readonly ChangedFile[],
): AriaRadiogroupNameLossResult {
  const before = index(baselineSnapshot);
  const after = index(currentSnapshot);
  if (!Array.isArray(changedFiles)) invalid();
  const changed = indexChangedLines(changedFiles);
  const findings: AriaRadiogroupNameLossFinding[] = [];
  let retained = 0,
    inconclusive = 0,
    unchanged = 0;
  for (const [identity, old] of before.byKey) {
    if (old.role !== 'radiogroup') continue;
    if (nameIsUnknown(old)) {
      inconclusive++;
      continue;
    }
    if (old.nameStatus !== 'resolved') {
      if (old.nameStatus !== 'missing') inconclusive++;
      continue;
    }
    const current = after.byKey.get(identity);
    if (!current || current.role !== 'radiogroup') continue;
    if (nameIsUnknown(current)) {
      inconclusive++;
      continue;
    }
    if (current.nameStatus === 'resolved') {
      retained++;
      continue;
    }
    if (current.nameStatus !== 'missing') {
      inconclusive++;
      continue;
    }
    const path = repositoryRelativePath(current.location.path, 'invalid_input');
    if (matchChange(changed, path, current.location.line) !== 'changed_line') {
      unchanged++;
      continue;
    }
    const optionNames = after.elements
      .filter(
        (entry) =>
          entry.role === 'radio' &&
          entry.documentId === current.documentId &&
          entry.treeScopeId === current.treeScopeId &&
          entry.groupStableId === current.stableId,
      )
      .map((entry) => entry.optionLabel)
      .filter((name): name is string => name !== undefined)
      .sort();
    findings.push({
      rule: ARIA_RADIOGROUP_NAME_LOSS_RULE,
      documentId: current.documentId,
      treeScopeId: current.treeScopeId,
      stableId: current.stableId,
      baselineNameStatus: 'resolved',
      currentNameStatus: 'missing',
      optionNames,
      baselineLocation: old.location,
      currentLocation: { ...current.location, path },
      evidenceLevel: 'static_tool',
      evidence: { source: 'static_tool', tier: 0 },
    });
  }
  findings.sort(
    (a, b) =>
      compareText(key(a), key(b)) ||
      compareText(a.currentLocation.path, b.currentLocation.path) ||
      a.currentLocation.line - b.currentLocation.line,
  );
  const mapped = mapAriaRuleEvidence(
    provenance,
    mappings,
    findings.map((finding) => ({ rule: finding.rule, location: finding.currentLocation })),
  );
  return {
    validatorVersion: ARIA_RADIOGROUP_NAME_LOSS_VERSION,
    mappingVersion: mapped.mappingVersion,
    baselineSnapshotId: before.id,
    currentSnapshotId: after.id,
    findings,
    diagnostics: mapped.diagnostics,
    retained,
    inconclusive,
    unchanged,
    evidenceCeiling: 'static_tool',
  };
}
