/** A narrow comparison of conditional required names in retained OpenAPI JSON request bodies. */
export const OPENAPI_REQUEST_CONDITIONAL_REQUIRED_VERSION = '1.0.0';
const methods = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'] as const;
type Method = (typeof methods)[number];
type Branch = 'then' | 'else';
type Predicate = { property: string; constant: string | number | boolean | null };
type Conditional = {
  path: string;
  method: Method;
  unconditional: ReadonlySet<string>;
  predicate: Predicate;
  branches: Record<Branch, ReadonlySet<string>>;
};
type Diagnostic =
  | { code: 'inconclusive' }
  | {
      code: 'new-conditional-required-request-property';
      path: string;
      method: Method;
      branch: Branch;
      discriminator: string;
      constant: Predicate['constant'];
      property: string;
      evidenceLevel: 'static_tool';
    };

function record(value: unknown): value is Record<string, unknown> {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)
  );
}

function bound(value: unknown): void {
  let count = 0;
  const active = new Set<object>();
  function visit(v: unknown, depth: number): void {
    if (++count > 20000 || depth > 12) throw new Error('invalid or oversized input');
    if (typeof v === 'string') {
      if (v.length > 512) throw new Error('invalid or oversized input');
      return;
    }
    if (v === null || typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v)))
      return;
    if ((!record(v) && !Array.isArray(v)) || active.has(v))
      throw new Error('invalid or oversized input');
    active.add(v);
    const keys = Object.keys(v);
    if (keys.length > 1000 || (Array.isArray(v) && (v.length > 1000 || keys.length !== v.length)))
      throw new Error('invalid or oversized input');
    for (const key of keys) {
      if (key.length > 512) throw new Error('invalid or oversized input');
      visit((v as Record<string, unknown>)[key], depth + 1);
    }
    active.delete(v);
  }
  visit(value, 0);
}

function only(value: Record<string, unknown>, allowed: readonly string[]): boolean {
  return Object.keys(value).every((key) => allowed.includes(key));
}

function required(value: unknown): ReadonlySet<string> | null {
  if (value === undefined) return new Set();
  if (!Array.isArray(value)) return null;
  const names = new Set<string>();
  for (const name of value) {
    if (typeof name !== 'string' || names.has(name)) return null;
    names.add(name);
  }
  return names;
}

function parsePredicate(value: unknown): Predicate | null {
  if (!record(value) || !only(value, ['properties', 'required']) || !record(value.properties))
    return null;
  const names = Object.keys(value.properties);
  if (names.length !== 1 || !Array.isArray(value.required) || value.required.length !== 1)
    return null;
  const property = names[0]!;
  if (value.required[0] !== property) return null;
  const condition = value.properties[property];
  if (!record(condition) || !only(condition, ['const']) || !Object.hasOwn(condition, 'const'))
    return null;
  const constant = condition.const;
  if (
    constant !== null &&
    typeof constant !== 'string' &&
    typeof constant !== 'boolean' &&
    (typeof constant !== 'number' || !Number.isFinite(constant))
  )
    return null;
  return { property, constant };
}

function parseBranch(value: unknown): ReadonlySet<string> | null {
  if (value === undefined) return new Set();
  if (!record(value) || !only(value, ['required'])) return null;
  return required(value.required);
}

function requestSchema(
  value: unknown,
):
  | { kind: 'absent' }
  | { kind: 'unsupported' }
  | { kind: 'supported'; conditional: Omit<Conditional, 'path' | 'method'> | null } {
  if (value === undefined) return { kind: 'absent' };
  if (
    !record(value) ||
    !only(value, ['description', 'required', 'content']) ||
    (value.description !== undefined && typeof value.description !== 'string') ||
    (value.required !== undefined && typeof value.required !== 'boolean') ||
    !record(value.content)
  )
    return { kind: 'unsupported' };
  if (!Object.hasOwn(value.content, 'application/json')) return { kind: 'absent' };
  const media = value.content['application/json'];
  if (!record(media) || !only(media, ['schema']) || !Object.hasOwn(media, 'schema'))
    return { kind: 'unsupported' };
  const schema = media.schema;
  if (!record(schema) || !only(schema, ['type', 'properties', 'required', 'if', 'then', 'else']))
    return { kind: 'unsupported' };
  if (schema.type !== 'object' || (schema.properties !== undefined && !record(schema.properties)))
    return { kind: 'unsupported' };
  const unconditional = required(schema.required);
  if (!unconditional) return { kind: 'unsupported' };
  if (!Object.hasOwn(schema, 'if')) return { kind: 'supported', conditional: null };
  const predicate = parsePredicate(schema.if);
  const thenRequired = parseBranch(schema.then);
  const elseRequired = parseBranch(schema.else);
  if (!predicate || !thenRequired || !elseRequired) return { kind: 'unsupported' };
  return {
    kind: 'supported',
    conditional: { unconditional, predicate, branches: { then: thenRequired, else: elseRequired } },
  };
}

function extract(value: unknown): Map<string, Conditional | null> | null {
  if (
    !record(value) ||
    !only(value, ['openapi', 'info', 'paths']) ||
    (value.info !== undefined && !record(value.info)) ||
    typeof value.openapi !== 'string' ||
    !/^3\.(0|1)\.\d+$/.test(value.openapi) ||
    !record(value.paths)
  )
    return null;
  const result = new Map<string, Conditional | null>();
  for (const path of Object.keys(value.paths).sort()) {
    const item = value.paths[path];
    if (
      !/^\/[A-Za-z0-9_./{}~-]*$/.test(path) ||
      !record(item) ||
      !only(item, ['parameters', ...methods]) ||
      (item.parameters !== undefined && !Array.isArray(item.parameters))
    )
      return null;
    for (const method of methods) {
      if (!Object.hasOwn(item, method)) continue;
      const op = item[method];
      if (
        !record(op) ||
        !only(op, ['parameters', 'operationId', 'responses', 'requestBody']) ||
        (op.parameters !== undefined && !Array.isArray(op.parameters)) ||
        (op.responses !== undefined && !record(op.responses)) ||
        (op.operationId !== undefined &&
          (typeof op.operationId !== 'string' || op.operationId.length > 128))
      )
        return null;
      const parsed = requestSchema(op.requestBody);
      if (parsed.kind === 'unsupported') return null;
      const conditional =
        parsed.kind === 'supported' && parsed.conditional
          ? { path, method, ...parsed.conditional }
          : null;
      result.set(JSON.stringify([path, method]), conditional);
    }
  }
  return result;
}

/** Compare only new branch-specific required names for an identical discriminator predicate. */
export function compareOpenApiRequestConditionalRequired(
  before: unknown,
  after: unknown,
): {
  validatorVersion: typeof OPENAPI_REQUEST_CONDITIONAL_REQUIRED_VERSION;
  status: 'complete' | 'inconclusive';
  diagnostics: readonly Diagnostic[];
} {
  bound(before);
  bound(after);
  const oldOperations = extract(before);
  const newOperations = extract(after);
  if (!oldOperations || !newOperations)
    return {
      validatorVersion: OPENAPI_REQUEST_CONDITIONAL_REQUIRED_VERSION,
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive' }],
    };
  const diagnostics: Diagnostic[] = [];
  for (const [key, oldOperation] of oldOperations) {
    const current = newOperations.get(key);
    if (
      !oldOperation ||
      !current ||
      oldOperation.predicate.property !== current.predicate.property ||
      oldOperation.predicate.constant !== current.predicate.constant
    )
      continue;
    for (const branch of ['then', 'else'] as const) {
      for (const property of [...current.branches[branch]].sort()) {
        if (
          !current.unconditional.has(property) &&
          !oldOperation.unconditional.has(property) &&
          !oldOperation.branches[branch].has(property)
        ) {
          diagnostics.push({
            code: 'new-conditional-required-request-property',
            path: current.path,
            method: current.method,
            branch,
            discriminator: current.predicate.property,
            constant: current.predicate.constant,
            property,
            evidenceLevel: 'static_tool',
          });
          if (diagnostics.length > 1000) {
            return {
              validatorVersion: OPENAPI_REQUEST_CONDITIONAL_REQUIRED_VERSION,
              status: 'inconclusive',
              diagnostics: [{ code: 'inconclusive' }],
            };
          }
        }
      }
    }
  }
  return {
    validatorVersion: OPENAPI_REQUEST_CONDITIONAL_REQUIRED_VERSION,
    status: 'complete',
    diagnostics,
  };
}
