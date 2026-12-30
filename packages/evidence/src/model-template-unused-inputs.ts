/** Detects newly unused caller inputs from normalized template and binding snapshots. */
export const MODEL_TEMPLATE_UNUSED_INPUTS_VERSION = '1.0.0';

export interface ModelTemplateVariable {
  readonly templateId: string;
  readonly source: { readonly file: string; readonly line: number };
  readonly name: string;
  readonly required: boolean;
}

export interface ModelTemplateBindingSite {
  /** Caller-confirmed identity that remains stable when this call site's line moves. */
  readonly siteId: string;
  readonly templateId: string;
  readonly source: { readonly file: string; readonly line: number };
  readonly names: readonly string[];
  readonly complete: boolean;
  readonly dynamic: boolean;
}

export interface ModelTemplateSnapshot {
  readonly declarations: readonly ModelTemplateVariable[];
  readonly bindings: readonly ModelTemplateBindingSite[];
  readonly complete: boolean;
}

export type ModelTemplateUnusedInputsDiagnostic =
  | { readonly code: 'inconclusive'; readonly evidenceLevel: 'model_inferred' }
  | {
      readonly code: 'newly-unused-input';
      readonly templateId: string;
      readonly siteId: string;
      readonly templateSource: { readonly file: string; readonly line: number };
      readonly bindingSource: { readonly file: string; readonly line: number };
      readonly name: string;
      readonly evidenceLevel: 'model_inferred';
    };

export interface ModelTemplateUnusedInputsResult {
  readonly validatorVersion: typeof MODEL_TEMPLATE_UNUSED_INPUTS_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly ModelTemplateUnusedInputsDiagnostic[];
}

const MAX_DECLARATIONS = 10_000;
const MAX_BINDINGS = 2_000;
const MAX_NAMES_PER_SITE = 10_000;
const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_.-]{0,127}$/;
const FILE = /^[A-Za-z0-9_./-]{1,256}$/;
const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const scopedKey = (templateId: string, name: string): string => JSON.stringify([templateId, name]);

function inconclusive(): ModelTemplateUnusedInputsResult {
  return {
    validatorVersion: MODEL_TEMPLATE_UNUSED_INPUTS_VERSION,
    status: 'inconclusive',
    evidenceLevel: 'model_inferred',
    diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
  };
}

function validSnapshot(snapshot: ModelTemplateSnapshot): boolean {
  if (!snapshot || typeof snapshot !== 'object' || typeof snapshot.complete !== 'boolean')
    return false;
  if (!Array.isArray(snapshot.declarations) || !Array.isArray(snapshot.bindings)) return false;
  if (snapshot.declarations.length > MAX_DECLARATIONS || snapshot.bindings.length > MAX_BINDINGS)
    return false;
  const declarations = new Set<string>();
  const sites = new Set<string>();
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
      return false;
    const key = scopedKey(declaration.templateId, declaration.name);
    if (declarations.has(key)) return false;
    declarations.add(key);
  }
  for (const binding of snapshot.bindings) {
    if (
      !binding ||
      typeof binding !== 'object' ||
      typeof binding.siteId !== 'string' ||
      !IDENTIFIER.test(binding.siteId) ||
      typeof binding.templateId !== 'string' ||
      !IDENTIFIER.test(binding.templateId) ||
      !binding.source ||
      typeof binding.source !== 'object' ||
      typeof binding.source.file !== 'string' ||
      !FILE.test(binding.source.file) ||
      !Number.isSafeInteger(binding.source.line) ||
      binding.source.line < 1 ||
      !Array.isArray(binding.names) ||
      typeof binding.complete !== 'boolean' ||
      typeof binding.dynamic !== 'boolean' ||
      !binding.complete ||
      binding.dynamic ||
      binding.names.length > MAX_NAMES_PER_SITE
    )
      return false;
    const identity = scopedKey(binding.templateId, binding.siteId);
    if (sites.has(identity)) return false;
    sites.add(identity);
    const names = new Set<string>();
    for (const name of binding.names) {
      if (typeof name !== 'string' || !IDENTIFIER.test(name) || names.has(name)) return false;
      names.add(name);
    }
  }
  return snapshot.complete;
}

/** Compares complete declarations and binding names without reading or rendering prompt text. */
export function compareModelTemplateUnusedInputs(
  before: ModelTemplateSnapshot,
  after: ModelTemplateSnapshot,
): ModelTemplateUnusedInputsResult {
  if (!validSnapshot(before) || !validSnapshot(after)) return inconclusive();
  const oldDeclarations = new Map(
    before.declarations.map((declaration) => [
      scopedKey(declaration.templateId, declaration.name),
      declaration,
    ]),
  );
  const newDeclared = new Set(
    after.declarations.map(({ templateId, name }) => scopedKey(templateId, name)),
  );
  const oldSites = new Map(
    before.bindings.map((binding) => [scopedKey(binding.templateId, binding.siteId), binding]),
  );
  const diagnostics: ModelTemplateUnusedInputsDiagnostic[] = [];
  for (const binding of after.bindings) {
    const old = oldSites.get(scopedKey(binding.templateId, binding.siteId));
    if (!old) continue;
    for (const name of [...binding.names].sort(compare)) {
      const key = scopedKey(binding.templateId, name);
      const oldDeclaration = oldDeclarations.get(key);
      if (old.names.includes(name) && oldDeclaration && !newDeclared.has(key)) {
        diagnostics.push({
          code: 'newly-unused-input',
          templateId: binding.templateId,
          siteId: binding.siteId,
          templateSource: oldDeclaration.source,
          bindingSource: binding.source,
          name,
          evidenceLevel: 'model_inferred',
        });
      }
    }
  }
  diagnostics.sort((a, b) => {
    if (a.code === 'inconclusive' || b.code === 'inconclusive') return 0;
    return (
      compare(a.templateId, b.templateId) || compare(a.siteId, b.siteId) || compare(a.name, b.name)
    );
  });
  return {
    validatorVersion: MODEL_TEMPLATE_UNUSED_INPUTS_VERSION,
    status: 'complete',
    evidenceLevel: 'model_inferred',
    diagnostics,
  };
}
