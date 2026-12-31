import {
  diffProtobufRpcs,
  type ProtobufRpcMethod,
  type ProtobufService,
  type ProtobufServiceInventory,
  type ProtobufSourceRef,
} from './protobuf-rpc-delta.js';

export type { ProtobufSourceRef };

/** Offline comparison of caller-decoded google.api.http bindings. */
export const PROTOBUF_RPC_HTTP_BINDING_LOSS_VERSION = '1.0.0';

export interface ProtobufRpcHttpBinding {
  readonly verb: string;
  readonly path: string;
  readonly body: string;
  readonly source?: ProtobufSourceRef;
}

export interface ProtobufRpcHttpMethod extends ProtobufRpcMethod {
  readonly primaryHttpBinding?: ProtobufRpcHttpBinding;
  readonly additionalHttpBindings?: readonly ProtobufRpcHttpBinding[];
}

export interface ProtobufRpcHttpService extends Omit<ProtobufService, 'methods'> {
  readonly methods: readonly ProtobufRpcHttpMethod[];
}

export interface ProtobufRpcHttpInventory extends Omit<ProtobufServiceInventory, 'services'> {
  readonly services: readonly ProtobufRpcHttpService[];
}

export type ProtobufRpcHttpBindingLossDiagnostic =
  | {
      readonly code: 'removed-binding';
      readonly fullName: string;
      readonly methodName: string;
      readonly verb: string;
      readonly path: string;
      readonly body: string;
      readonly beforeSource: ProtobufSourceRef;
      readonly afterSource: ProtobufSourceRef;
      readonly evidenceLevel: 'static_tool';
    }
  | {
      readonly code: 'changed-body-selector';
      readonly fullName: string;
      readonly methodName: string;
      readonly verb: string;
      readonly path: string;
      readonly beforeBody: string;
      readonly afterBody: string;
      readonly beforeSource: ProtobufSourceRef;
      readonly afterSource: ProtobufSourceRef;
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

export interface ProtobufRpcHttpBindingLossResult {
  readonly validatorVersion: typeof PROTOBUF_RPC_HTTP_BINDING_LOSS_VERSION;
  readonly status: 'compared' | 'inconclusive';
  readonly diagnostics: readonly ProtobufRpcHttpBindingLossDiagnostic[];
}

const compareText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const invalid = (): never => {
  throw new Error('invalid normalized input');
};
const MAX_BINDINGS = 10_000;
const hasControl = (value: string): boolean =>
  [...value].some((character) => {
    const code = character.charCodeAt(0);
    return code <= 0x20 || code === 0x7f;
  });
const isObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

function validateBinding(raw: unknown): ProtobufRpcHttpBinding {
  if (!isObject(raw)) return invalid();
  const { verb, path, body, source } = raw;
  if (
    typeof verb !== 'string' ||
    !/^[A-Z][A-Z0-9-]{0,15}$/.test(verb) ||
    typeof path !== 'string' ||
    path.length < 2 ||
    path.length > 2048 ||
    !path.startsWith('/') ||
    /[?#]/.test(path) ||
    hasControl(path) ||
    typeof body !== 'string' ||
    body.length > 256 ||
    hasControl(body)
  )
    return invalid();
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
    return { verb, path, body, source: { file: source.file, line: source.line } };
  }
  return { verb, path, body };
}

function getBindings(method: ProtobufRpcHttpMethod): ProtobufRpcHttpBinding[] {
  const rawAdditional = method.additionalHttpBindings ?? [];
  if (!Array.isArray(rawAdditional) || rawAdditional.length > 1000) return invalid();
  const all: ProtobufRpcHttpBinding[] = [];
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

const routeKey = (binding: ProtobufRpcHttpBinding): string => `${binding.verb}\0${binding.path}`;
const sameSignature = (a: ProtobufRpcHttpMethod, b: ProtobufRpcHttpMethod): boolean =>
  a.requestType === b.requestType &&
  a.responseType === b.responseType &&
  (a.clientStreaming ?? false) === (b.clientStreaming ?? false) &&
  (a.serverStreaming ?? false) === (b.serverStreaming ?? false);

/** Caller must authenticate and bind both decoded inventories to the intended revisions. */
export function diffProtobufRpcHttpBindingLoss(input: {
  readonly before: ProtobufRpcHttpInventory;
  readonly after: ProtobufRpcHttpInventory;
}): ProtobufRpcHttpBindingLossResult {
  if (!isObject(input)) return invalid();
  // The RPC comparator is the canonical bounded validator for service and method identities.
  diffProtobufRpcs(input);
  const before = input.before;
  const after = input.after;
  for (const inventory of [before, after]) {
    let totalBindings = 0;
    for (const svc of inventory.services) {
      for (const rpc of svc.methods) {
        totalBindings += getBindings(rpc).length;
        if (totalBindings > MAX_BINDINGS) return invalid();
      }
    }
  }

  const diagnostics: ProtobufRpcHttpBindingLossDiagnostic[] = [];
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
      const canReportRemoval = after.status === 'complete' && !newService.incomplete;
      for (const oldBinding of oldBindings) {
        const newBinding = newer.get(routeKey(oldBinding));
        if (newBinding) {
          if (
            oldBinding.body !== newBinding.body &&
            before.status === 'complete' &&
            !oldService.incomplete &&
            oldBinding.source &&
            newBinding.source
          ) {
            diagnostics.push({
              code: 'changed-body-selector',
              fullName,
              methodName,
              verb: oldBinding.verb,
              path: oldBinding.path,
              beforeBody: oldBinding.body,
              afterBody: newBinding.body,
              beforeSource: oldBinding.source,
              afterSource: newBinding.source,
              evidenceLevel: 'static_tool',
            });
          }
        } else if (canReportRemoval && oldBinding.source && newMethod.source) {
          diagnostics.push({
            code: 'removed-binding',
            fullName,
            methodName,
            verb: oldBinding.verb,
            path: oldBinding.path,
            body: oldBinding.body,
            beforeSource: oldBinding.source,
            afterSource: newMethod.source,
            evidenceLevel: 'static_tool',
          });
        }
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
    validatorVersion: PROTOBUF_RPC_HTTP_BINDING_LOSS_VERSION,
    status: inconclusive ? 'inconclusive' : 'compared',
    diagnostics,
  };
}
