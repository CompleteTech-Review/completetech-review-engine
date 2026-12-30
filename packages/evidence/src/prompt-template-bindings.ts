/** Offline comparison of normalized prompt variable declarations and input bindings. */
export const PROMPT_TEMPLATE_BINDINGS_VERSION = '1.0.0';

export interface PromptTemplateVariable {
  readonly templateId: string;
  readonly source: { readonly file: string; readonly line: number };
  readonly name: string;
  readonly required: boolean;
}

export interface PromptTemplateBindingInventory {
  readonly templateId: string;
  readonly source: { readonly file: string; readonly line: number };
  readonly names: readonly string[];
  readonly complete: boolean;
  readonly dynamic: boolean;
}

export interface PromptTemplateBindingsSnapshot {
  readonly declarations: readonly PromptTemplateVariable[];
  readonly bindings: readonly PromptTemplateBindingInventory[];
  readonly complete: boolean;
}

export type PromptTemplateBindingsDiagnostic =
  | { readonly code: 'inconclusive'; readonly evidenceLevel: 'model_inferred' }
  | {
      readonly code: 'new-required-variable-unbound' | 'binding-disappeared';
      readonly templateId: string;
      readonly file: string;
      readonly line: number;
      readonly variable: string;
      readonly evidenceLevel: 'model_inferred';
    };

export interface PromptTemplateBindingsResult {
  readonly validatorVersion: typeof PROMPT_TEMPLATE_BINDINGS_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly PromptTemplateBindingsDiagnostic[];
}

const MAX_DECLARATIONS = 10_000;
const MAX_BINDINGS = 2_000;
const MAX_NAMES_PER_INVENTORY = 10_000;
const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_.-]{0,127}$/;
const FILE = /^[A-Za-z0-9_./-]{1,256}$/;
const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const key = (templateId: string, file: string, line: number): string =>
  JSON.stringify([templateId, file, line]);

function inconclusive(): PromptTemplateBindingsResult {
  return {
    validatorVersion: PROMPT_TEMPLATE_BINDINGS_VERSION,
    status: 'inconclusive',
    evidenceLevel: 'model_inferred',
    diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
  };
}

function validate(snapshot: PromptTemplateBindingsSnapshot): {
  declarations: Map<string, Map<string, boolean>>;
  bindings: Map<string, Set<string>>;
} | null {
  if (!snapshot || typeof snapshot !== 'object' || typeof snapshot.complete !== 'boolean')
    return null;
  if (!Array.isArray(snapshot.declarations) || !Array.isArray(snapshot.bindings)) return null;
  if (snapshot.declarations.length > MAX_DECLARATIONS || snapshot.bindings.length > MAX_BINDINGS)
    return null;
  const declarations = new Map<string, Map<string, boolean>>();
  const bindings = new Map<string, Set<string>>();
  for (const declaration of snapshot.declarations) {
    if (
      !declaration ||
      typeof declaration !== 'object' ||
      typeof declaration.templateId !== 'string' ||
      !IDENTIFIER.test(declaration.templateId) ||
      !declaration.source ||
      typeof declaration.source !== 'object' ||
      typeof declaration.source.file !== 'string' ||
      !FILE.test(declaration.source.file) ||
      !Number.isSafeInteger(declaration.source.line) ||
      declaration.source.line < 1 ||
      typeof declaration.name !== 'string' ||
      !IDENTIFIER.test(declaration.name) ||
      typeof declaration.required !== 'boolean'
    )
      return null;
    const id = key(declaration.templateId, declaration.source.file, declaration.source.line);
    let variables = declarations.get(id);
    if (!variables) declarations.set(id, (variables = new Map()));
    if (variables.has(declaration.name)) return null;
    variables.set(declaration.name, declaration.required);
  }
  for (const inventory of snapshot.bindings) {
    if (
      !inventory ||
      typeof inventory !== 'object' ||
      typeof inventory.templateId !== 'string' ||
      !IDENTIFIER.test(inventory.templateId) ||
      !inventory.source ||
      typeof inventory.source !== 'object' ||
      typeof inventory.source.file !== 'string' ||
      !FILE.test(inventory.source.file) ||
      !Number.isSafeInteger(inventory.source.line) ||
      inventory.source.line < 1 ||
      !Array.isArray(inventory.names) ||
      typeof inventory.complete !== 'boolean' ||
      typeof inventory.dynamic !== 'boolean'
    )
      return null;
    if (inventory.names.length > MAX_NAMES_PER_INVENTORY) return null;
    if (!inventory.complete || inventory.dynamic) return null;
    const id = key(inventory.templateId, inventory.source.file, inventory.source.line);
    if (bindings.has(id)) return null;
    const names = new Set<string>();
    for (const name of inventory.names) {
      if (typeof name !== 'string' || !IDENTIFIER.test(name) || names.has(name)) return null;
      names.add(name);
    }
    bindings.set(id, names);
  }
  if (!snapshot.complete) return null;
  // Every declared template needs an independently supplied, complete inventory, including empty ones.
  for (const id of declarations.keys()) if (!bindings.has(id)) return null;
  return { declarations, bindings };
}

/** Compares declarations and independently supplied binding names; it never reads or executes prompt text. */
export function comparePromptTemplateBindings(
  before: PromptTemplateBindingsSnapshot,
  after: PromptTemplateBindingsSnapshot,
): PromptTemplateBindingsResult {
  const oldState = validate(before);
  const newState = validate(after);
  if (!oldState || !newState) return inconclusive();

  const diagnostics: PromptTemplateBindingsDiagnostic[] = [];
  const ids = [...new Set([...oldState.declarations.keys(), ...newState.declarations.keys()])].sort(
    compare,
  );
  for (const id of ids) {
    const parts = JSON.parse(id) as [string, string, number];
    const [templateId, file, line] = parts;
    const oldVars = oldState.declarations.get(id) ?? new Map<string, boolean>();
    const newVars = newState.declarations.get(id) ?? new Map<string, boolean>();
    const oldNames = oldState.bindings.get(id) ?? new Set<string>();
    const newNames = newState.bindings.get(id) ?? new Set<string>();
    for (const variable of [...newVars.keys()].sort(compare)) {
      const requiredNow = newVars.get(variable) === true;
      const wasRequired = oldVars.get(variable) === true;
      if (requiredNow && !wasRequired && !newNames.has(variable)) {
        diagnostics.push({
          code: 'new-required-variable-unbound',
          templateId,
          file,
          line,
          variable,
          evidenceLevel: 'model_inferred',
        });
      }
    }
    for (const variable of [...oldNames].sort(compare)) {
      if (newVars.has(variable) && !newNames.has(variable)) {
        diagnostics.push({
          code: 'binding-disappeared',
          templateId,
          file,
          line,
          variable,
          evidenceLevel: 'model_inferred',
        });
      }
    }
  }
  return {
    validatorVersion: PROMPT_TEMPLATE_BINDINGS_VERSION,
    status: 'complete',
    evidenceLevel: 'model_inferred',
    diagnostics,
  };
}
