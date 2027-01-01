/** Checks bounded caller-normalized listbox selection snapshots; it does not inspect a DOM. */
export const ARIA_LISTBOX_SELECTION_VERSION = '1.0.0';
const LIMIT = 1000;
const IDENTIFIER = /^[A-Za-z][A-Za-z0-9._:-]{0,127}$/u;

export interface AriaListboxSelectionInput {
  readonly listboxes: readonly {
    readonly id: string;
    readonly treeScope: string;
    readonly multiselect: boolean | 'unknown';
    readonly complete: boolean;
    readonly dynamic: boolean;
    /** Focus is an independent observation and never implies selection. */
    readonly focusedOptionId: string | null;
    /** Active descendant is an independent observation and never implies selection. */
    readonly activeDescendantOptionId: string | null;
  }[];
  readonly options: readonly {
    readonly id: string;
    /** Effective owner after optgroup/listbox ownership resolution; null means unresolved. */
    readonly ownerId: string | null;
    readonly treeScope: string;
    readonly selected: boolean | 'unknown' | 'dynamic';
    readonly location: { readonly path: string; readonly line: number; readonly column?: number };
  }[];
}

export interface AriaListboxSelectionDiagnostic {
  readonly code: 'multiple_selected_options';
  readonly ownerId: string;
  readonly treeScope: string;
  readonly locations: readonly {
    readonly path: string;
    readonly line: number;
    readonly column?: number;
  }[];
  readonly evidenceLevel: 'static_tool';
  readonly evidence: { readonly source: 'static_tool'; readonly tier: 0 };
}

export interface AriaListboxSelectionResult {
  readonly validatorVersion: typeof ARIA_LISTBOX_SELECTION_VERSION;
  readonly status: 'complete' | 'incomplete';
  readonly diagnostics: readonly AriaListboxSelectionDiagnostic[];
  readonly uncertainty: readonly {
    readonly reason:
      | 'ambiguous_ownership'
      | 'unresolved_selection'
      | 'unknown_multiselect'
      | 'incomplete_inventory'
      | 'dynamic_inventory'
      | 'conflicting_option_rows';
    readonly ownerId?: string;
    readonly treeScope?: string;
    readonly location?: { readonly path: string; readonly line: number; readonly column?: number };
  }[];
  readonly evidenceCeiling: 'static_tool';
}

const identifier = (value: unknown): value is string =>
  typeof value === 'string' && IDENTIFIER.test(value);
const positive = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
const path = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length > 0 &&
  value.length <= 512 &&
  !value.startsWith('/') &&
  !value.includes('\\') &&
  value.split('/').every((part) => part !== '' && part !== '.' && part !== '..');
const ownerKey = (scope: string, id: string) => JSON.stringify([scope, id]);
const optionKey = (scope: string, id: string) => JSON.stringify([scope, id]);

function invalid(): never {
  throw new Error('invalid normalized input');
}

/** Report only when two distinct, explicitly owned options are selected in one known single-select listbox. */
export function evaluateAriaListboxSelection(
  input: AriaListboxSelectionInput,
): AriaListboxSelectionResult {
  if (
    !input ||
    !Array.isArray(input.listboxes) ||
    input.listboxes.length > LIMIT ||
    !Array.isArray(input.options) ||
    input.options.length > LIMIT
  )
    invalid();
  const boxes = new Map<string, AriaListboxSelectionInput['listboxes'][number]>();
  for (const box of input.listboxes) {
    if (
      !box ||
      !identifier(box.id) ||
      !identifier(box.treeScope) ||
      !(typeof box.multiselect === 'boolean' || box.multiselect === 'unknown') ||
      typeof box.complete !== 'boolean' ||
      typeof box.dynamic !== 'boolean' ||
      !(box.focusedOptionId === null || identifier(box.focusedOptionId)) ||
      !(box.activeDescendantOptionId === null || identifier(box.activeDescendantOptionId))
    )
      invalid();
    const key = ownerKey(box.treeScope, box.id);
    if (boxes.has(key)) invalid();
    boxes.set(key, box);
  }

  const uncertainty: AriaListboxSelectionResult['uncertainty'][number][] = [];
  for (const box of boxes.values()) {
    if (!box.complete)
      uncertainty.push({
        reason: 'incomplete_inventory',
        ownerId: box.id,
        treeScope: box.treeScope,
      });
    if (box.dynamic)
      uncertainty.push({ reason: 'dynamic_inventory', ownerId: box.id, treeScope: box.treeScope });
    if (box.multiselect === 'unknown')
      uncertainty.push({
        reason: 'unknown_multiselect',
        ownerId: box.id,
        treeScope: box.treeScope,
      });
  }

  const uniqueOptions = new Map<string, AriaListboxSelectionInput['options'][number]>();
  const conflicting = new Set<string>();
  for (const option of input.options) {
    if (
      !option ||
      !identifier(option.id) ||
      !(option.ownerId === null || identifier(option.ownerId)) ||
      !identifier(option.treeScope) ||
      ![true, false, 'unknown', 'dynamic'].includes(option.selected) ||
      !option.location ||
      !path(option.location.path) ||
      !positive(option.location.line) ||
      (option.location.column !== undefined && !positive(option.location.column))
    )
      invalid();
    const key = optionKey(option.treeScope, option.id);
    const previous = uniqueOptions.get(key);
    if (!previous) uniqueOptions.set(key, option);
    else if (
      previous.ownerId !== option.ownerId ||
      previous.selected !== option.selected ||
      previous.location.path !== option.location.path ||
      previous.location.line !== option.location.line ||
      previous.location.column !== option.location.column
    )
      conflicting.add(key);
  }

  const selected = new Map<string, AriaListboxSelectionInput['options'][number][]>();
  for (const [key, option] of uniqueOptions) {
    const box =
      option.ownerId === null ? undefined : boxes.get(ownerKey(option.treeScope, option.ownerId));
    if (conflicting.has(key)) {
      uncertainty.push({
        reason: 'conflicting_option_rows',
        ...(option.ownerId ? { ownerId: option.ownerId } : {}),
        treeScope: option.treeScope,
        location: option.location,
      });
      continue;
    }
    if (!box) {
      uncertainty.push({
        reason: 'ambiguous_ownership',
        ...(option.ownerId ? { ownerId: option.ownerId } : {}),
        treeScope: option.treeScope,
        location: option.location,
      });
      continue;
    }
    if (box.multiselect === 'unknown' || !box.complete || box.dynamic) continue;
    if (option.selected === 'unknown' || option.selected === 'dynamic') {
      uncertainty.push({
        reason: 'unresolved_selection',
        ownerId: box.id,
        treeScope: box.treeScope,
        location: option.location,
      });
      continue;
    }
    if (option.selected && !box.multiselect) {
      const owner = ownerKey(box.treeScope, box.id);
      selected.set(owner, [...(selected.get(owner) ?? []), option]);
    }
  }

  const diagnostics: AriaListboxSelectionDiagnostic[] = [];
  for (const [key, options] of selected) {
    if (options.length < 2) continue;
    const box = boxes.get(key)!;
    diagnostics.push({
      code: 'multiple_selected_options',
      ownerId: box.id,
      treeScope: box.treeScope,
      locations: options
        .map(({ location }) => ({
          path: location.path,
          line: location.line,
          ...(location.column === undefined ? {} : { column: location.column }),
        }))
        .sort(
          (a, b) =>
            a.path.localeCompare(b.path) || a.line - b.line || (a.column ?? 0) - (b.column ?? 0),
        ),
      evidenceLevel: 'static_tool',
      evidence: { source: 'static_tool', tier: 0 },
    });
  }
  diagnostics.sort(
    (a, b) => a.treeScope.localeCompare(b.treeScope) || a.ownerId.localeCompare(b.ownerId),
  );
  uncertainty.sort(
    (a, b) =>
      (a.treeScope ?? '').localeCompare(b.treeScope ?? '') ||
      (a.ownerId ?? '').localeCompare(b.ownerId ?? '') ||
      (a.location?.line ?? 0) - (b.location?.line ?? 0) ||
      a.reason.localeCompare(b.reason),
  );
  return {
    validatorVersion: ARIA_LISTBOX_SELECTION_VERSION,
    status: uncertainty.length ? 'incomplete' : 'complete',
    diagnostics,
    uncertainty,
    evidenceCeiling: 'static_tool',
  };
}
