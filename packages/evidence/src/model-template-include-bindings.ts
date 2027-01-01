/** Bounded offline comparison of statically identified template include bindings. */
export const MODEL_TEMPLATE_INCLUDE_BINDINGS_VERSION = '1.0.0';

export interface ModelTemplateIncludeDeclaration {
  readonly templateId: string;
  readonly file: string;
  readonly line: number;
  readonly variable: string;
  readonly required: boolean;
}

export type ModelTemplateIncludeArgument =
  { readonly kind: 'caller'; readonly variable: string } | { readonly kind: 'literal' };

export interface ModelTemplateIncludeCall {
  readonly callerTemplateId: string;
  readonly includedTemplateId: string;
  readonly file: string;
  readonly line: number;
  /** One mapping per child argument; literal values are intentionally not accepted. */
  readonly mappings: Readonly<Record<string, ModelTemplateIncludeArgument>>;
  readonly complete: boolean;
  readonly dynamic: boolean;
}

export interface ModelTemplateIncludeBindingsSnapshot {
  readonly declarations: readonly ModelTemplateIncludeDeclaration[];
  readonly includes: readonly ModelTemplateIncludeCall[];
  readonly complete: boolean;
}

export interface ModelTemplateIncludeChainStep {
  readonly callerTemplateId: string;
  readonly includedTemplateId: string;
  readonly file: string;
  readonly line: number;
}

export type ModelTemplateIncludeBindingsDiagnostic =
  | { readonly code: 'inconclusive'; readonly evidenceLevel: 'model_inferred' }
  | {
      readonly code: 'required-include-binding-missing';
      readonly callerTemplateId: string;
      readonly includedTemplateId: string;
      readonly file: string;
      readonly line: number;
      readonly variable: string;
      /** Ordered from the affected caller toward the declaration. */
      readonly includeChain: readonly ModelTemplateIncludeChainStep[];
      readonly evidenceLevel: 'model_inferred';
    };

export interface ModelTemplateIncludeBindingsResult {
  readonly validatorVersion: typeof MODEL_TEMPLATE_INCLUDE_BINDINGS_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly ModelTemplateIncludeBindingsDiagnostic[];
}

const MAX_DECLARATIONS = 10_000;
const MAX_INCLUDES = 2_000;
const MAX_MAPPINGS_PER_INCLUDE = 1_000;
const NAME = /^[A-Za-z_][A-Za-z0-9_.-]{0,127}$/;
const FILE = /^[A-Za-z0-9_./-]{1,256}$/;
const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const declKey = (template: string, variable: string): string =>
  JSON.stringify([template, variable]);

function inconclusive(): ModelTemplateIncludeBindingsResult {
  return {
    validatorVersion: MODEL_TEMPLATE_INCLUDE_BINDINGS_VERSION,
    status: 'inconclusive',
    evidenceLevel: 'model_inferred',
    diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
  };
}

interface State {
  declarations: Map<string, ModelTemplateIncludeDeclaration>;
  includes: ModelTemplateIncludeCall[];
}

function validate(snapshot: ModelTemplateIncludeBindingsSnapshot): State | null {
  if (!snapshot || typeof snapshot !== 'object' || snapshot.complete !== true) return null;
  if (!Array.isArray(snapshot.declarations) || !Array.isArray(snapshot.includes)) return null;
  if (snapshot.declarations.length > MAX_DECLARATIONS || snapshot.includes.length > MAX_INCLUDES)
    return null;
  const declarations = new Map<string, ModelTemplateIncludeDeclaration>();
  for (const item of snapshot.declarations) {
    if (
      !item ||
      typeof item !== 'object' ||
      !NAME.test(item.templateId) ||
      !NAME.test(item.variable) ||
      typeof item.file !== 'string' ||
      !FILE.test(item.file) ||
      !Number.isSafeInteger(item.line) ||
      item.line < 1 ||
      typeof item.required !== 'boolean'
    )
      return null;
    const key = declKey(item.templateId, item.variable);
    if (declarations.has(key)) return null;
    declarations.set(key, item);
  }
  const includes: ModelTemplateIncludeCall[] = [];
  const sites = new Set<string>();
  for (const item of snapshot.includes) {
    if (
      !item ||
      typeof item !== 'object' ||
      !NAME.test(item.callerTemplateId) ||
      !NAME.test(item.includedTemplateId) ||
      typeof item.file !== 'string' ||
      !FILE.test(item.file) ||
      !Number.isSafeInteger(item.line) ||
      item.line < 1 ||
      item.complete !== true ||
      item.dynamic !== false ||
      !item.mappings ||
      typeof item.mappings !== 'object' ||
      Array.isArray(item.mappings)
    )
      return null;
    const site = JSON.stringify([item.callerTemplateId, item.file, item.line]);
    if (sites.has(site) || Object.keys(item.mappings).length > MAX_MAPPINGS_PER_INCLUDE)
      return null;
    sites.add(site);
    for (const [child, mapping] of Object.entries(item.mappings)) {
      if (!NAME.test(child) || !mapping || typeof mapping !== 'object') return null;
      const argument = mapping as ModelTemplateIncludeArgument;
      if (argument.kind === 'caller') {
        if (typeof argument.variable !== 'string' || !NAME.test(argument.variable)) return null;
      } else if (argument.kind !== 'literal' || Object.keys(argument).some((key) => key !== 'kind'))
        return null;
    }
    includes.push(item);
  }
  for (const edge of includes) {
    for (const [childVariable, argument] of Object.entries(edge.mappings)) {
      if (!declarations.has(declKey(edge.includedTemplateId, childVariable))) return null;
      if (
        argument.kind === 'caller' &&
        !declarations.has(declKey(edge.callerTemplateId, argument.variable))
      )
        return null;
    }
  }
  const graph = new Map<string, Set<string>>();
  for (const edge of includes) {
    const next = graph.get(edge.callerTemplateId) ?? new Set<string>();
    next.add(edge.includedTemplateId);
    graph.set(edge.callerTemplateId, next);
  }
  const active = new Set<string>();
  const done = new Set<string>();
  const visit = (template: string): boolean => {
    if (active.has(template)) return false;
    if (done.has(template)) return true;
    active.add(template);
    for (const child of graph.get(template) ?? []) if (!visit(child)) return false;
    active.delete(template);
    done.add(template);
    return true;
  };
  for (const template of graph.keys()) if (!visit(template)) return null;
  return { declarations, includes };
}

/** Finds newly required fragment variables whose explicit mapping is absent along a retained caller path. */
export function compareModelTemplateIncludeBindings(
  before: ModelTemplateIncludeBindingsSnapshot,
  after: ModelTemplateIncludeBindingsSnapshot,
): ModelTemplateIncludeBindingsResult {
  const oldState = validate(before);
  const newState = validate(after);
  if (!oldState || !newState) return inconclusive();
  const diagnostics: ModelTemplateIncludeBindingsDiagnostic[] = [];
  const incoming = new Map<string, ModelTemplateIncludeCall[]>();
  for (const edge of newState.includes) {
    const edges = incoming.get(edge.includedTemplateId) ?? [];
    edges.push(edge);
    incoming.set(edge.includedTemplateId, edges);
  }
  const walk = (
    declaration: ModelTemplateIncludeDeclaration,
    chain: ModelTemplateIncludeChainStep[],
    seen: Set<string>,
  ) => {
    const id = declKey(declaration.templateId, declaration.variable);
    if (seen.has(id)) return;
    const nextSeen = new Set(seen).add(id);
    const parents = [...(incoming.get(declaration.templateId) ?? [])].sort(
      (a, b) =>
        cmp(a.callerTemplateId, b.callerTemplateId) || cmp(a.file, b.file) || a.line - b.line,
    );
    for (const edge of parents) {
      const step = {
        callerTemplateId: edge.callerTemplateId,
        includedTemplateId: edge.includedTemplateId,
        file: edge.file,
        line: edge.line,
      };
      const mapping = edge.mappings[declaration.variable];
      if (!mapping) {
        diagnostics.push({
          code: 'required-include-binding-missing',
          callerTemplateId: edge.callerTemplateId,
          includedTemplateId: edge.includedTemplateId,
          file: edge.file,
          line: edge.line,
          variable: declaration.variable,
          includeChain: [step, ...chain],
          evidenceLevel: 'model_inferred',
        });
      } else if (mapping.kind === 'caller') {
        const parentDecl = newState.declarations.get(
          declKey(edge.callerTemplateId, mapping.variable),
        );
        if (parentDecl) walk(parentDecl, [step, ...chain], nextSeen);
      }
    }
  };
  for (const declaration of [...newState.declarations.values()].sort(
    (a, b) => cmp(a.templateId, b.templateId) || cmp(a.variable, b.variable),
  )) {
    if (
      !declaration.required ||
      oldState.declarations.get(declKey(declaration.templateId, declaration.variable))?.required
    )
      continue;
    walk(declaration, [], new Set());
  }
  diagnostics.sort(
    (a, b) =>
      cmp(a.code, b.code) ||
      cmp(
        'callerTemplateId' in a ? a.callerTemplateId : '',
        'callerTemplateId' in b ? b.callerTemplateId : '',
      ) ||
      cmp('file' in a ? a.file : '', 'file' in b ? b.file : '') ||
      ('line' in a ? a.line : 0) - ('line' in b ? b.line : 0) ||
      cmp('variable' in a ? a.variable : '', 'variable' in b ? b.variable : ''),
  );
  return {
    validatorVersion: MODEL_TEMPLATE_INCLUDE_BINDINGS_VERSION,
    status: 'complete',
    evidenceLevel: 'model_inferred',
    diagnostics,
  };
}
