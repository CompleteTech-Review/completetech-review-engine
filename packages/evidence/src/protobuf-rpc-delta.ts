import type { ProtobufInventoryStatus, ProtobufSourceRef } from './protobuf-field-delta.js';

export type { ProtobufInventoryStatus, ProtobufSourceRef };

/** Comparison of caller-normalized protobuf service method inventories; no files or tools are run. */
export const PROTOBUF_RPC_DELTA_VERSION = '1.0.0';

export interface ProtobufRpcMethod {
  readonly name: string;
  readonly requestType: string;
  readonly responseType: string;
  readonly clientStreaming?: boolean;
  readonly serverStreaming?: boolean;
  readonly source?: ProtobufSourceRef;
}

export interface ProtobufService {
  readonly fullName: string;
  readonly methods: readonly ProtobufRpcMethod[];
  readonly incomplete?: boolean;
  readonly source?: ProtobufSourceRef;
}

export interface ProtobufServiceInventory {
  readonly status: ProtobufInventoryStatus;
  readonly services: readonly ProtobufService[];
}

export type ProtobufRpcDiagnostic =
  | {
      readonly code: 'removed-method';
      readonly fullName: string;
      readonly methodName: string;
      readonly requestType: string;
      readonly responseType: string;
      readonly clientStreaming: boolean;
      readonly serverStreaming: boolean;
      readonly beforeSource?: ProtobufSourceRef;
      readonly evidenceLevel: 'static_tool';
    }
  | {
      readonly code: 'changed-request-type' | 'changed-response-type';
      readonly fullName: string;
      readonly methodName: string;
      readonly beforeType: string;
      readonly afterType: string;
      readonly beforeSource?: ProtobufSourceRef;
      readonly afterSource?: ProtobufSourceRef;
      readonly evidenceLevel: 'static_tool';
    }
  | {
      readonly code: 'changed-client-streaming' | 'changed-server-streaming';
      readonly fullName: string;
      readonly methodName: string;
      readonly beforeStreaming: boolean;
      readonly afterStreaming: boolean;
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
      readonly source?: ProtobufSourceRef;
      readonly evidenceLevel: 'static_tool';
    };

export interface ProtobufRpcAddition {
  readonly fullName: string;
  readonly methodName: string;
  readonly requestType: string;
  readonly responseType: string;
  readonly clientStreaming: boolean;
  readonly serverStreaming: boolean;
  readonly afterSource?: ProtobufSourceRef;
  readonly evidenceLevel: 'static_tool';
}

export interface ProtobufRpcDeltaResult {
  readonly validatorVersion: typeof PROTOBUF_RPC_DELTA_VERSION;
  readonly status: 'compared' | 'inconclusive';
  readonly diagnostics: readonly ProtobufRpcDiagnostic[];
  readonly additions: readonly ProtobufRpcAddition[];
}

interface NormalizedMethod {
  readonly name: string;
  readonly requestType: string;
  readonly responseType: string;
  readonly clientStreaming: boolean;
  readonly serverStreaming: boolean;
  readonly source?: ProtobufSourceRef;
}

interface NormalizedService {
  readonly fullName: string;
  readonly methods: Map<string, NormalizedMethod>;
  readonly incomplete: boolean;
  readonly source?: ProtobufSourceRef;
}

interface NormalizedServiceInventory {
  readonly status: ProtobufInventoryStatus;
  readonly services: Map<string, NormalizedService>;
}

const MAX_SERVICES = 1000;
const MAX_METHODS = 10000;

const FULL_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*$/;
const METHOD_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
const SOURCE_FILE_RE = /^[A-Za-z0-9_-][A-Za-z0-9_.-]*(?:\/[A-Za-z0-9_-][A-Za-z0-9_.-]*)*$/;

const invalid = (): never => {
  throw new Error('invalid normalized input');
};

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

const compareStrings = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function normalizeSource(value: unknown): ProtobufSourceRef | undefined {
  if (value === undefined) return undefined;
  if (!isPlainObject(value)) return invalid();
  const { file, line } = value;
  if (
    typeof file !== 'string' ||
    file.length === 0 ||
    file.length > 512 ||
    !SOURCE_FILE_RE.test(file) ||
    typeof line !== 'number' ||
    !Number.isSafeInteger(line) ||
    line < 1
  ) {
    return invalid();
  }
  return { file, line };
}

function normalizeMethod(raw: unknown): NormalizedMethod {
  if (!isPlainObject(raw)) return invalid();
  const { name, requestType, responseType, clientStreaming, serverStreaming, source } = raw;
  if (
    typeof name !== 'string' ||
    !METHOD_NAME_RE.test(name) ||
    typeof requestType !== 'string' ||
    requestType.length === 0 ||
    requestType.length > 256 ||
    !FULL_NAME_RE.test(requestType) ||
    typeof responseType !== 'string' ||
    responseType.length === 0 ||
    responseType.length > 256 ||
    !FULL_NAME_RE.test(responseType) ||
    (clientStreaming !== undefined && typeof clientStreaming !== 'boolean') ||
    (serverStreaming !== undefined && typeof serverStreaming !== 'boolean')
  ) {
    return invalid();
  }
  const cleanSource = normalizeSource(source);
  const base = {
    name,
    requestType,
    responseType,
    clientStreaming: clientStreaming ?? false,
    serverStreaming: serverStreaming ?? false,
  };
  return cleanSource ? { ...base, source: cleanSource } : base;
}

function normalizeInventory(raw: unknown): NormalizedServiceInventory {
  if (!isPlainObject(raw)) return invalid();
  const { status, services } = raw;
  if (status !== 'complete' && status !== 'incomplete' && status !== 'unknown') return invalid();
  if (!Array.isArray(services) || services.length > MAX_SERVICES) return invalid();

  const serviceMap = new Map<string, NormalizedService>();
  let totalMethods = 0;

  for (let i = 0; i < services.length; i++) {
    if (!(i in services)) return invalid();
    const rawService = services[i];
    if (!isPlainObject(rawService)) return invalid();
    const { fullName, methods, incomplete, source } = rawService;
    if (
      typeof fullName !== 'string' ||
      fullName.length === 0 ||
      fullName.length > 256 ||
      !FULL_NAME_RE.test(fullName) ||
      !Array.isArray(methods) ||
      (incomplete !== undefined && typeof incomplete !== 'boolean')
    ) {
      return invalid();
    }
    if (serviceMap.has(fullName)) return invalid();

    totalMethods += methods.length;
    if (totalMethods > MAX_METHODS) return invalid();

    const methodMap = new Map<string, NormalizedMethod>();
    for (let j = 0; j < methods.length; j++) {
      if (!(j in methods)) return invalid();
      const cleanMethod = normalizeMethod(methods[j]);
      if (methodMap.has(cleanMethod.name)) return invalid();
      methodMap.set(cleanMethod.name, cleanMethod);
    }

    const cleanSource = normalizeSource(source);
    serviceMap.set(
      fullName,
      cleanSource
        ? { fullName, methods: methodMap, incomplete: incomplete ?? false, source: cleanSource }
        : { fullName, methods: methodMap, incomplete: incomplete ?? false },
    );
  }

  return { status, services: serviceMap };
}

/** Caller must authenticate and bind both inventories to the intended revisions. */
export function diffProtobufRpcs(input: {
  readonly before: ProtobufServiceInventory;
  readonly after: ProtobufServiceInventory;
}): ProtobufRpcDeltaResult {
  if (!isPlainObject(input)) return invalid();
  const before = normalizeInventory(input.before);
  const after = normalizeInventory(input.after);

  const diagnostics: ProtobufRpcDiagnostic[] = [];
  const additions: ProtobufRpcAddition[] = [];
  let inconclusive = false;

  if (before.status !== 'complete') {
    inconclusive = true;
    diagnostics.push({
      code: before.status === 'unknown' ? 'inventory-unknown' : 'inventory-incomplete',
      side: 'before',
      evidenceLevel: 'static_tool',
    });
  }
  if (after.status !== 'complete') {
    inconclusive = true;
    diagnostics.push({
      code: after.status === 'unknown' ? 'inventory-unknown' : 'inventory-incomplete',
      side: 'after',
      evidenceLevel: 'static_tool',
    });
  }

  const retainedNames = [...before.services.keys()]
    .filter((name) => after.services.has(name))
    .sort(compareStrings);

  for (const fullName of retainedNames) {
    const oldService = before.services.get(fullName)!;
    const newService = after.services.get(fullName)!;

    if (oldService.incomplete) {
      inconclusive = true;
      diagnostics.push({
        code: 'incomplete-service',
        fullName,
        side: 'before',
        ...(oldService.source ? { source: oldService.source } : {}),
        evidenceLevel: 'static_tool',
      });
    }
    if (newService.incomplete) {
      inconclusive = true;
      diagnostics.push({
        code: 'incomplete-service',
        fullName,
        side: 'after',
        ...(newService.source ? { source: newService.source } : {}),
        evidenceLevel: 'static_tool',
      });
    }

    const beforeComplete = before.status === 'complete' && !oldService.incomplete;
    const afterComplete = after.status === 'complete' && !newService.incomplete;

    const oldMethodNames = [...oldService.methods.keys()].sort(compareStrings);
    for (const methodName of oldMethodNames) {
      const oldMethod = oldService.methods.get(methodName)!;
      const newMethod = newService.methods.get(methodName);
      if (newMethod) {
        const sources = {
          ...(oldMethod.source ? { beforeSource: oldMethod.source } : {}),
          ...(newMethod.source ? { afterSource: newMethod.source } : {}),
        };
        if (oldMethod.requestType !== newMethod.requestType) {
          diagnostics.push({
            code: 'changed-request-type',
            fullName,
            methodName,
            beforeType: oldMethod.requestType,
            afterType: newMethod.requestType,
            ...sources,
            evidenceLevel: 'static_tool',
          });
        }
        if (oldMethod.responseType !== newMethod.responseType) {
          diagnostics.push({
            code: 'changed-response-type',
            fullName,
            methodName,
            beforeType: oldMethod.responseType,
            afterType: newMethod.responseType,
            ...sources,
            evidenceLevel: 'static_tool',
          });
        }
        if (oldMethod.clientStreaming !== newMethod.clientStreaming) {
          diagnostics.push({
            code: 'changed-client-streaming',
            fullName,
            methodName,
            beforeStreaming: oldMethod.clientStreaming,
            afterStreaming: newMethod.clientStreaming,
            ...sources,
            evidenceLevel: 'static_tool',
          });
        }
        if (oldMethod.serverStreaming !== newMethod.serverStreaming) {
          diagnostics.push({
            code: 'changed-server-streaming',
            fullName,
            methodName,
            beforeStreaming: oldMethod.serverStreaming,
            afterStreaming: newMethod.serverStreaming,
            ...sources,
            evidenceLevel: 'static_tool',
          });
        }
      } else if (afterComplete) {
        diagnostics.push({
          code: 'removed-method',
          fullName,
          methodName,
          requestType: oldMethod.requestType,
          responseType: oldMethod.responseType,
          clientStreaming: oldMethod.clientStreaming,
          serverStreaming: oldMethod.serverStreaming,
          ...(oldMethod.source ? { beforeSource: oldMethod.source } : {}),
          evidenceLevel: 'static_tool',
        });
      }
    }

    if (beforeComplete) {
      const newMethodNames = [...newService.methods.keys()].sort(compareStrings);
      for (const methodName of newMethodNames) {
        if (!oldService.methods.has(methodName)) {
          const newMethod = newService.methods.get(methodName)!;
          additions.push({
            fullName,
            methodName,
            requestType: newMethod.requestType,
            responseType: newMethod.responseType,
            clientStreaming: newMethod.clientStreaming,
            serverStreaming: newMethod.serverStreaming,
            ...(newMethod.source ? { afterSource: newMethod.source } : {}),
            evidenceLevel: 'static_tool',
          });
        }
      }
    }
  }

  return {
    validatorVersion: PROTOBUF_RPC_DELTA_VERSION,
    status: inconclusive ? 'inconclusive' : 'compared',
    diagnostics,
    additions,
  };
}
