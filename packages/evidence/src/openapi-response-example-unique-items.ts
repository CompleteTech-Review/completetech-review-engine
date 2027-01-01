/** Offline comparison of named inline JSON response examples against array uniqueItems. */
export const OPENAPI_RESPONSE_EXAMPLE_UNIQUE_ITEMS_VERSION = '1.0.0';
export const OPENAPI_RESPONSE_EXAMPLE_UNIQUE_ITEMS_MAX_ARRAY_ITEMS = 100;
export const OPENAPI_RESPONSE_EXAMPLE_UNIQUE_ITEMS_MAX_DIAGNOSTICS = 200;

const methods = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'] as const;
type Method = (typeof methods)[number];
type ExampleState = {
  path: string;
  method: Method;
  status: string;
  mediaType: string;
  exampleId: string;
  value: readonly unknown[];
};
type UniqueState = { path: string; method: Method; status: string; mediaType: string };

export type OpenApiResponseExampleUniqueItemsDiagnostic =
  | { code: 'inconclusive' }
  | {
      code: 'duplicate-response-example-array-items';
      path: string;
      method: Method;
      status: string;
      mediaType: string;
      exampleId: string;
      duplicateIndices: readonly (readonly [number, number])[];
      evidenceLevel: 'static_tool';
    };

export type OpenApiResponseExampleUniqueItemsResult = {
  validatorVersion: typeof OPENAPI_RESPONSE_EXAMPLE_UNIQUE_ITEMS_VERSION;
  status: 'complete' | 'inconclusive';
  diagnostics: readonly OpenApiResponseExampleUniqueItemsDiagnostic[];
  truncated?: true;
};

function record(value: unknown): value is Record<string, unknown> {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)
  );
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function bound(value: unknown): void {
  let count = 0;
  const active = new Set<object>();
  function visit(item: unknown, depth: number): void {
    if (++count > 20000 || depth > 16) throw new Error('invalid or oversized input');
    if (typeof item === 'string') {
      if (item.length > 512) throw new Error('invalid or oversized input');
      return;
    }
    if (
      item === null ||
      typeof item === 'boolean' ||
      (typeof item === 'number' && Number.isFinite(item))
    )
      return;
    if ((!record(item) && !Array.isArray(item)) || active.has(item))
      throw new Error('invalid or oversized input');
    active.add(item);
    const keys = Object.keys(item);
    if (
      keys.length > 1000 ||
      (Array.isArray(item) && (item.length > 1000 || keys.length !== item.length))
    ) {
      throw new Error('invalid or oversized input');
    }
    for (const key of keys) {
      if (key.length > 512) throw new Error('invalid or oversized input');
      visit((item as Record<string, unknown>)[key], depth + 1);
    }
    active.delete(item);
  }
  visit(value, 0);
}

function canonical(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  const item = value as Record<string, unknown>;
  return `{${Object.keys(item)
    .sort(compareStrings)
    .map((key) => `${JSON.stringify(key)}:${canonical(item[key])}`)
    .join(',')}}`;
}

function duplicatePairs(value: readonly unknown[]): readonly (readonly [number, number])[] {
  if (value.length > OPENAPI_RESPONSE_EXAMPLE_UNIQUE_ITEMS_MAX_ARRAY_ITEMS)
    throw new Error('invalid or oversized input');
  const seen = new Map<string, number>();
  const pairs: (readonly [number, number])[] = [];
  value.forEach((item, index) => {
    const key = canonical(item);
    const first = seen.get(key);
    if (first === undefined) seen.set(key, index);
    else pairs.push([first, index]);
  });
  return pairs;
}

function inconclusive(): OpenApiResponseExampleUniqueItemsResult {
  return {
    validatorVersion: OPENAPI_RESPONSE_EXAMPLE_UNIQUE_ITEMS_VERSION,
    status: 'inconclusive',
    diagnostics: [{ code: 'inconclusive' }],
  };
}

function extract(
  document: unknown,
): { examples: Map<string, ExampleState>; unique: Map<string, UniqueState> } | null {
  if (
    !record(document) ||
    typeof document.openapi !== 'string' ||
    !/^3\.(0|1)\.\d+$/.test(document.openapi) ||
    !record(document.paths)
  )
    return null;
  const examples = new Map<string, ExampleState>();
  const unique = new Map<string, UniqueState>();
  for (const path of Object.keys(document.paths).sort(compareStrings)) {
    const pathItem = document.paths[path];
    if (!path.startsWith('/') || !record(pathItem)) return null;
    for (const method of methods) {
      if (!Object.hasOwn(pathItem, method)) continue;
      const operation = pathItem[method];
      if (!record(operation) || !record(operation.responses)) return null;
      for (const status of Object.keys(operation.responses).sort(compareStrings)) {
        if (!/^[1-5][0-9]{2}$/.test(status)) return null;
        const response = operation.responses[status];
        if (!record(response)) return null;
        if (response.content === undefined) continue;
        if (!record(response.content)) return null;
        for (const mediaType of Object.keys(response.content).sort(compareStrings)) {
          const media = response.content[mediaType];
          if (!record(media)) return null;
          const identity = JSON.stringify([path, method, status, mediaType]);
          if (media.schema !== undefined) {
            if (!record(media.schema)) return null;
            const schema = media.schema;
            if (schema.type === 'array' && schema.uniqueItems === true) {
              if (
                Object.keys(schema).some(
                  (key) =>
                    ![
                      'type',
                      'items',
                      'uniqueItems',
                      'minItems',
                      'maxItems',
                      'title',
                      'description',
                    ].includes(key),
                )
              )
                return null;
              if (schema.items !== undefined && !record(schema.items)) return null;
              unique.set(identity, { path, method, status, mediaType });
            } else if (schema.uniqueItems !== undefined && typeof schema.uniqueItems !== 'boolean')
              return null;
          }
          if (media.examples === undefined) continue;
          if (!record(media.examples)) return null;
          for (const exampleId of Object.keys(media.examples).sort(compareStrings)) {
            const example = media.examples[exampleId];
            if (!record(example) || !Object.hasOwn(example, 'value')) return null;
            const value = example.value;
            if (!Array.isArray(value)) continue;
            const key = JSON.stringify([identity, exampleId]);
            examples.set(key, { path, method, status, mediaType, exampleId, value });
          }
        }
      }
    }
  }
  return { examples, unique };
}

/** Reports newly introduced duplicate pairs in named inline array response examples. */
export function compareOpenApiResponseExampleUniqueItems(
  before: unknown,
  after: unknown,
): OpenApiResponseExampleUniqueItemsResult {
  bound(before);
  bound(after);
  const oldState = extract(before);
  const newState = extract(after);
  if (!oldState || !newState) return inconclusive();
  const diagnostics: OpenApiResponseExampleUniqueItemsDiagnostic[] = [];
  for (const [key, current] of newState.examples) {
    const responseKey = JSON.stringify([
      current.path,
      current.method,
      current.status,
      current.mediaType,
    ]);
    if (!newState.unique.has(responseKey)) continue;
    const prior = oldState.examples.get(key);
    const oldResponseKey = prior
      ? JSON.stringify([prior.path, prior.method, prior.status, prior.mediaType])
      : '';
    const oldPairs = new Set(
      prior && oldState.unique.has(oldResponseKey)
        ? duplicatePairs(prior.value).map((pair) => `${pair[0]}:${pair[1]}`)
        : [],
    );
    const added = duplicatePairs(current.value).filter(
      (pair) => !oldPairs.has(`${pair[0]}:${pair[1]}`),
    );
    if (added.length)
      diagnostics.push({
        code: 'duplicate-response-example-array-items',
        path: current.path,
        method: current.method,
        status: current.status,
        mediaType: current.mediaType,
        exampleId: current.exampleId,
        duplicateIndices: added,
        evidenceLevel: 'static_tool',
      });
  }
  if (diagnostics.length > OPENAPI_RESPONSE_EXAMPLE_UNIQUE_ITEMS_MAX_DIAGNOSTICS) {
    return {
      validatorVersion: OPENAPI_RESPONSE_EXAMPLE_UNIQUE_ITEMS_VERSION,
      status: 'complete',
      diagnostics: diagnostics.slice(0, OPENAPI_RESPONSE_EXAMPLE_UNIQUE_ITEMS_MAX_DIAGNOSTICS),
      truncated: true,
    };
  }
  return {
    validatorVersion: OPENAPI_RESPONSE_EXAMPLE_UNIQUE_ITEMS_VERSION,
    status: 'complete',
    diagnostics,
  };
}
