import { repositoryRelativePath } from './changed-lines.js';

export const ARIA_MODAL_BACKGROUND_FOCUS_VERSION = '1.0.0';
const MAX_ELEMENTS = 1000;
const MAX_WCAG = 10;
const IDENTIFIER = /^[A-Za-z0-9_@][A-Za-z0-9_@./:-]{0,127}$/u;
const VERSION = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,127}$/u;
const WCAG_CRITERION = /^[1-4]\.[1-9][0-9]*\.[1-9][0-9]*$/u;

export type AriaModalFocusability = 'focusable' | 'not_focusable' | 'unknown';

export type AriaModalBackgroundFocusStatus =
  'complete' | 'no_active_modal' | 'incomplete' | 'inconclusive';

export type AriaModalBackgroundFocusReason =
  | 'none'
  | 'no_active_modal'
  | 'incomplete_containment'
  | 'ambiguous_active_modal'
  | 'incomplete_focus_observations';

export interface AriaModalFocusLocation {
  readonly path: string;
  readonly line: number;
  readonly column?: number;
}

/** One caller-normalized element in a single-document inventory. */
export interface AriaModalFocusElement {
  readonly id: string;
  readonly parentId: string | null;
  readonly role?: string;
  readonly ariaModal?: boolean;
  readonly active?: boolean;
  readonly focusability: AriaModalFocusability;
  readonly location: AriaModalFocusLocation;
}

export interface AriaModalBackgroundFocusInput {
  readonly documentId: string;
  /** Optional explicit active modal element identity; null means no active modal asserted. */
  readonly activeModalId?: string | null;
  readonly containmentComplete: boolean;
  readonly mapping: {
    readonly version: string;
    readonly wcag: readonly string[];
  };
  readonly elements: readonly AriaModalFocusElement[];
}

export interface AriaModalBackgroundFocusDiagnostic {
  readonly code: 'external_tab_stop_while_modal_active';
  readonly modalId: string;
  readonly modalLocation: AriaModalFocusLocation;
  readonly controlId: string;
  readonly controlLocation: AriaModalFocusLocation;
  readonly wcag: readonly string[];
  readonly mappingVersion: string;
  readonly evidenceLevel: 'static_tool';
  readonly evidence: { readonly source: 'static_tool'; readonly tier: 0 };
}

export interface AriaModalBackgroundFocusResult {
  readonly validatorVersion: typeof ARIA_MODAL_BACKGROUND_FOCUS_VERSION;
  readonly documentId: string;
  readonly status: AriaModalBackgroundFocusStatus;
  readonly reason: AriaModalBackgroundFocusReason;
  readonly activeModalId: string | null;
  readonly activeModalLocation: AriaModalFocusLocation | null;
  readonly mappingVersion: string;
  readonly diagnostics: readonly AriaModalBackgroundFocusDiagnostic[];
  readonly incompleteObservations: number;
  readonly evidenceCeiling: 'static_tool';
}

function invalid(): never {
  throw new Error('invalid normalized input');
}

function validIdentifier(value: unknown): value is string {
  return typeof value === 'string' && IDENTIFIER.test(value);
}

function validVersion(value: unknown): value is string {
  return typeof value === 'string' && VERSION.test(value);
}

function positive(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

function normalizeLocation(value: unknown): AriaModalFocusLocation {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid();
  const loc = value as AriaModalFocusLocation;
  if (
    typeof loc.path !== 'string' ||
    loc.path.length > 512 ||
    !positive(loc.line) ||
    (loc.column !== undefined && !positive(loc.column))
  )
    invalid();
  let path: string;
  try {
    path = repositoryRelativePath(loc.path, 'invalid_input');
  } catch {
    invalid();
  }
  return {
    path,
    line: loc.line,
    ...(loc.column === undefined ? {} : { column: loc.column }),
  };
}

function validateWcagMapping(mapping: unknown): {
  readonly version: string;
  readonly wcag: readonly string[];
} {
  if (!mapping || typeof mapping !== 'object' || Array.isArray(mapping)) invalid();
  const candidate = mapping as AriaModalBackgroundFocusInput['mapping'];
  if (
    !validVersion(candidate.version) ||
    !Array.isArray(candidate.wcag) ||
    candidate.wcag.length < 1 ||
    candidate.wcag.length > MAX_WCAG
  )
    invalid();

  const seen = new Set<string>();
  const wcag: string[] = [];
  for (let i = 0; i < candidate.wcag.length; i++) {
    if (!Object.hasOwn(candidate.wcag, i)) invalid();
    const criterion = candidate.wcag[i];
    if (
      typeof criterion !== 'string' ||
      criterion.length > 32 ||
      !WCAG_CRITERION.test(criterion) ||
      seen.has(criterion)
    )
      invalid();
    seen.add(criterion);
    wcag.push(criterion);
  }
  return { version: candidate.version, wcag };
}

function ensureAcyclic(elementsById: Map<string, AriaModalFocusElement>): void {
  // 0 = unvisited, 1 = visiting, 2 = verified acyclic
  const state = new Map<string, 1 | 2>();
  for (const id of elementsById.keys()) {
    if (state.get(id) === 2) continue;
    const trail: string[] = [];
    let current: string | null = id;
    while (current !== null) {
      const currentState = state.get(current);
      if (currentState === 2) break;
      if (currentState === 1) invalid();
      const node = elementsById.get(current);
      if (!node) invalid();
      state.set(current, 1);
      trail.push(current);
      current = node.parentId;
    }
    for (const visitedId of trail) state.set(visitedId, 2);
  }
}

function isWithinModal(
  element: AriaModalFocusElement,
  modalId: string,
  elementsById: Map<string, AriaModalFocusElement>,
): boolean {
  let current: AriaModalFocusElement | undefined = element;
  while (current !== undefined) {
    if (current.id === modalId) return true;
    current = current.parentId === null ? undefined : elementsById.get(current.parentId);
  }
  return false;
}

/**
 * Checks whether caller-established focusable controls remain in the reported tab sequence
 * outside an active modal dialog in a normalized single-document inventory.
 *
 * This offline comparator does not inspect a live DOM, simulate browser focus trapping,
 * infer focusability from `aria-modal` alone, run a browser or assistive technology test,
 * or infer WCAG mappings. Evidence is capped at Tier 0 `static_tool`.
 */
export function evaluateAriaModalBackgroundFocus(
  input: AriaModalBackgroundFocusInput,
): AriaModalBackgroundFocusResult {
  if (
    !input ||
    typeof input !== 'object' ||
    Array.isArray(input) ||
    !validIdentifier(input.documentId) ||
    !(
      input.activeModalId === undefined ||
      input.activeModalId === null ||
      validIdentifier(input.activeModalId)
    ) ||
    typeof input.containmentComplete !== 'boolean' ||
    !Array.isArray(input.elements) ||
    input.elements.length > MAX_ELEMENTS
  )
    invalid();

  const mapping = validateWcagMapping(input.mapping);
  const elementsById = new Map<string, AriaModalFocusElement>();
  const activeFlaggedIds: string[] = [];

  for (let i = 0; i < input.elements.length; i++) {
    if (!Object.hasOwn(input.elements, i)) invalid();
    const raw = input.elements[i];
    if (
      !raw ||
      typeof raw !== 'object' ||
      Array.isArray(raw) ||
      !validIdentifier(raw.id) ||
      !(raw.parentId === null || validIdentifier(raw.parentId)) ||
      (raw.role !== undefined && !validIdentifier(raw.role)) ||
      (raw.ariaModal !== undefined && typeof raw.ariaModal !== 'boolean') ||
      (raw.active !== undefined && typeof raw.active !== 'boolean') ||
      (raw.focusability !== 'focusable' &&
        raw.focusability !== 'not_focusable' &&
        raw.focusability !== 'unknown')
    )
      invalid();
    if (elementsById.has(raw.id)) invalid();

    const normalized: AriaModalFocusElement = {
      id: raw.id,
      parentId: raw.parentId,
      ...(raw.role === undefined ? {} : { role: raw.role }),
      ...(raw.ariaModal === undefined ? {} : { ariaModal: raw.ariaModal }),
      ...(raw.active === undefined ? {} : { active: raw.active }),
      focusability: raw.focusability,
      location: normalizeLocation(raw.location),
    };
    elementsById.set(normalized.id, normalized);
    if (normalized.active === true) activeFlaggedIds.push(normalized.id);
  }

  for (const element of elementsById.values()) {
    if (element.parentId !== null && !elementsById.has(element.parentId)) invalid();
  }
  ensureAcyclic(elementsById);

  const explicitModalId = input.activeModalId ?? null;
  if (explicitModalId !== null) {
    const explicitModal = elementsById.get(explicitModalId);
    if (!explicitModal || explicitModal.active === false) invalid();
  }

  const candidateActiveIds = new Set<string>(activeFlaggedIds);
  if (explicitModalId !== null) candidateActiveIds.add(explicitModalId);

  const baseResult = {
    validatorVersion: ARIA_MODAL_BACKGROUND_FOCUS_VERSION,
    documentId: input.documentId,
    mappingVersion: mapping.version,
    evidenceCeiling: 'static_tool',
  } as const;

  if (candidateActiveIds.size > 1) {
    return {
      ...baseResult,
      status: 'inconclusive',
      reason: 'ambiguous_active_modal',
      activeModalId: null,
      activeModalLocation: null,
      diagnostics: [],
      incompleteObservations: 0,
    };
  }

  const [resolvedModalId] = candidateActiveIds;
  if (resolvedModalId === undefined) {
    return {
      ...baseResult,
      status: 'no_active_modal',
      reason: 'no_active_modal',
      activeModalId: null,
      activeModalLocation: null,
      diagnostics: [],
      incompleteObservations: 0,
    };
  }

  const activeModal = elementsById.get(resolvedModalId)!;
  if (!input.containmentComplete) {
    return {
      ...baseResult,
      status: 'inconclusive',
      reason: 'incomplete_containment',
      activeModalId: activeModal.id,
      activeModalLocation: { ...activeModal.location },
      diagnostics: [],
      incompleteObservations: 0,
    };
  }

  const diagnostics: AriaModalBackgroundFocusDiagnostic[] = [];
  let incompleteObservations = 0;

  for (const element of elementsById.values()) {
    if (isWithinModal(element, activeModal.id, elementsById)) continue;
    if (element.focusability === 'unknown') {
      incompleteObservations++;
      continue;
    }
    if (element.focusability === 'focusable') {
      diagnostics.push({
        code: 'external_tab_stop_while_modal_active',
        modalId: activeModal.id,
        modalLocation: { ...activeModal.location },
        controlId: element.id,
        controlLocation: { ...element.location },
        wcag: [...mapping.wcag],
        mappingVersion: mapping.version,
        evidenceLevel: 'static_tool',
        evidence: { source: 'static_tool', tier: 0 },
      });
    }
  }

  diagnostics.sort((left, right) => {
    const a = JSON.stringify([
      left.controlLocation.path,
      left.controlLocation.line,
      left.controlLocation.column ?? 0,
      left.controlId,
    ]);
    const b = JSON.stringify([
      right.controlLocation.path,
      right.controlLocation.line,
      right.controlLocation.column ?? 0,
      right.controlId,
    ]);
    return a < b ? -1 : a > b ? 1 : 0;
  });

  return {
    ...baseResult,
    status: incompleteObservations === 0 ? 'complete' : 'incomplete',
    reason: incompleteObservations === 0 ? 'none' : 'incomplete_focus_observations',
    activeModalId: activeModal.id,
    activeModalLocation: { ...activeModal.location },
    diagnostics,
    incompleteObservations,
  };
}
