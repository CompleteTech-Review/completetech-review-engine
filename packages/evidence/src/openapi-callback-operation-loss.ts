import { repositoryRelativePath } from './changed-lines.js';
import { unsafeCharacters } from './sarif.js';

export const OPENAPI_CALLBACK_OPERATION_LOSS_VERSION = '1.0.0';
const methods = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'] as const;
type Method = (typeof methods)[number];
type Location = { path: string; line: number; column: number };
type CallbackIdentity = {
  callback: string;
  expression: string;
  callbackMethod: Method;
};
type CallbackOperation = CallbackIdentity & { location: Location };
type Parent = {
  path: string;
  method: Method;
  location: Location;
  operations: Map<string, CallbackOperation>;
};
type Loss = CallbackIdentity & {
  code: 'removed-callback-operation';
  path: string;
  method: Method;
  beforeLocation: Location;
  afterParentLocation: Location;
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

function invalid(): never {
  throw new Error('invalid or oversized input');
}

// Inspect all fields before interpreting either inventory, including unsupported data.
function bound(value: unknown): void {
  let count = 0;
  const active = new Set<object>();
  function visit(item: unknown, depth: number): void {
    if (++count > 20_000 || depth > 12) invalid();
    if (typeof item === 'string') {
      if (item.length > 512) invalid();
      return;
    }
    if (
      item === null ||
      typeof item === 'boolean' ||
      (typeof item === 'number' && Number.isFinite(item))
    )
      return;
    if ((!record(item) && !Array.isArray(item)) || active.has(item)) invalid();
    active.add(item);
    const keys = Reflect.ownKeys(item);
    if (Array.isArray(item)) {
      if (item.length > 1000 || keys.length !== item.length + 1) invalid();
      for (let i = 0; i < item.length; i++) if (keys[i] !== String(i)) invalid();
    } else if (keys.length > 1000) invalid();
    for (const key of keys) {
      if (Array.isArray(item) && key === 'length') continue;
      if (typeof key !== 'string' || key.length > 512) invalid();
      const field = Object.getOwnPropertyDescriptor(item, key);
      if (!field?.enumerable || !('value' in field)) invalid();
      visit(field.value, depth + 1);
    }
    active.delete(item);
  }
  visit(value, 0);
}

function fields(value: unknown, required: readonly string[]): value is Record<string, unknown> {
  return (
    record(value) &&
    Object.keys(value).length === required.length &&
    required.every((key) => Object.hasOwn(value, key))
  );
}

function methodMap(value: unknown): value is Record<string, unknown> {
  return (
    record(value) && Object.keys(value).every((key) => methods.some((method) => method === key))
  );
}

function coordinate(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

function location(value: unknown): Location | null {
  if (!fields(value, ['path', 'line', 'column'])) return null;
  const { path, line, column } = value;
  if (typeof path !== 'string' || !coordinate(line) || !coordinate(column)) return null;
  try {
    if (repositoryRelativePath(path, 'invalid_input') !== path) return null;
  } catch {
    return null;
  }
  return { path, line, column };
}

function callbacks(value: unknown): Map<string, CallbackOperation> | null {
  if (!record(value)) return null;
  const result = new Map<string, CallbackOperation>();
  for (const callback of Object.keys(value).sort()) {
    const expressions = value[callback];
    if (!/^[A-Za-z0-9_.-]{1,128}$/.test(callback) || !record(expressions)) return null;
    for (const expression of Object.keys(expressions).sort()) {
      const item = expressions[expression];
      if (
        expression === '$ref' ||
        !expression.trim() ||
        unsafeCharacters(expression) ||
        !methodMap(item)
      )
        return null;
      for (const callbackMethod of methods) {
        if (!Object.hasOwn(item, callbackMethod)) continue;
        const operation = item[callbackMethod];
        if (!fields(operation, ['location'])) return null;
        const source = location(operation.location);
        if (!source) return null;
        const key = JSON.stringify([callback, expression, callbackMethod]);
        result.set(key, { callback, expression, callbackMethod, location: source });
      }
    }
  }
  return result;
}

function inventory(value: unknown): Map<string, Parent> | null {
  if (
    !fields(value, ['openapi', 'complete', 'resolved', 'paths']) ||
    value.complete !== true ||
    value.resolved !== true ||
    typeof value.openapi !== 'string' ||
    !/^3\.[01]\.\d+$/.test(value.openapi) ||
    !record(value.paths)
  )
    return null;
  const result = new Map<string, Parent>();
  for (const path of Object.keys(value.paths).sort()) {
    const item = value.paths[path];
    if (!/^\/[A-Za-z0-9_./{}~-]*$/.test(path) || !methodMap(item)) return null;
    for (const method of methods) {
      if (!Object.hasOwn(item, method)) continue;
      const operation = item[method];
      if (!fields(operation, ['location', 'callbacks'])) return null;
      const source = location(operation.location);
      const operations = callbacks(operation.callbacks);
      if (!source || !operations) return null;
      result.set(JSON.stringify([path, method]), { path, method, location: source, operations });
    }
  }
  return result;
}

/** Compare only explicit callback methods on parents present in both resolved inventories. */
export function compareOpenApiCallbackOperationLoss(
  before: unknown,
  after: unknown,
): {
  validatorVersion: typeof OPENAPI_CALLBACK_OPERATION_LOSS_VERSION;
} & (
  | { status: 'complete'; diagnostics: readonly Loss[] }
  | { status: 'inconclusive'; diagnostics: readonly [{ code: 'inconclusive' }] }
) {
  bound(before);
  bound(after);
  const validatorVersion = OPENAPI_CALLBACK_OPERATION_LOSS_VERSION;
  const previous = inventory(before);
  const current = inventory(after);
  if (!previous || !current)
    return { validatorVersion, status: 'inconclusive', diagnostics: [{ code: 'inconclusive' }] };

  const diagnostics: Loss[] = [];
  for (const [key, parent] of previous) {
    const retained = current.get(key);
    if (!retained) continue;
    for (const [identity, { location: beforeLocation, ...operation }] of parent.operations) {
      if (retained.operations.has(identity)) continue;
      diagnostics.push({
        code: 'removed-callback-operation',
        path: parent.path,
        method: parent.method,
        ...operation,
        beforeLocation,
        afterParentLocation: retained.location,
        evidenceLevel: 'static_tool',
      });
    }
  }
  return { validatorVersion, status: 'complete', diagnostics };
}
