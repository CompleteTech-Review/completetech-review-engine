/** A bounded comparison of callback request-body JSON Pointer sources on retained OpenAPI operations. */
export const OPENAPI_CALLBACK_EXPRESSION_SOURCE_VERSION = '1.0.0';

const methods = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'] as const;
const leafTypes = ['string', 'number', 'integer', 'boolean', 'null', 'array'] as const;
const pathItemKeys = [...methods, 'parameters', 'summary', 'description', 'servers'] as const;

type Method = (typeof methods)[number];

type SchemaNode =
  | {
      kind: 'object';
      properties: Map<string, SchemaNode>;
      required: ReadonlySet<string>;
    }
  | {
      kind: 'leaf';
    };

type PointerSpec = {
  pointer: string;
  tokens: readonly string[];
};

type CallbackEntry = {
  path: string;
  method: Method;
  callback: string;
  expression: string;
  pointers: readonly PointerSpec[];
};

type Operation = {
  path: string;
  method: Method;
  schema: SchemaNode | null;
  callbacks: readonly CallbackEntry[];
};

type SourceState = { exists: true; required: boolean } | { exists: false };

export type CallbackExpressionSourceDiagnostic =
  | { code: 'inconclusive' }
  | {
      code: 'callback-expression-source-deleted' | 'callback-expression-source-optional';
      path: string;
      method: Method;
      callback: string;
      expression: string;
      pointer: string;
      evidenceLevel: 'static_tool';
    };

export type CallbackExpressionSourceResult = {
  validatorVersion: typeof OPENAPI_CALLBACK_EXPRESSION_SOURCE_VERSION;
  status: 'complete' | 'inconclusive';
  diagnostics: readonly CallbackExpressionSourceDiagnostic[];
};

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function record(value: unknown): value is Record<string, unknown> {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)
  );
}

// Traverse even ignored or unsupported data, bounding work and refusing non-JSON graphs.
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

function operationKey(path: string, method: Method): string {
  return JSON.stringify([path, method]);
}

function callbackEntryKey(
  entry: Pick<CallbackEntry, 'path' | 'method' | 'callback' | 'expression'>,
): string {
  return JSON.stringify([entry.path, entry.method, entry.callback, entry.expression]);
}

function parseJsonPointer(pointer: string): string[] | null {
  if (!pointer.startsWith('/')) return null;
  const rawTokens = pointer.slice(1).split('/');
  const tokens: string[] = [];
  for (const raw of rawTokens) {
    if (/~(?![01])/.test(raw)) return null;
    tokens.push(raw.replace(/~1/g, '/').replace(/~0/g, '~'));
  }
  return tokens;
}

function extractPointers(expression: string): PointerSpec[] | null {
  const result: PointerSpec[] = [];
  const seen = new Set<string>();
  const needle = '{$request.body#';
  let index = 0;
  while ((index = expression.indexOf(needle, index)) !== -1) {
    const start = index + needle.length;
    const end = expression.indexOf('}', start);
    if (end === -1) return null;
    const pointer = expression.slice(start, end);
    const tokens = parseJsonPointer(pointer);
    if (!tokens) return null;
    if (!seen.has(pointer)) {
      seen.add(pointer);
      result.push({ pointer, tokens });
    }
    index = end + 1;
  }
  return result.sort((a, b) => compareStrings(a.pointer, b.pointer));
}

function parseSchema(value: unknown): SchemaNode | null {
  if (!record(value)) return null;
  if (value.type === 'object') {
    if (!only(value, ['type', 'properties', 'required', 'description', 'title'])) return null;
    if (value.description !== undefined && typeof value.description !== 'string') return null;
    if (value.title !== undefined && typeof value.title !== 'string') return null;
    const properties = new Map<string, SchemaNode>();
    if (value.properties !== undefined) {
      if (!record(value.properties)) return null;
      for (const name of Object.keys(value.properties).sort(compareStrings)) {
        const child = parseSchema(value.properties[name]);
        if (!child) return null;
        properties.set(name, child);
      }
    }
    const required = new Set<string>();
    if (value.required !== undefined) {
      if (!Array.isArray(value.required)) return null;
      for (const name of value.required) {
        if (typeof name !== 'string' || required.has(name)) return null;
        required.add(name);
      }
    }
    return { kind: 'object', properties, required };
  }
  if (typeof value.type === 'string' && (leafTypes as readonly string[]).includes(value.type)) {
    if (!only(value, ['type', 'description', 'title', 'format', 'enum', 'nullable'])) return null;
    if (value.description !== undefined && typeof value.description !== 'string') return null;
    if (value.title !== undefined && typeof value.title !== 'string') return null;
    if (value.format !== undefined && typeof value.format !== 'string') return null;
    if (value.enum !== undefined && !Array.isArray(value.enum)) return null;
    if (value.nullable !== undefined && typeof value.nullable !== 'boolean') return null;
    return { kind: 'leaf' };
  }
  return null;
}

function parseRequestSchema(value: unknown): SchemaNode | null | undefined {
  if (value === undefined) return null;
  if (!record(value) || !only(value, ['description', 'required', 'content'])) return undefined;
  if (
    (value.description !== undefined && typeof value.description !== 'string') ||
    (value.required !== undefined && typeof value.required !== 'boolean') ||
    !record(value.content)
  )
    return undefined;
  if (!Object.hasOwn(value.content, 'application/json')) return null;
  const media = value.content['application/json'];
  if (!record(media) || !only(media, ['schema']) || !Object.hasOwn(media, 'schema'))
    return undefined;
  const schema = parseSchema(media.schema);
  return schema ?? undefined;
}

function parseCallbacks(path: string, method: Method, value: unknown): CallbackEntry[] | null {
  if (value === undefined) return [];
  if (!record(value)) return null;
  const entries: CallbackEntry[] = [];
  for (const callback of Object.keys(value).sort(compareStrings)) {
    const callbackObject = value[callback];
    if (!record(callbackObject) || Object.hasOwn(callbackObject, '$ref')) return null;
    for (const expression of Object.keys(callbackObject).sort(compareStrings)) {
      const pathItem = callbackObject[expression];
      if (!record(pathItem) || !only(pathItem, pathItemKeys)) return null;
      const pointers = extractPointers(expression);
      if (!pointers) return null;
      if (pointers.length > 0) {
        entries.push({ path, method, callback, expression, pointers });
      }
    }
  }
  return entries;
}

function extract(value: unknown): {
  operations: Map<string, Operation>;
  callbacks: Map<string, CallbackEntry>;
} | null {
  if (
    !record(value) ||
    !only(value, ['openapi', 'info', 'paths']) ||
    (value.info !== undefined && !record(value.info)) ||
    typeof value.openapi !== 'string' ||
    !/^3\.(0|1)\.\d+$/.test(value.openapi) ||
    !record(value.paths)
  )
    return null;
  const operations = new Map<string, Operation>();
  const callbacks = new Map<string, CallbackEntry>();
  for (const path of Object.keys(value.paths).sort(compareStrings)) {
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
        !only(op, ['parameters', 'operationId', 'responses', 'requestBody', 'callbacks']) ||
        (op.parameters !== undefined && !Array.isArray(op.parameters)) ||
        (op.responses !== undefined && !record(op.responses)) ||
        (op.operationId !== undefined &&
          (typeof op.operationId !== 'string' || op.operationId.length > 128))
      )
        return null;
      const schema = parseRequestSchema(op.requestBody);
      if (schema === undefined) return null;
      const callbackEntries = parseCallbacks(path, method, op.callbacks);
      if (!callbackEntries) return null;
      operations.set(operationKey(path, method), {
        path,
        method,
        schema,
        callbacks: callbackEntries,
      });
      for (const entry of callbackEntries) {
        callbacks.set(callbackEntryKey(entry), entry);
      }
    }
  }
  return { operations, callbacks };
}

function resolvePointer(schema: SchemaNode, tokens: readonly string[]): SourceState {
  let current: SchemaNode = schema;
  let allRequired = true;
  for (const token of tokens) {
    if (current.kind !== 'object') return { exists: false };
    const next = current.properties.get(token);
    if (!next) return { exists: false };
    if (!current.required.has(token)) allRequired = false;
    current = next;
  }
  return { exists: true, required: allRequired };
}

function compareDiagnostics(
  a: CallbackExpressionSourceDiagnostic,
  b: CallbackExpressionSourceDiagnostic,
): number {
  if (a.code === 'inconclusive' || b.code === 'inconclusive') return compareStrings(a.code, b.code);
  return (
    compareStrings(a.path, b.path) ||
    compareStrings(a.method, b.method) ||
    compareStrings(a.callback, b.callback) ||
    compareStrings(a.expression, b.expression) ||
    compareStrings(a.pointer, b.pointer) ||
    compareStrings(a.code, b.code)
  );
}

/** Compares unchanged callback `{$request.body#/...}` sources across retained inline JSON request bodies without evaluating URLs or invoking callbacks. */
export function compareOpenApiCallbackExpressionSource(
  before: unknown,
  after: unknown,
): CallbackExpressionSourceResult {
  bound(before);
  bound(after);
  const oldInventory = extract(before);
  const newInventory = extract(after);
  if (!oldInventory || !newInventory) {
    return {
      validatorVersion: OPENAPI_CALLBACK_EXPRESSION_SOURCE_VERSION,
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive' }],
    };
  }
  const diagnostics: CallbackExpressionSourceDiagnostic[] = [];
  for (const [key, oldEntry] of oldInventory.callbacks) {
    const newEntry = newInventory.callbacks.get(key);
    if (!newEntry) continue;
    const oldOp = oldInventory.operations.get(operationKey(oldEntry.path, oldEntry.method));
    const newOp = newInventory.operations.get(operationKey(newEntry.path, newEntry.method));
    if (!oldOp || !newOp || !oldOp.schema || !newOp.schema) continue;
    for (const pointerSpec of oldEntry.pointers) {
      const beforeState = resolvePointer(oldOp.schema, pointerSpec.tokens);
      if (!beforeState.exists) continue;
      const afterState = resolvePointer(newOp.schema, pointerSpec.tokens);
      if (!afterState.exists) {
        diagnostics.push({
          code: 'callback-expression-source-deleted',
          path: oldEntry.path,
          method: oldEntry.method,
          callback: oldEntry.callback,
          expression: oldEntry.expression,
          pointer: pointerSpec.pointer,
          evidenceLevel: 'static_tool',
        });
      } else if (beforeState.required && !afterState.required) {
        diagnostics.push({
          code: 'callback-expression-source-optional',
          path: oldEntry.path,
          method: oldEntry.method,
          callback: oldEntry.callback,
          expression: oldEntry.expression,
          pointer: pointerSpec.pointer,
          evidenceLevel: 'static_tool',
        });
      }
    }
  }
  diagnostics.sort(compareDiagnostics);
  return {
    validatorVersion: OPENAPI_CALLBACK_EXPRESSION_SOURCE_VERSION,
    status: 'complete',
    diagnostics,
  };
}
