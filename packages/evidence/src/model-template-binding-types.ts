/** Offline comparison of normalized prompt variable types and matching caller bindings. */
export const MODEL_TEMPLATE_BINDING_TYPES_VERSION = '1.0.0';

export type ModelTemplatePrimitiveType = 'string' | 'number' | 'boolean' | 'null';

export interface ModelTemplateSourceRef {
  readonly file: string;
  readonly line: number;
}

export interface ModelTemplateVariableDeclaration {
  readonly templateId: string;
  readonly source: ModelTemplateSourceRef;
  readonly name: string;
  readonly required: boolean;
  readonly type: string;
  readonly complete: boolean;
}

export interface ModelTemplateBindingEntry {
  readonly name: string;
  readonly type: string;
  readonly complete: boolean;
  readonly coerced?: boolean;
}

export interface ModelTemplateInvocationBindings {
  readonly templateId: string;
  readonly invocationId: string;
  readonly source: ModelTemplateSourceRef;
  readonly bindings: readonly ModelTemplateBindingEntry[];
  readonly complete: boolean;
  readonly dynamic: boolean;
}

export interface ModelTemplateBindingTypesSnapshot {
  readonly declarations: readonly ModelTemplateVariableDeclaration[];
  readonly invocations: readonly ModelTemplateInvocationBindings[];
  readonly complete: boolean;
}

export type ModelTemplateBindingTypesDiagnostic =
  | { readonly code: 'inconclusive'; readonly evidenceLevel: 'model_inferred' }
  | {
      readonly code: 'new-incompatible-binding-type';
      readonly templateId: string;
      readonly invocationId: string;
      readonly variable: string;
      readonly expectedType: ModelTemplatePrimitiveType;
      readonly actualType: ModelTemplatePrimitiveType;
      readonly declarationSource: ModelTemplateSourceRef;
      readonly invocationSource: ModelTemplateSourceRef;
      readonly evidenceLevel: 'model_inferred';
    };

export interface ModelTemplateBindingTypesResult {
  readonly validatorVersion: typeof MODEL_TEMPLATE_BINDING_TYPES_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly ModelTemplateBindingTypesDiagnostic[];
}

const MAX_DECLARATIONS = 10_000;
const MAX_INVOCATIONS = 2_000;
const MAX_BINDINGS_PER_INVOCATION = 500;
const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_.-]{0,127}$/;
const FILE = /^[A-Za-z0-9_./-]{1,256}$/;
const PRIMITIVE_TYPES = new Set<string>(['string', 'number', 'boolean', 'null']);

const SNAPSHOT_KEYS = new Set(['declarations', 'invocations', 'complete']);
const DECLARATION_KEYS = new Set(['templateId', 'source', 'name', 'required', 'type', 'complete']);
const INVOCATION_KEYS = new Set([
  'templateId',
  'invocationId',
  'source',
  'bindings',
  'complete',
  'dynamic',
]);
const BINDING_KEYS = new Set(['name', 'type', 'complete', 'coerced']);
const SOURCE_KEYS = new Set(['file', 'line']);

const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value) as unknown;
  return proto === Object.prototype || proto === null;
}

function hasOnlyKeys(value: Record<string, unknown>, allowed: ReadonlySet<string>): boolean {
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) return false;
  }
  return true;
}

function isDenseArray(value: unknown): value is readonly unknown[] {
  if (!Array.isArray(value)) return false;
  for (let i = 0; i < value.length; i += 1) {
    if (!(i in value)) return false;
  }
  return true;
}

function parseSource(value: unknown): ModelTemplateSourceRef | null {
  if (!isPlainObject(value) || !hasOnlyKeys(value, SOURCE_KEYS)) return null;
  if (
    typeof value.file !== 'string' ||
    !FILE.test(value.file) ||
    typeof value.line !== 'number' ||
    !Number.isSafeInteger(value.line) ||
    value.line < 1
  ) {
    return null;
  }
  return { file: value.file, line: value.line };
}

function parsePrimitiveType(value: unknown): ModelTemplatePrimitiveType | null {
  if (typeof value !== 'string' || !PRIMITIVE_TYPES.has(value)) return null;
  return value as ModelTemplatePrimitiveType;
}

interface NormalizedDeclaration {
  readonly templateId: string;
  readonly name: string;
  readonly required: boolean;
  readonly type: ModelTemplatePrimitiveType;
  readonly source: ModelTemplateSourceRef;
}

interface NormalizedInvocation {
  readonly templateId: string;
  readonly invocationId: string;
  readonly source: ModelTemplateSourceRef;
  readonly bindings: Map<string, ModelTemplatePrimitiveType>;
}

interface NormalizedSnapshot {
  readonly declarations: Map<string, NormalizedDeclaration>;
  readonly templateIds: Set<string>;
  readonly invocations: Map<string, NormalizedInvocation>;
}

function declKey(templateId: string, name: string): string {
  return JSON.stringify([templateId, name]);
}

function invocationKey(templateId: string, invocationId: string): string {
  return JSON.stringify([templateId, invocationId]);
}

function inconclusive(): ModelTemplateBindingTypesResult {
  return {
    validatorVersion: MODEL_TEMPLATE_BINDING_TYPES_VERSION,
    status: 'inconclusive',
    evidenceLevel: 'model_inferred',
    diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
  };
}

function validate(snapshot: unknown): NormalizedSnapshot | null {
  if (!isPlainObject(snapshot) || !hasOnlyKeys(snapshot, SNAPSHOT_KEYS)) return null;
  if (snapshot.complete !== true) return null;
  if (!isDenseArray(snapshot.declarations) || !isDenseArray(snapshot.invocations)) return null;
  if (
    snapshot.declarations.length > MAX_DECLARATIONS ||
    snapshot.invocations.length > MAX_INVOCATIONS
  ) {
    return null;
  }

  const declarations = new Map<string, NormalizedDeclaration>();
  const templateIds = new Set<string>();
  for (const raw of snapshot.declarations) {
    if (!isPlainObject(raw) || !hasOnlyKeys(raw, DECLARATION_KEYS)) return null;
    if (
      typeof raw.templateId !== 'string' ||
      !IDENTIFIER.test(raw.templateId) ||
      typeof raw.name !== 'string' ||
      !IDENTIFIER.test(raw.name) ||
      typeof raw.required !== 'boolean' ||
      raw.complete !== true
    ) {
      return null;
    }
    const source = parseSource(raw.source);
    const type = parsePrimitiveType(raw.type);
    if (!source || !type) return null;

    const key = declKey(raw.templateId, raw.name);
    if (declarations.has(key)) return null;
    declarations.set(key, {
      templateId: raw.templateId,
      name: raw.name,
      required: raw.required,
      type,
      source,
    });
    templateIds.add(raw.templateId);
  }

  const invocations = new Map<string, NormalizedInvocation>();
  for (const raw of snapshot.invocations) {
    if (!isPlainObject(raw) || !hasOnlyKeys(raw, INVOCATION_KEYS)) return null;
    if (
      typeof raw.templateId !== 'string' ||
      !IDENTIFIER.test(raw.templateId) ||
      typeof raw.invocationId !== 'string' ||
      !IDENTIFIER.test(raw.invocationId) ||
      raw.complete !== true ||
      raw.dynamic !== false ||
      !isDenseArray(raw.bindings) ||
      raw.bindings.length > MAX_BINDINGS_PER_INVOCATION
    ) {
      return null;
    }
    if (!templateIds.has(raw.templateId)) return null;
    const source = parseSource(raw.source);
    if (!source) return null;

    const key = invocationKey(raw.templateId, raw.invocationId);
    if (invocations.has(key)) return null;

    const bindings = new Map<string, ModelTemplatePrimitiveType>();
    for (const rawBinding of raw.bindings) {
      if (!isPlainObject(rawBinding) || !hasOnlyKeys(rawBinding, BINDING_KEYS)) return null;
      if (
        typeof rawBinding.name !== 'string' ||
        !IDENTIFIER.test(rawBinding.name) ||
        rawBinding.complete !== true ||
        (rawBinding.coerced !== undefined && rawBinding.coerced !== false)
      ) {
        return null;
      }
      const type = parsePrimitiveType(rawBinding.type);
      if (!type || bindings.has(rawBinding.name)) return null;
      bindings.set(rawBinding.name, type);
    }

    invocations.set(key, {
      templateId: raw.templateId,
      invocationId: raw.invocationId,
      source,
      bindings,
    });
  }

  return { declarations, templateIds, invocations };
}

/**
 * Compares normalized prompt template variable type declarations and matching caller bindings
 * across revisions. Reports only newly incompatible primitive bindings for retained variables.
 */
export function compareModelTemplateBindingTypes(
  before: ModelTemplateBindingTypesSnapshot,
  after: ModelTemplateBindingTypesSnapshot,
): ModelTemplateBindingTypesResult {
  const oldState = validate(before);
  const newState = validate(after);
  if (!oldState || !newState) return inconclusive();

  const diagnostics: Extract<
    ModelTemplateBindingTypesDiagnostic,
    { code: 'new-incompatible-binding-type' }
  >[] = [];

  for (const [key, newInvocation] of newState.invocations) {
    const oldInvocation = oldState.invocations.get(key);
    if (!oldInvocation) continue;

    for (const [variable, actualType] of newInvocation.bindings) {
      const declarationKey = declKey(newInvocation.templateId, variable);
      const oldDecl = oldState.declarations.get(declarationKey);
      const newDecl = newState.declarations.get(declarationKey);
      if (!oldDecl || !newDecl) continue;

      if (actualType === newDecl.type) continue;

      const oldActualType = oldInvocation.bindings.get(variable);
      const wasCompatible =
        oldActualType === undefined ? !oldDecl.required : oldActualType === oldDecl.type;
      if (!wasCompatible) continue;

      diagnostics.push({
        code: 'new-incompatible-binding-type',
        templateId: newInvocation.templateId,
        invocationId: newInvocation.invocationId,
        variable,
        expectedType: newDecl.type,
        actualType,
        declarationSource: newDecl.source,
        invocationSource: newInvocation.source,
        evidenceLevel: 'model_inferred',
      });
    }
  }

  diagnostics.sort(
    (a, b) =>
      compare(a.templateId, b.templateId) ||
      compare(a.invocationId, b.invocationId) ||
      compare(a.variable, b.variable),
  );

  return {
    validatorVersion: MODEL_TEMPLATE_BINDING_TYPES_VERSION,
    status: 'complete',
    evidenceLevel: 'model_inferred',
    diagnostics,
  };
}
