import {
  diffProtobufRpcs,
  type ProtobufRpcMethod,
  type ProtobufService,
  type ProtobufServiceInventory,
  type ProtobufSourceRef,
} from './protobuf-rpc-delta.js';

export type { ProtobufSourceRef };

/** Offline comparison of caller-decoded google.api.http response_body selectors. */
export const PROTOBUF_HTTP_RESPONSE_SELECTOR_VERSION = '1.0.0';

export interface ProtobufHttpResponseBinding {
  readonly verb: string;
  readonly path: string;
  readonly body?: string;
  readonly responseBody?: string;
  readonly source?: ProtobufSourceRef;
}

export interface ProtobufHttpResponseMethod extends ProtobufRpcMethod {
  readonly primaryHttpBinding?: ProtobufHttpResponseBinding;
  readonly additionalHttpBindings?: readonly ProtobufHttpResponseBinding[];
}

export interface ProtobufHttpResponseService extends Omit<ProtobufService, 'methods'> {
  readonly methods: readonly ProtobufHttpResponseMethod[];
}

export interface ProtobufHttpResponseInventory extends Omit<ProtobufServiceInventory, 'services'> {
  readonly services: readonly ProtobufHttpResponseService[];
}

export type ProtobufHttpResponseSelectorChangeKind =
  'whole-to-field' | 'field-to-whole' | 'field-to-field';

export type ProtobufHttpResponseSelectorDiagnostic =
  | {
      readonly code: 'changed-response-body-selector';
      readonly changeKind: ProtobufHttpResponseSelectorChangeKind;
      readonly fullName: string;
      readonly methodName: string;
      readonly verb: string;
      readonly path: string;
      readonly beforeResponseBody: string;
      readonly afterResponseBody: string;
      readonly beforeSource?: ProtobufSourceRef;
      readonly afterSource?: ProtobufSourceRef;
      readonly evidenceLevel: 'static_tool';
    }
  | {
      readonly code: 'inventory-incomplete' | 'inventory-unknown';
      readonly side: 'before' | 'after';
      readonly evidenceLevel: 'static_tool';
    }
  | {
      readonly code: 'incomplete-service';
      readonly fullName: string;
      readonly side: 'before' | 'after';
      readonly evidenceLevel: 'static_tool';
    };

export interface ProtobufHttpResponseSelectorResult {
  readonly validatorVersion: typeof PROTOBUF_HTTP_RESPONSE_SELECTOR_VERSION;
  readonly status: 'compared' | 'inconclusive';
  readonly diagnostics: readonly ProtobufHttpResponseSelectorDiagnostic[];
}

interface NormalizedBinding {
  readonly verb: string;
  readonly path: string;
  readonly body: string;
  readonly responseBody: string;
  readonly source?: ProtobufSourceRef;
}

const compareText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const invalid = (): never => {
  throw new Error('invalid normalized input');
};
const MAX_BINDINGS = 10_000;
const MAX_ADDITIONAL_BINDINGS = 1000;
const MAX_SELECTOR_LENGTH = 256;
const hasControl = (value: string): boolean =>
  [...value].some((character) => {
    const code = character.charCodeAt(0);
    return code <= 0x20 || code === 0x7f;
  });
const isObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

function normalizeSelector(raw: unknown): string {
  if (raw === undefined) return '';
  if (typeof raw !== 'string' || raw.length > MAX_SELECTOR_LENGTH || hasControl(raw))
    return invalid();
  return raw;
}

function validateBinding(raw: unknown): NormalizedBinding {
  if (!isObject(raw)) return invalid();
  const { verb, path, body, responseBody, source } = raw;
  if (
    typeof verb !== 'string' ||
    !/^[A-Z][A-Z0-9-]{0,15}$/.test(verb) ||
    typeof path !== 'string' ||
    path.length < 2 ||
    path.length > 2048 ||
    !path.startsWith('/') ||
    /[?#]/.test(path) ||
    hasControl(path)
  )
    return invalid();
  const normalizedBody = normalizeSelector(body);
  const normalizedResponseBody = normalizeSelector(responseBody);
  if (source !== undefined) {
    if (
      !isObject(source) ||
      typeof source.file !== 'string' ||
      source.file.length === 0 ||
      source.file.length > 512 ||
      !/^[A-Za-z0-9_-][A-Za-z0-9_.-]*(?:\/[A-Za-z0-9_-][A-Za-z0-9_.-]*)*$/.test(source.file) ||
      typeof source.line !== 'number' ||
      !Number.isSafeInteger(source.line) ||
      source.line < 1
    )
      return invalid();
    return {
      verb,
      path,
      body: normalizedBody,
      responseBody: normalizedResponseBody,
      source: { file: source.file, line: source.line },
    };
  }
  return { verb, path, body: normalizedBody, responseBody: normalizedResponseBody };
}

function getBindings(method: ProtobufHttpResponseMethod): NormalizedBinding[] {
  const rawAdditional = method.additionalHttpBindings ?? [];
  if (!Array.isArray(rawAdditional) || rawAdditional.length > MAX_ADDITIONAL_BINDINGS)
    return invalid();
  const all: NormalizedBinding[] = [];
  if (method.primaryHttpBinding !== undefined) all.push(validateBinding(method.primaryHttpBinding));
  for (let i = 0; i < rawAdditional.length; i++) {
    if (!(i in rawAdditional)) return invalid();
    all.push(validateBinding(rawAdditional[i]));
  }
  const routes = new Set<string>();
  for (const item of all) {
    const key = `${item.verb}\0${item.path}`;
    if (routes.has(key)) return invalid();
    routes.add(key);
  }
  return all;
}

const routeKey = (binding: NormalizedBinding): string => `${binding.verb}\0${binding.path}`;
const sameSignature = (a: ProtobufHttpResponseMethod, b: ProtobufHttpResponseMethod): boolean =>
  a.requestType === b.requestType &&
  a.responseType === b.responseType &&
  (a.clientStreaming ?? false) === (b.clientStreaming ?? false) &&
  (a.serverStreaming ?? false) === (b.serverStreaming ?? false);

const classifyChange = (
  beforeResponseBody: string,
  afterResponseBody: string,
): ProtobufHttpResponseSelectorChangeKind => {
  if (beforeResponseBody === '') return 'whole-to-field';
  if (afterResponseBody === '') return 'field-to-whole';
  return 'field-to-field';
};

/** Caller must authenticate and bind both decoded inventories to the intended revisions. */
export function diffProtobufHttpResponseSelectors(input: {
  readonly before: ProtobufHttpResponseInventory;
  readonly after: ProtobufHttpResponseInventory;
}): ProtobufHttpResponseSelectorResult {
  if (!isObject(input)) return invalid();
  // The RPC comparator is the canonical bounded validator for service and method identities.
  diffProtobufRpcs(input);
  const { before, after } = input;
  for (const inventory of [before, after]) {
    let totalBindings = 0;
    for (const svc of inventory.services) {
      for (const rpc of svc.methods) {
        totalBindings += getBindings(rpc).length;
        if (totalBindings > MAX_BINDINGS) return invalid();
      }
    }
  }

  const diagnostics: ProtobufHttpResponseSelectorDiagnostic[] = [];
  let inconclusive = false;
  for (const [side, inventory] of [
    ['before', before],
    ['after', after],
  ] as const) {
    if (inventory.status !== 'complete') {
      inconclusive = true;
      diagnostics.push({
        code: inventory.status === 'unknown' ? 'inventory-unknown' : 'inventory-incomplete',
        side,
        evidenceLevel: 'static_tool',
      });
    }
  }

  const beforeServices = new Map(before.services.map((svc) => [svc.fullName, svc]));
  const afterServices = new Map(after.services.map((svc) => [svc.fullName, svc]));
  for (const fullName of [...beforeServices.keys()]
    .filter((name) => afterServices.has(name))
    .sort(compareText)) {
    const oldService = beforeServices.get(fullName)!;
    const newService = afterServices.get(fullName)!;
    for (const [side, svc] of [
      ['before', oldService],
      ['after', newService],
    ] as const) {
      if (svc.incomplete) {
        inconclusive = true;
        diagnostics.push({
          code: 'incomplete-service',
          fullName,
          side,
          evidenceLevel: 'static_tool',
        });
      }
    }
    const oldMethods = new Map(oldService.methods.map((rpc) => [rpc.name, rpc]));
    const newMethods = new Map(newService.methods.map((rpc) => [rpc.name, rpc]));
    for (const methodName of [...oldMethods.keys()]
      .filter((name) => newMethods.has(name))
      .sort(compareText)) {
      const oldMethod = oldMethods.get(methodName)!;
      const newMethod = newMethods.get(methodName)!;
      if (!sameSignature(oldMethod, newMethod)) continue;
      const oldBindings = getBindings(oldMethod);
      const newBindings = getBindings(newMethod);
      const newer = new Map(newBindings.map((binding) => [routeKey(binding), binding]));
      for (const oldBinding of oldBindings) {
        const newBinding = newer.get(routeKey(oldBinding));
        if (!newBinding || oldBinding.responseBody === newBinding.responseBody) continue;
        diagnostics.push({
          code: 'changed-response-body-selector',
          changeKind: classifyChange(oldBinding.responseBody, newBinding.responseBody),
          fullName,
          methodName,
          verb: oldBinding.verb,
          path: oldBinding.path,
          beforeResponseBody: oldBinding.responseBody,
          afterResponseBody: newBinding.responseBody,
          ...(oldBinding.source ? { beforeSource: oldBinding.source } : {}),
          ...(newBinding.source ? { afterSource: newBinding.source } : {}),
          evidenceLevel: 'static_tool',
        });
      }
    }
  }

  diagnostics.sort((a, b) => {
    const aa =
      'fullName' in a
        ? `${a.fullName}\0${'methodName' in a ? a.methodName : ''}\0${a.code}\0${'verb' in a ? a.verb : ''}\0${'path' in a ? a.path : ''}`
        : `\0${a.side}\0${a.code}`;
    const bb =
      'fullName' in b
        ? `${b.fullName}\0${'methodName' in b ? b.methodName : ''}\0${b.code}\0${'verb' in b ? b.verb : ''}\0${'path' in b ? b.path : ''}`
        : `\0${b.side}\0${b.code}`;
    return compareText(aa, bb);
  });

  return {
    validatorVersion: PROTOBUF_HTTP_RESPONSE_SELECTOR_VERSION,
    status: inconclusive ? 'inconclusive' : 'compared',
    diagnostics,
  };
}
