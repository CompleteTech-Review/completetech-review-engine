import {
  diffProtobufRpcs,
  type ProtobufRpcMethod,
  type ProtobufService,
  type ProtobufServiceInventory,
} from './protobuf-rpc-delta.js';

/** Offline check of explicit HTTP path variable field paths against request descriptors. */
export const PROTOBUF_HTTP_PATH_FIELD_TYPE_VERSION = '1.0.0';

export interface ProtobufHttpPathVariable {
  readonly name: string;
  readonly fieldPath: string;
}

export interface ProtobufHttpPathBinding {
  readonly verb: string;
  readonly path: string;
  readonly body: string;
  readonly pathVariables?: readonly ProtobufHttpPathVariable[];
}

export interface ProtobufHttpPathMethod extends ProtobufRpcMethod {
  readonly primaryHttpBinding?: ProtobufHttpPathBinding;
  readonly additionalHttpBindings?: readonly ProtobufHttpPathBinding[];
}

export interface ProtobufHttpPathService extends Omit<ProtobufService, 'methods'> {
  readonly methods: readonly ProtobufHttpPathMethod[];
}

export interface ProtobufHttpPathRpcInventory extends Omit<ProtobufServiceInventory, 'services'> {
  readonly services: readonly ProtobufHttpPathService[];
}

export interface ProtobufMessageField {
  readonly name: string;
  readonly kind: 'scalar' | 'message';
  readonly repeated?: boolean;
  readonly messageType?: string;
}

export interface ProtobufMessageDescriptor {
  readonly fullName: string;
  readonly fields: readonly ProtobufMessageField[];
}

export interface ProtobufMessageInventory {
  readonly status: 'complete' | 'incomplete' | 'unknown';
  readonly messages: readonly ProtobufMessageDescriptor[];
}

export interface ProtobufHttpPathFieldTypeSnapshot {
  readonly rpc: ProtobufHttpPathRpcInventory;
  readonly messages: ProtobufMessageInventory;
}

export type ProtobufHttpPathFieldTypeDiagnostic =
  | {
      readonly code: 'missing-field' | 'repeated-field' | 'incompatible-field';
      readonly fullName: string;
      readonly methodName: string;
      readonly verb: string;
      readonly path: string;
      readonly fieldPath: string;
      readonly segment: string;
      readonly evidenceLevel: 'static_tool';
    }
  | {
      readonly code: 'descriptor-unresolved';
      readonly fullName: string;
      readonly methodName: string;
      readonly verb: string;
      readonly path: string;
      readonly fieldPath: string;
      readonly evidenceLevel: 'static_tool';
    }
  | {
      readonly code: 'inventory-incomplete' | 'inventory-unknown';
      readonly side: 'before' | 'after';
      readonly evidenceLevel: 'static_tool';
    };

export interface ProtobufHttpPathFieldTypeResult {
  readonly validatorVersion: typeof PROTOBUF_HTTP_PATH_FIELD_TYPE_VERSION;
  readonly status: 'compared' | 'inconclusive';
  readonly diagnostics: readonly ProtobufHttpPathFieldTypeDiagnostic[];
}

const invalid = (): never => {
  throw new Error('invalid normalized input');
};
const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const isObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
const FULL_NAME = /^[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*$/;
const MAX_PATH_DEPTH = 16;

function validateSnapshot(raw: unknown): ProtobufHttpPathFieldTypeSnapshot {
  if (!isObject(raw) || !isObject(raw.messages)) return invalid();
  const rpc = raw.rpc as ProtobufHttpPathRpcInventory;
  diffProtobufRpcs({ before: rpc, after: rpc } as never);
  const messages = raw.messages;
  if (
    (messages.status !== 'complete' &&
      messages.status !== 'incomplete' &&
      messages.status !== 'unknown') ||
    !Array.isArray(messages.messages) ||
    messages.messages.length > 10_000
  )
    return invalid();
  const names = new Set<string>();
  let fieldCount = 0;
  for (const descriptor of messages.messages) {
    if (
      !isObject(descriptor) ||
      typeof descriptor.fullName !== 'string' ||
      !FULL_NAME.test(descriptor.fullName) ||
      !Array.isArray(descriptor.fields) ||
      names.has(descriptor.fullName)
    )
      return invalid();
    names.add(descriptor.fullName);
    const fields = new Set<string>();
    fieldCount += descriptor.fields.length;
    if (fieldCount > 100_000) return invalid();
    for (const field of descriptor.fields) {
      if (
        !isObject(field) ||
        typeof field.name !== 'string' ||
        !IDENTIFIER.test(field.name) ||
        fields.has(field.name) ||
        (field.kind !== 'scalar' && field.kind !== 'message') ||
        (field.repeated !== undefined && typeof field.repeated !== 'boolean') ||
        (field.kind === 'message' &&
          (typeof field.messageType !== 'string' || !FULL_NAME.test(field.messageType))) ||
        (field.kind === 'scalar' && field.messageType !== undefined)
      )
        return invalid();
      fields.add(field.name);
    }
  }
  for (const service of rpc.services) {
    for (const method of service.methods) {
      const bindings = [method.primaryHttpBinding, ...(method.additionalHttpBindings ?? [])].filter(
        (x) => x !== undefined,
      );
      if (bindings.length > 1001) return invalid();
      for (const binding of bindings) {
        if (
          !isObject(binding) ||
          typeof binding.verb !== 'string' ||
          !/^[A-Z][A-Z0-9-]{0,15}$/.test(binding.verb) ||
          typeof binding.path !== 'string' ||
          binding.path.length < 2 ||
          binding.path.length > 2048 ||
          !binding.path.startsWith('/') ||
          typeof binding.body !== 'string' ||
          binding.body.length > 256
        )
          return invalid();
        if (binding.pathVariables !== undefined) {
          if (!Array.isArray(binding.pathVariables) || binding.pathVariables.length > 128)
            return invalid();
          const vars = new Set<string>();
          for (const variable of binding.pathVariables) {
            if (
              !isObject(variable) ||
              typeof variable.name !== 'string' ||
              variable.name.length > 512 ||
              typeof variable.fieldPath !== 'string' ||
              variable.fieldPath.length > 2048
            )
              return invalid();
            const parts = variable.fieldPath.split('.');
            if (
              parts.length === 0 ||
              parts.length > MAX_PATH_DEPTH ||
              parts.some((part) => !IDENTIFIER.test(part)) ||
              vars.has(variable.name)
            )
              return invalid();
            vars.add(variable.name);
          }
        }
      }
    }
  }
  return raw as unknown as ProtobufHttpPathFieldTypeSnapshot;
}

function bindingKey(binding: ProtobufHttpPathBinding): string {
  return `${binding.verb}\0${binding.path}`;
}

/** Caller supplies normalized inventories and descriptor snapshots bound to each revision. */
export function diffProtobufHttpPathFieldType(input: {
  readonly before: ProtobufHttpPathFieldTypeSnapshot;
  readonly after: ProtobufHttpPathFieldTypeSnapshot;
}): ProtobufHttpPathFieldTypeResult {
  if (!isObject(input)) return invalid();
  const before = validateSnapshot(input.before);
  const after = validateSnapshot(input.after);
  const diagnostics: ProtobufHttpPathFieldTypeDiagnostic[] = [];
  let inconclusive = false;
  for (const [side, snapshot] of [
    ['before', before],
    ['after', after],
  ] as const) {
    if (snapshot.messages.status !== 'complete') {
      inconclusive = true;
      diagnostics.push({
        code: snapshot.messages.status === 'unknown' ? 'inventory-unknown' : 'inventory-incomplete',
        side,
        evidenceLevel: 'static_tool',
      });
    }
  }
  const oldServices = new Map(before.rpc.services.map((service) => [service.fullName, service]));
  const newServices = new Map(after.rpc.services.map((service) => [service.fullName, service]));
  const messageMap = new Map(after.messages.messages.map((message) => [message.fullName, message]));
  for (const fullName of [...oldServices.keys()]
    .filter((name) => newServices.has(name))
    .sort(compare)) {
    const oldService = oldServices.get(fullName)!;
    const newService = newServices.get(fullName)!;
    const oldMethods = new Map(oldService.methods.map((method) => [method.name, method]));
    const newMethods = new Map(newService.methods.map((method) => [method.name, method]));
    for (const methodName of [...oldMethods.keys()]
      .filter((name) => newMethods.has(name))
      .sort(compare)) {
      const oldMethod = oldMethods.get(methodName)!;
      const newMethod = newMethods.get(methodName)!;
      if (oldMethod.requestType !== newMethod.requestType) continue;
      const bindings = (method: ProtobufHttpPathMethod) =>
        [method.primaryHttpBinding, ...(method.additionalHttpBindings ?? [])].filter(
          (x): x is ProtobufHttpPathBinding => x !== undefined,
        );
      const newer = new Map(bindings(newMethod).map((binding) => [bindingKey(binding), binding]));
      for (const oldBinding of bindings(oldMethod)) {
        const current = newer.get(bindingKey(oldBinding));
        if (!current) continue;
        for (const variable of current.pathVariables ?? []) {
          const parts = variable.fieldPath.split('.');
          let typeName = newMethod.requestType;
          let unresolved = false;
          for (let index = 0; index < parts.length; index++) {
            const descriptor = messageMap.get(typeName);
            if (!descriptor) {
              diagnostics.push({
                code: 'descriptor-unresolved',
                fullName,
                methodName,
                verb: current.verb,
                path: current.path,
                fieldPath: variable.fieldPath,
                evidenceLevel: 'static_tool',
              });
              inconclusive = true;
              unresolved = true;
              break;
            }
            const segment = parts[index]!;
            const field = descriptor.fields.find((candidate) => candidate.name === segment);
            const common = {
              fullName,
              methodName,
              verb: current.verb,
              path: current.path,
              fieldPath: variable.fieldPath,
              segment,
              evidenceLevel: 'static_tool' as const,
            };
            if (!field) {
              diagnostics.push({ code: 'missing-field', ...common });
              break;
            }
            if (field.repeated) {
              diagnostics.push({ code: 'repeated-field', ...common });
              break;
            }
            if (index === parts.length - 1) {
              if (field.kind !== 'scalar')
                diagnostics.push({ code: 'incompatible-field', ...common });
              break;
            }
            if (field.kind !== 'message') {
              diagnostics.push({ code: 'incompatible-field', ...common });
              break;
            }
            typeName = field.messageType!;
          }
          if (unresolved) continue;
        }
      }
    }
  }
  const diagnosticKey = (item: ProtobufHttpPathFieldTypeDiagnostic): string =>
    'fullName' in item
      ? `${item.fullName}\0${item.methodName}\0${'verb' in item ? item.verb : ''}\0${'path' in item ? item.path : ''}\0${'fieldPath' in item ? item.fieldPath : ''}\0${item.code}`
      : `\0${item.side}\0${item.code}`;
  diagnostics.sort((a, b) => compare(diagnosticKey(a), diagnosticKey(b)));
  return {
    validatorVersion: PROTOBUF_HTTP_PATH_FIELD_TYPE_VERSION,
    status: inconclusive ? 'inconclusive' : 'compared',
    diagnostics,
  };
}
