/** Compare caller-normalized design token exports without deriving CSS names. */
export const DESIGN_TOKEN_NAME_COLLISIONS_VERSION = '1.0.0';

const MAX_DECLARATIONS = 20_000;
const MAX_LABEL_LENGTH = 1_024;
const MAX_TOTAL_CHARACTERS = 1_000_000;
const MAX_PAIR_WORK = 10_000;
const MAX_DIAGNOSTIC_LOCATIONS = 100_000;

export interface DesignTokenNameDeclaration {
  readonly theme: string;
  readonly scope: string;
  readonly key: string;
  /** Exact emitted CSS custom property name, including case and punctuation. */
  readonly emittedName: string;
  readonly file: string;
  readonly line: number;
}

export interface DesignTokenNameInventory {
  /** False means the supplied declaration list is not a complete export inventory. */
  readonly complete: boolean;
  readonly declarations: readonly DesignTokenNameDeclaration[];
}

export interface DesignTokenNameCollisionInput {
  readonly before: DesignTokenNameInventory;
  readonly after: DesignTokenNameInventory;
}

export interface DesignTokenNameCollisionDiagnostic {
  readonly theme: string;
  readonly scope: string;
  readonly emittedName: string;
  readonly key: string;
  readonly conflictsWith: string;
  readonly locations: readonly { readonly file: string; readonly line: number }[];
  readonly conflictsWithLocations: readonly { readonly file: string; readonly line: number }[];
}

const compareText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

function validateInventory(inventory: DesignTokenNameInventory, count: { value: number }): void {
  if (
    !inventory ||
    typeof inventory !== 'object' ||
    typeof inventory.complete !== 'boolean' ||
    !Array.isArray(inventory.declarations)
  )
    throw new Error('invalid normalized input');
  count.value += inventory.declarations.length;
  if (count.value > MAX_DECLARATIONS) throw new Error('invalid normalized input');
}

function validateLabel(value: unknown, budget: { characters: number }): asserts value is string {
  if (
    typeof value !== 'string' ||
    value.trim().length === 0 ||
    value.length > MAX_LABEL_LENGTH ||
    [...value].some((character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127)
  )
    throw new Error('invalid normalized input');
  budget.characters += value.length;
  if (budget.characters > MAX_TOTAL_CHARACTERS) throw new Error('invalid normalized input');
}

type Group = Map<string, Map<string, Set<string>>>;

function collect(inventory: DesignTokenNameInventory, budget: { characters: number }): Group {
  const groups: Group = new Map();
  for (const declaration of inventory.declarations) {
    if (!declaration || typeof declaration !== 'object')
      throw new Error('invalid normalized input');
    validateLabel(declaration.theme, budget);
    validateLabel(declaration.scope, budget);
    validateLabel(declaration.key, budget);
    validateLabel(declaration.emittedName, budget);
    validateLabel(declaration.file, budget);
    if (!Number.isSafeInteger(declaration.line) || declaration.line < 1)
      throw new Error('invalid normalized input');
    const groupId = JSON.stringify([declaration.theme, declaration.scope, declaration.emittedName]);
    const keys = groups.get(groupId) ?? new Map<string, Set<string>>();
    const locations = keys.get(declaration.key) ?? new Set<string>();
    locations.add(JSON.stringify([declaration.file, declaration.line]));
    keys.set(declaration.key, locations);
    groups.set(groupId, keys);
  }
  return groups;
}

function locations(values: Set<string> | undefined): { file: string; line: number }[] {
  return [...(values ?? [])]
    .map((value) => JSON.parse(value) as [string, number])
    .map(([file, line]) => ({ file, line }))
    .sort((a, b) => compareText(a.file, b.file) || a.line - b.line);
}

/** Report only newly introduced key pairs sharing an exact emitted name. */
export function compareDesignTokenNameCollisions(input: DesignTokenNameCollisionInput): {
  readonly comparatorVersion: string;
  readonly conclusive: boolean;
  readonly diagnostics: readonly DesignTokenNameCollisionDiagnostic[];
} {
  if (!input || typeof input !== 'object') throw new Error('invalid normalized input');
  const count = { value: 0 };
  validateInventory(input.before, count);
  validateInventory(input.after, count);
  const budget = { characters: 0 };
  const before = collect(input.before, budget);
  const after = collect(input.after, budget);
  if (!input.before.complete || !input.after.complete) {
    return {
      comparatorVersion: DESIGN_TOKEN_NAME_COLLISIONS_VERSION,
      conclusive: false,
      diagnostics: [],
    };
  }

  // Bound both pair iteration and duplicated location output before allocating it.
  let pairWork = 0;
  let locationWork = 0;
  for (const [groupId, afterKeys] of after) {
    const keys = [...afterKeys.keys()];
    pairWork += (keys.length * (keys.length - 1)) / 2;
    if (pairWork > MAX_PAIR_WORK)
      return {
        comparatorVersion: DESIGN_TOKEN_NAME_COLLISIONS_VERSION,
        conclusive: false,
        diagnostics: [],
      };
    const beforeKeys = before.get(groupId);
    for (let i = 0; i < keys.length; i++) {
      for (let j = i + 1; j < keys.length; j++) {
        const key = keys[i]!;
        const other = keys[j]!;
        if (beforeKeys?.has(key) && beforeKeys.has(other)) continue;
        locationWork += afterKeys.get(key)!.size + afterKeys.get(other)!.size;
        if (locationWork > MAX_DIAGNOSTIC_LOCATIONS)
          return {
            comparatorVersion: DESIGN_TOKEN_NAME_COLLISIONS_VERSION,
            conclusive: false,
            diagnostics: [],
          };
      }
    }
  }

  const diagnostics: DesignTokenNameCollisionDiagnostic[] = [];
  for (const [groupId, afterKeys] of after) {
    const beforeKeys = before.get(groupId) ?? new Map();
    const [theme, scope, emittedName] = JSON.parse(groupId) as [string, string, string];
    const keys = [...afterKeys.keys()].sort(compareText);
    for (let i = 0; i < keys.length; i++) {
      for (let j = i + 1; j < keys.length; j++) {
        const key = keys[i]!;
        const conflictsWith = keys[j]!;
        if (beforeKeys.has(key) && beforeKeys.has(conflictsWith)) continue;
        diagnostics.push({
          theme,
          scope,
          emittedName,
          key,
          conflictsWith,
          locations: locations(afterKeys.get(key)),
          conflictsWithLocations: locations(afterKeys.get(conflictsWith)),
        });
      }
    }
  }
  diagnostics.sort(
    (a, b) =>
      compareText(a.theme, b.theme) ||
      compareText(a.scope, b.scope) ||
      compareText(a.emittedName, b.emittedName) ||
      compareText(a.key, b.key) ||
      compareText(a.conflictsWith, b.conflictsWith),
  );
  return { comparatorVersion: DESIGN_TOKEN_NAME_COLLISIONS_VERSION, conclusive: true, diagnostics };
}
