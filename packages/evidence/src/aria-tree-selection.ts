/** Static consistency checks for caller-normalized explicit ARIA tree ownership. */
export const ARIA_TREE_SELECTION_VERSION = '1.0.0';

const LIMIT = 1000;

export interface AriaTreeSelectionNode {
  readonly id: string;
  readonly role: 'tree' | 'treeitem' | 'group' | 'other';
  readonly owns: readonly string[];
  readonly selectionMode?: 'single' | 'multiple';
  readonly location: { readonly path: string; readonly line: number; readonly column?: number };
  readonly ownershipComplete: boolean;
  readonly selected?: boolean;
  readonly selectedObserved?: boolean;
  readonly dynamic?: boolean;
  /** Focus is retained as context only and never treated as selection. */
  readonly focused?: boolean;
}

export interface AriaTreeSelectionInput {
  readonly ruleVersion: string;
  readonly wcagMappingVersion: string;
  readonly nodes: readonly AriaTreeSelectionNode[];
}

export interface AriaTreeSelectionDiagnostic {
  readonly code:
    | 'multiple-selected'
    | 'ambiguous-ownership'
    | 'ownership-cycle'
    | 'incomplete-ownership'
    | 'missing-selected-state'
    | 'missing-selection-mode'
    | 'dynamic-subtree';
  readonly treeId: string;
  readonly locations: readonly {
    readonly path: string;
    readonly line: number;
    readonly column?: number;
  }[];
  readonly evidenceLevel: 'static_tool';
}

export interface AriaTreeSelectionResult {
  readonly status: 'complete' | 'incomplete';
  readonly validatorVersion: string;
  readonly ruleVersion: string;
  readonly wcagMappingVersion: string;
  readonly diagnostics: readonly AriaTreeSelectionDiagnostic[];
  readonly evidenceCeiling: 'static_tool';
}

const validVersion = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._+-]{0,127}$/.test(value);
const validId = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value);
const validPath = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length > 0 &&
  value.length <= 512 &&
  !value.startsWith('/') &&
  !value.includes('\\') &&
  value.split('/').every((part) => part !== '' && part !== '.' && part !== '..');
const positive = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function invalid(): never {
  throw new Error('invalid normalized input');
}

/** Evaluate explicit tree ownership and selected state observations without DOM access. */
export function evaluateAriaTreeSelection(input: AriaTreeSelectionInput): AriaTreeSelectionResult {
  if (
    !input ||
    !validVersion(input.ruleVersion) ||
    !validVersion(input.wcagMappingVersion) ||
    !Array.isArray(input.nodes) ||
    input.nodes.length > LIMIT
  )
    invalid();

  const nodes = new Map<string, AriaTreeSelectionNode>();
  let edgeCount = 0;
  for (const node of input.nodes) {
    const loc = node?.location;
    if (
      !node ||
      !validId(node.id) ||
      nodes.has(node.id) ||
      !['tree', 'treeitem', 'group', 'other'].includes(node.role) ||
      !Array.isArray(node.owns) ||
      node.owns.length > LIMIT ||
      (edgeCount += node.owns.length) > LIMIT ||
      node.owns.some((id: unknown) => !validId(id)) ||
      new Set(node.owns).size !== node.owns.length ||
      !loc ||
      !validPath(loc.path) ||
      !positive(loc.line) ||
      (loc.column !== undefined && !positive(loc.column)) ||
      typeof node.ownershipComplete !== 'boolean' ||
      (node.selected !== undefined && typeof node.selected !== 'boolean') ||
      (node.selectedObserved !== undefined && typeof node.selectedObserved !== 'boolean') ||
      (node.dynamic !== undefined && typeof node.dynamic !== 'boolean') ||
      (node.focused !== undefined && typeof node.focused !== 'boolean')
    )
      invalid();
    if (
      node.role !== 'treeitem' &&
      (node.selected !== undefined || node.selectedObserved !== undefined)
    )
      invalid();
    if (node.role !== 'tree' && node.selectionMode !== undefined) invalid();
    if (
      node.selectionMode !== undefined &&
      node.selectionMode !== 'single' &&
      node.selectionMode !== 'multiple'
    )
      invalid();
    nodes.set(node.id, node);
  }
  const owners = new Map<string, string[]>();
  const danglingOwners = new Set<string>();
  for (const parent of nodes.values()) {
    for (const childId of parent.owns) {
      if (!nodes.has(childId)) {
        danglingOwners.add(parent.id);
        continue;
      }
      owners.set(childId, [...(owners.get(childId) ?? []), parent.id]);
    }
  }
  const diagnostics: AriaTreeSelectionDiagnostic[] = [];
  const add = (
    code: AriaTreeSelectionDiagnostic['code'],
    treeId: string,
    listed: AriaTreeSelectionNode[],
  ) => {
    if (diagnostics.length >= LIMIT) throw new Error('resource limit');
    const locations = listed
      .map(({ location }) => location)
      .sort((a, b) => cmp(a.path, b.path) || a.line - b.line || (a.column ?? 0) - (b.column ?? 0));
    diagnostics.push({ code, treeId, locations, evidenceLevel: 'static_tool' });
  };

  const visiting = new Set<string>();
  const visited = new Set<string>();
  const cyclic = new Set<string>();
  const detectCycles = (id: string, stack: string[]): void => {
    if (visiting.has(id)) {
      for (const member of stack.slice(stack.indexOf(id))) cyclic.add(member);
      return;
    }
    if (visited.has(id)) return;
    visiting.add(id);
    for (const child of nodes.get(id)?.owns ?? [])
      if (nodes.has(child)) detectCycles(child, [...stack, child]);
    visiting.delete(id);
    visited.add(id);
  };
  for (const id of nodes.keys()) detectCycles(id, [id]);

  const trees = [...nodes.values()]
    .filter(({ role }) => role === 'tree')
    .sort((a, b) => cmp(a.id, b.id));
  for (const tree of trees) {
    const descendants = new Map<string, AriaTreeSelectionNode>();
    const stack = [tree.id];
    let ambiguous = false;
    let hasCycle = false;
    let incompleteOwnership = false;
    let dynamic = false;
    while (stack.length > 0) {
      const id = stack.pop()!;
      const current = nodes.get(id);
      if (!current) continue;
      if (id !== tree.id && current.role === 'tree') continue;
      if (descendants.has(id)) continue;
      descendants.set(id, current);
      if (current.dynamic) dynamic = true;
      if (!current.ownershipComplete || danglingOwners.has(current.id)) incompleteOwnership = true;
      if (cyclic.has(id)) hasCycle = true;
      if (id !== tree.id && (owners.get(id)?.length ?? 0) > 1) ambiguous = true;
      for (const child of current.owns) if (nodes.has(child)) stack.push(child);
    }
    const relevant = [...descendants.values()];
    if (ambiguous)
      add(
        'ambiguous-ownership',
        tree.id,
        relevant.filter((n) => (owners.get(n.id)?.length ?? 0) > 1),
      );
    if (hasCycle)
      add(
        'ownership-cycle',
        tree.id,
        relevant.filter((n) => cyclic.has(n.id)),
      );
    if (incompleteOwnership)
      add(
        'incomplete-ownership',
        tree.id,
        relevant.filter((n) => !n.ownershipComplete),
      );
    if (dynamic)
      add(
        'dynamic-subtree',
        tree.id,
        relevant.filter((n) => n.dynamic),
      );
    const items = relevant.filter(({ role }) => role === 'treeitem');
    const missing = items.filter(
      ({ selectedObserved, selected }) =>
        selectedObserved !== true || typeof selected !== 'boolean',
    );
    if (missing.length > 0) add('missing-selected-state', tree.id, missing);
    if (!tree.selectionMode) add('missing-selection-mode', tree.id, [tree]);
    if (
      tree.selectionMode === 'single' &&
      !ambiguous &&
      !hasCycle &&
      !incompleteOwnership &&
      !dynamic &&
      missing.length === 0
    ) {
      const selected = items.filter(({ selected }) => selected === true);
      if (selected.length > 1) add('multiple-selected', tree.id, selected);
    }
  }

  diagnostics.sort(
    (a, b) =>
      cmp(a.treeId, b.treeId) ||
      cmp(a.code, b.code) ||
      cmp(JSON.stringify(a.locations), JSON.stringify(b.locations)),
  );
  return {
    status: diagnostics.some(({ code }) => code !== 'multiple-selected')
      ? 'incomplete'
      : 'complete',
    validatorVersion: ARIA_TREE_SELECTION_VERSION,
    ruleVersion: input.ruleVersion,
    wcagMappingVersion: input.wcagMappingVersion,
    diagnostics,
    evidenceCeiling: 'static_tool',
  };
}
