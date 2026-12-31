/** A bounded comparison of nested retained OpenAPI JSON request object requirements. */
export const OPENAPI_NESTED_REQUIRED_PROPERTIES_VERSION = '1.0.0';
const methods = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'] as const;
type Method = (typeof methods)[number];
type ObjectShape = { properties: Record<string, unknown>; required: ReadonlySet<string> };
type Operation = {
  path: string;
  method: Method;
  body: ObjectShape | null;
};
type Diagnostic =
  | { code: 'inconclusive' }
  | {
      code: 'new-required-nested-request-property';
      path: string;
      method: Method;
      pointer: string;
      property: string;
      requiredness: 'unconditional' | 'conditional-on-parent';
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

function schemaShape(value: unknown): ObjectShape | null | undefined {
  if (!record(value)) return undefined;
  if (['$ref', '$dynamicRef', 'allOf', 'oneOf', 'anyOf', 'not'].some((key) => key in value))
    return undefined;
  const hasObjectData = Object.hasOwn(value, 'properties') || Object.hasOwn(value, 'required');
  if (value.type !== 'object') return hasObjectData ? undefined : null;
  if (value.properties !== undefined && !record(value.properties)) return undefined;
  if (value.required !== undefined && !Array.isArray(value.required)) return undefined;
  const properties = value.properties === undefined ? {} : value.properties;
  const required = new Set<string>();
  for (const name of value.required ?? []) {
    if (typeof name !== 'string' || required.has(name) || !Object.hasOwn(properties, name))
      return undefined;
    required.add(name);
  }
  return { properties, required };
}

function inspectNested(value: unknown): boolean {
  if (!record(value)) return false;
  const shape = schemaShape(value);
  if (shape === undefined) return false;
  if (shape === null) return true;
  for (const child of Object.values(shape.properties)) if (!inspectNested(child)) return false;
  return true;
}

function requestBody(value: unknown): ObjectShape | null | undefined {
  if (value === undefined) return null;
  if (!record(value)) return undefined;
  if (!record(value.content) || !Object.hasOwn(value.content, 'application/json')) return null;
  const media = value.content['application/json'];
  if (!record(media) || !Object.hasOwn(media, 'schema')) return undefined;
  const root = schemaShape(media.schema);
  if (!root || !inspectNested(media.schema)) return undefined;
  return root;
}

function extract(value: unknown): Map<string, Operation> | null {
  if (
    !record(value) ||
    typeof value.openapi !== 'string' ||
    !/^3\.(0|1)\.\d+$/.test(value.openapi) ||
    !record(value.paths)
  )
    return null;
  const operations = new Map<string, Operation>();
  for (const path of Object.keys(value.paths).sort()) {
    const item = value.paths[path];
    if (!record(item) || !/^\/[A-Za-z0-9_./{}~-]*$/.test(path)) return null;
    for (const method of methods) {
      if (!Object.hasOwn(item, method)) continue;
      const operation = item[method];
      if (!record(operation)) return null;
      const body = requestBody(operation.requestBody);
      if (body === undefined) return null;
      operations.set(JSON.stringify([path, method]), { path, method, body });
    }
  }
  return operations;
}

function pointerPart(value: string): string {
  return value.replaceAll('~', '~0').replaceAll('/', '~1');
}

/** Compares required names only within object properties retained on both sides. */
export function compareOpenApiNestedRequiredProperties(
  before: unknown,
  after: unknown,
): {
  validatorVersion: typeof OPENAPI_NESTED_REQUIRED_PROPERTIES_VERSION;
  status: 'complete' | 'inconclusive';
  diagnostics: readonly Diagnostic[];
} {
  bound(before);
  bound(after);
  const oldOperations = extract(before);
  const newOperations = extract(after);
  if (!oldOperations || !newOperations)
    return {
      validatorVersion: OPENAPI_NESTED_REQUIRED_PROPERTIES_VERSION,
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive' }],
    };

  const diagnostics: Diagnostic[] = [];
  for (const [key, oldOperation] of oldOperations) {
    const current = newOperations.get(key);
    if (!current || !oldOperation.body || !current.body) continue;
    const visit = (
      oldShape: ObjectShape,
      newShape: ObjectShape,
      parts: string[],
      conditional: boolean,
    ) => {
      for (const property of [...newShape.required].sort()) {
        const oldChild = oldShape.properties[property];
        const newChild = newShape.properties[property];
        if (oldChild === undefined || oldShape.required.has(property)) continue;
        diagnostics.push({
          code: 'new-required-nested-request-property',
          path: current.path,
          method: current.method,
          pointer: `/${[...parts, pointerPart(property)].join('/')}`,
          property,
          requiredness: conditional ? 'conditional-on-parent' : 'unconditional',
          evidenceLevel: 'static_tool',
        });
        void newChild;
      }
      for (const property of Object.keys(newShape.properties).sort()) {
        if (!Object.hasOwn(oldShape.properties, property)) continue;
        const oldChild = schemaShape(oldShape.properties[property]);
        const newChild = schemaShape(newShape.properties[property]);
        if (oldChild && newChild) {
          visit(
            oldChild,
            newChild,
            [...parts, pointerPart(property)],
            conditional || !newShape.required.has(property),
          );
        }
      }
    };
    visit(oldOperation.body, current.body, [], false);
  }
  diagnostics.sort((a, b) => {
    if (a.code === 'inconclusive' || b.code === 'inconclusive') return 0;
    return (
      a.path.localeCompare(b.path) ||
      a.method.localeCompare(b.method) ||
      a.pointer.localeCompare(b.pointer)
    );
  });
  return {
    validatorVersion: OPENAPI_NESTED_REQUIRED_PROPERTIES_VERSION,
    status: 'complete',
    diagnostics,
  };
}
