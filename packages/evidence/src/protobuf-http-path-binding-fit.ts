import type { ProtobufInventoryStatus, ProtobufSourceRef } from './protobuf-field-delta.js';
import {
  diffProtobufRpcs,
  type ProtobufRpcMethod,
  type ProtobufService,
  type ProtobufServiceInventory,
} from './protobuf-rpc-delta.js';

export type { ProtobufInventoryStatus, ProtobufSourceRef };

/** Offline check of retained protobuf HTTP path variables; no files, compilers, or tools are run. */
export const PROTOBUF_HTTP_PATH_BINDING_FIT_VERSION = '1.0.0';

export type ProtobufHttpPathFieldKind = 'scalar' | 'enum' | 'message' | 'map';
export type ProtobufHttpPathBindingRole = 'primary' | 'additional';
export type ProtobufHttpPathBreakReason =
  | 'removed-field'
  | 'repeated-intermediate'
  | 'non-message-intermediate'
  | 'repeated-terminal'
  | 'non-scalar-terminal'
  | 'unsupported-scalar-terminal';

/** Supported protobuf scalar types for HTTP path variables (bytes is intentionally excluded). */
export const SUPPORTED_PROTOBUF_HTTP_PATH_SCALARS = new Set<string>([
  'double',
  'float',
  'int32',
  'int64',
  'uint32',
  'uint64',
  'sint32',
  'sint64',
  'fixed32',
  'fixed64',
  'sfixed32',
  'sfixed64',
  'bool',
  'string',
]);

export interface ProtobufHttpPathVariable {
  /** Already-parsed dot-separated request field path segments from the HTTP template. */
  readonly fieldPath: readonly string[];
  readonly source?: ProtobufSourceRef;
}

export interface ProtobufHttpPathBinding {
  readonly verb: string;
  readonly path: string;
  /** Explicit path variable observations; HTTP body mapping is intentionally kept separate. */
  readonly pathVariables: readonly ProtobufHttpPathVariable[];
  readonly source?: ProtobufSourceRef;
}

export interface ProtobufHttpPathRpcMethod extends ProtobufRpcMethod {
  readonly primaryHttpBinding?: ProtobufHttpPathBinding;
  readonly additionalHttpBindings?: readonly ProtobufHttpPathBinding[];
}

export interface ProtobufHttpPathService extends Omit<ProtobufService, 'methods'> {
  readonly methods: readonly ProtobufHttpPathRpcMethod[];
}

export interface ProtobufHttpPathServiceInventory extends Omit<
  ProtobufServiceInventory,
  'services'
> {
  readonly services: readonly ProtobufHttpPathService[];
}

export interface ProtobufHttpPathField {
  readonly name: string;
  readonly number?: number;
  readonly kind: ProtobufHttpPathFieldKind;
  readonly repeated: boolean;
  /** Scalar type name when kind is 'scalar', or fully qualified message name when kind is 'message'. */
  readonly typeName?: string;
  readonly source?: ProtobufSourceRef;
}

export interface ProtobufHttpPathMessage {
  readonly fullName: string;
  readonly fields: readonly ProtobufHttpPathField[];
  readonly incomplete?: boolean;
  readonly source?: ProtobufSourceRef;
}

export interface ProtobufHttpPathMessageInventory {
  readonly status: ProtobufInventoryStatus;
  readonly messages: readonly ProtobufHttpPathMessage[];
}

export interface ProtobufHttpPathBindingFitInput {
  readonly beforeRpcs: ProtobufHttpPathServiceInventory;
  readonly afterRpcs: ProtobufHttpPathServiceInventory;
  readonly beforeMessages: ProtobufHttpPathMessageInventory;
  readonly afterMessages: ProtobufHttpPathMessageInventory;
  /** Optional traversal depth bound, clamped to [1, MAX_PATH_DEPTH]. */
  readonly maxDepth?: number;
}

export type ProtobufHttpPathBindingFitDiagnostic =
  | {
      readonly code: 'broken-http-path-binding';
      readonly fullName: string;
      readonly methodName: string;
      readonly bindingRole: ProtobufHttpPathBindingRole;
      readonly verb: string;
      readonly path: string;
      readonly requestType: string;
      readonly variablePath: string;
      readonly segment: string;
      readonly segmentIndex: number;
      readonly parentMessage: string;
      readonly reason: ProtobufHttpPathBreakReason;
      readonly variableSource?: ProtobufSourceRef;
      readonly beforeSource?: ProtobufSourceRef;
      readonly afterSource?: ProtobufSourceRef;
      readonly evidenceLevel: 'static_tool';
    }
  | {
      readonly code: 'path-depth-exceeded';
      readonly fullName: string;
      readonly methodName: string;
      readonly bindingRole: ProtobufHttpPathBindingRole;
      readonly verb: string;
      readonly path: string;
      readonly requestType: string;
      readonly variablePath: string;
      readonly side: 'before' | 'after';
      readonly segment: string;
      readonly segmentIndex: number;
      readonly messageType: string;
      readonly cycleDetected: boolean;
      readonly variableSource?: ProtobufSourceRef;
      readonly source?: ProtobufSourceRef;
      readonly evidenceLevel: 'static_tool';
    }
  | {
      readonly code: 'inventory-incomplete' | 'inventory-unknown';
      readonly inventory: 'rpcs' | 'messages';
      readonly side: 'before' | 'after';
      readonly evidenceLevel: 'static_tool';
    }
  | {
      readonly code: 'incomplete-service';
      readonly fullName: string;
      readonly side: 'before' | 'after';
      readonly source?: ProtobufSourceRef;
      readonly evidenceLevel: 'static_tool';
    }
  | {
      readonly code: 'message-missing';
      readonly fullName: string;
      readonly methodName: string;
      readonly bindingRole: ProtobufHttpPathBindingRole;
      readonly verb: string;
      readonly path: string;
      readonly variablePath: string;
      readonly messageType: string;
      readonly side: 'before' | 'after';
      readonly variableSource?: ProtobufSourceRef;
      readonly evidenceLevel: 'static_tool';
    }
  | {
      readonly code: 'incomplete-message';
      readonly fullName: string;
      readonly methodName: string;
      readonly bindingRole: ProtobufHttpPathBindingRole;
      readonly verb: string;
      readonly path: string;
      readonly variablePath: string;
      readonly messageType: string;
      readonly side: 'before' | 'after';
      readonly segment: string;
      readonly segmentIndex: number;
      readonly variableSource?: ProtobufSourceRef;
      readonly source?: ProtobufSourceRef;
      readonly evidenceLevel: 'static_tool';
    };

export interface ProtobufHttpPathBindingFitResult {
  readonly validatorVersion: typeof PROTOBUF_HTTP_PATH_BINDING_FIT_VERSION;
  readonly status: 'compared' | 'inconclusive';
  readonly diagnostics: readonly ProtobufHttpPathBindingFitDiagnostic[];
}

interface CleanBinding {
  readonly role: ProtobufHttpPathBindingRole;
  readonly verb: string;
  readonly path: string;
  readonly pathVariables: readonly ProtobufHttpPathVariable[];
  readonly source?: ProtobufSourceRef;
}

interface CleanMessage {
  readonly fullName: string;
  readonly fieldsByName: Map<string, ProtobufHttpPathField>;
  readonly incomplete: boolean;
  readonly source?: ProtobufSourceRef;
}

interface CleanMessageInventory {
  readonly status: ProtobufInventoryStatus;
  readonly messages: Map<string, CleanMessage>;
}

type WalkOutcome =
  | {
      readonly outcome: 'valid';
      readonly fieldSources: readonly (ProtobufSourceRef | undefined)[];
    }
  | {
      readonly outcome: 'invalid';
      readonly segmentIndex: number;
      readonly segment: string;
      readonly messageType: string;
      readonly reason: ProtobufHttpPathBreakReason;
      readonly fieldSource?: ProtobufSourceRef;
    }
  | {
      readonly outcome: 'inconclusive';
      readonly code: 'message-missing' | 'incomplete-message' | 'path-depth-exceeded';
      readonly segmentIndex: number;
      readonly segment: string;
      readonly messageType: string;
      readonly cycleDetected?: boolean;
      readonly source?: ProtobufSourceRef;
    };

const MAX_MESSAGES = 1_000;
const MAX_FIELDS = 10_000;
const MAX_BINDINGS = 10_000;
const MAX_ADDITIONAL_BINDINGS = 1_000;
const MAX_VARIABLES_PER_BINDING = 128;
const MAX_PATH_SEGMENTS = 64;
const MAX_PATH_DEPTH = 16;
const MAX_DIAGNOSTICS = 10_000;
const MAX_FIELD_NUMBER = 536_870_911;

const FULL_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*$/;
const FIELD_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
const VERB_RE = /^[A-Z][A-Z0-9-]{0,15}$/;
const SOURCE_RE = /^[A-Za-z0-9_-][A-Za-z0-9_.-]*(?:\/[A-Za-z0-9_-][A-Za-z0-9_.-]*)*$/;

const invalid = (): never => {
  throw new Error('invalid normalized input');
};
const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const plain = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const hasControl = (value: string): boolean =>
  [...value].some((ch) => {
    const code = ch.charCodeAt(0);
    return code <= 0x20 || code === 0x7f;
  });
const isKind = (value: unknown): value is ProtobufHttpPathFieldKind =>
  value === 'scalar' || value === 'enum' || value === 'message' || value === 'map';

function cleanSource(value: unknown): ProtobufSourceRef | undefined {
  if (value === undefined) return undefined;
  if (!plain(value)) return invalid();
  const { file, line } = value;
  if (
    typeof file !== 'string' ||
    file.length < 1 ||
    file.length > 512 ||
    !SOURCE_RE.test(file) ||
    typeof line !== 'number' ||
    !Number.isSafeInteger(line) ||
    line < 1
  ) {
    return invalid();
  }
  return { file, line };
}

function cleanBinding(raw: unknown, role: ProtobufHttpPathBindingRole): CleanBinding {
  if (!plain(raw)) return invalid();
  const { verb, path, pathVariables, source } = raw;
  if (
    typeof verb !== 'string' ||
    !VERB_RE.test(verb) ||
    typeof path !== 'string' ||
    path.length < 2 ||
    path.length > 2048 ||
    !path.startsWith('/') ||
    /[?#]/.test(path) ||
    hasControl(path) ||
    !Array.isArray(pathVariables) ||
    pathVariables.length > MAX_VARIABLES_PER_BINDING
  ) {
    return invalid();
  }
  const seenVariables = new Set<string>();
  const cleanedVariables: ProtobufHttpPathVariable[] = [];
  for (let i = 0; i < pathVariables.length; i++) {
    if (!(i in pathVariables)) return invalid();
    const rawVar = pathVariables[i];
    if (!plain(rawVar)) return invalid();
    const { fieldPath, source: varSource } = rawVar;
    if (!Array.isArray(fieldPath) || fieldPath.length < 1 || fieldPath.length > MAX_PATH_SEGMENTS) {
      return invalid();
    }
    const cleanSegments: string[] = [];
    for (let j = 0; j < fieldPath.length; j++) {
      if (!(j in fieldPath)) return invalid();
      const seg = fieldPath[j];
      if (typeof seg !== 'string' || !FIELD_NAME_RE.test(seg)) return invalid();
      cleanSegments.push(seg);
    }
    const varKey = cleanSegments.join('.');
    if (seenVariables.has(varKey)) return invalid();
    seenVariables.add(varKey);
    const cleanedSource = cleanSource(varSource);
    cleanedVariables.push({
      fieldPath: cleanSegments,
      ...(cleanedSource ? { source: cleanedSource } : {}),
    });
  }
  const bindingSource = cleanSource(source);
  return {
    role,
    verb,
    path,
    pathVariables: cleanedVariables,
    ...(bindingSource ? { source: bindingSource } : {}),
  };
}

function getMethodBindings(method: ProtobufHttpPathRpcMethod): CleanBinding[] {
  const rawAdditional = method.additionalHttpBindings ?? [];
  if (!Array.isArray(rawAdditional) || rawAdditional.length > MAX_ADDITIONAL_BINDINGS) {
    return invalid();
  }
  const all: CleanBinding[] = [];
  if (method.primaryHttpBinding !== undefined) {
    all.push(cleanBinding(method.primaryHttpBinding, 'primary'));
  }
  for (let i = 0; i < rawAdditional.length; i++) {
    if (!(i in rawAdditional)) return invalid();
    all.push(cleanBinding(rawAdditional[i], 'additional'));
  }
  const routes = new Set<string>();
  for (const item of all) {
    const key = `${item.verb}\0${item.path}`;
    if (routes.has(key)) return invalid();
    routes.add(key);
  }
  return all;
}

function cleanMessageInventory(raw: unknown): CleanMessageInventory {
  if (!plain(raw)) return invalid();
  const { status, messages } = raw;
  if (status !== 'complete' && status !== 'incomplete' && status !== 'unknown') return invalid();
  if (!Array.isArray(messages) || messages.length > MAX_MESSAGES) return invalid();
  const map = new Map<string, CleanMessage>();
  let totalFields = 0;
  for (let i = 0; i < messages.length; i++) {
    if (!(i in messages)) return invalid();
    const rawMsg = messages[i];
    if (!plain(rawMsg)) return invalid();
    const { fullName, fields, incomplete, source } = rawMsg;
    if (
      typeof fullName !== 'string' ||
      fullName.length > 256 ||
      !FULL_NAME_RE.test(fullName) ||
      !Array.isArray(fields) ||
      (incomplete !== undefined && typeof incomplete !== 'boolean') ||
      map.has(fullName)
    ) {
      return invalid();
    }
    totalFields += fields.length;
    if (totalFields > MAX_FIELDS) return invalid();
    const fieldsByName = new Map<string, ProtobufHttpPathField>();
    const seenNumbers = new Set<number>();
    for (let j = 0; j < fields.length; j++) {
      if (!(j in fields)) return invalid();
      const rawField = fields[j];
      if (!plain(rawField)) return invalid();
      const { name, number, kind, repeated, typeName } = rawField;
      if (
        typeof name !== 'string' ||
        !FIELD_NAME_RE.test(name) ||
        fieldsByName.has(name) ||
        !isKind(kind) ||
        typeof repeated !== 'boolean'
      ) {
        return invalid();
      }
      if (number !== undefined) {
        if (
          typeof number !== 'number' ||
          !Number.isSafeInteger(number) ||
          number < 1 ||
          number > MAX_FIELD_NUMBER ||
          (number >= 19_000 && number <= 19_999) ||
          seenNumbers.has(number)
        ) {
          return invalid();
        }
        seenNumbers.add(number);
      }
      if (kind === 'message') {
        if (typeof typeName !== 'string' || typeName.length > 256 || !FULL_NAME_RE.test(typeName)) {
          return invalid();
        }
      } else if (kind === 'scalar') {
        if (typeof typeName !== 'string' || !FIELD_NAME_RE.test(typeName)) {
          return invalid();
        }
      } else if (typeName !== undefined) {
        if (typeof typeName !== 'string' || typeName.length > 256 || !FULL_NAME_RE.test(typeName)) {
          return invalid();
        }
      }
      const fieldSource = cleanSource(rawField.source);
      fieldsByName.set(name, {
        name,
        kind,
        repeated,
        ...(number !== undefined ? { number } : {}),
        ...(typeName !== undefined ? { typeName } : {}),
        ...(fieldSource ? { source: fieldSource } : {}),
      });
    }
    const msgSource = cleanSource(source);
    map.set(fullName, {
      fullName,
      fieldsByName,
      incomplete: incomplete ?? false,
      ...(msgSource ? { source: msgSource } : {}),
    });
  }
  return { status, messages: map };
}

function walkPath(
  inventory: CleanMessageInventory,
  rootMessage: string,
  segments: readonly string[],
  maxDepth: number,
): WalkOutcome {
  let currentName = rootMessage;
  const visited = new Set<string>();
  const fieldSources: (ProtobufSourceRef | undefined)[] = [];

  for (let i = 0; i < segments.length; i++) {
    const segment = segments[i]!;
    if (i >= maxDepth) {
      return {
        outcome: 'inconclusive',
        code: 'path-depth-exceeded',
        segmentIndex: i,
        segment,
        messageType: currentName,
        cycleDetected: visited.has(currentName),
      };
    }
    visited.add(currentName);
    const msg = inventory.messages.get(currentName);
    if (!msg) {
      return {
        outcome: 'inconclusive',
        code: 'message-missing',
        segmentIndex: i,
        segment,
        messageType: currentName,
      };
    }
    if (msg.incomplete) {
      return {
        outcome: 'inconclusive',
        code: 'incomplete-message',
        segmentIndex: i,
        segment,
        messageType: currentName,
        ...(msg.source ? { source: msg.source } : {}),
      };
    }
    const field = msg.fieldsByName.get(segment);
    if (!field) {
      if (inventory.status !== 'complete') {
        return {
          outcome: 'inconclusive',
          code: 'incomplete-message',
          segmentIndex: i,
          segment,
          messageType: currentName,
          ...(msg.source ? { source: msg.source } : {}),
        };
      }
      return {
        outcome: 'invalid',
        segmentIndex: i,
        segment,
        messageType: currentName,
        reason: 'removed-field',
      };
    }
    fieldSources.push(field.source);
    const isTerminal = i === segments.length - 1;
    if (isTerminal) {
      if (field.repeated) {
        return {
          outcome: 'invalid',
          segmentIndex: i,
          segment,
          messageType: currentName,
          reason: 'repeated-terminal',
          ...(field.source ? { fieldSource: field.source } : {}),
        };
      }
      if (field.kind !== 'scalar') {
        return {
          outcome: 'invalid',
          segmentIndex: i,
          segment,
          messageType: currentName,
          reason: 'non-scalar-terminal',
          ...(field.source ? { fieldSource: field.source } : {}),
        };
      }
      if (!field.typeName || !SUPPORTED_PROTOBUF_HTTP_PATH_SCALARS.has(field.typeName)) {
        return {
          outcome: 'invalid',
          segmentIndex: i,
          segment,
          messageType: currentName,
          reason: 'unsupported-scalar-terminal',
          ...(field.source ? { fieldSource: field.source } : {}),
        };
      }
      return { outcome: 'valid', fieldSources };
    }
    if (field.repeated) {
      return {
        outcome: 'invalid',
        segmentIndex: i,
        segment,
        messageType: currentName,
        reason: 'repeated-intermediate',
        ...(field.source ? { fieldSource: field.source } : {}),
      };
    }
    if (field.kind !== 'message' || !field.typeName) {
      return {
        outcome: 'invalid',
        segmentIndex: i,
        segment,
        messageType: currentName,
        reason: 'non-message-intermediate',
        ...(field.source ? { fieldSource: field.source } : {}),
      };
    }
    currentName = field.typeName;
  }

  return { outcome: 'valid', fieldSources };
}

function addDiagnostic(
  output: ProtobufHttpPathBindingFitDiagnostic[],
  diagnostic: ProtobufHttpPathBindingFitDiagnostic,
): void {
  if (output.length >= MAX_DIAGNOSTICS) {
    throw new Error('protobuf HTTP path binding fit diagnostic limit exceeded');
  }
  output.push(diagnostic);
}

const routeKey = (binding: CleanBinding): string => `${binding.verb}\0${binding.path}`;

/**
 * Checks that retained protobuf HTTP path variables still resolve to supported singular scalar
 * request fields after a descriptor change. Emits static_tool diagnostics only and leaves HTTP
 * body mapping and wire compatibility decisions to separate checks.
 */
export function diffProtobufHttpPathBindingFit(
  input: ProtobufHttpPathBindingFitInput,
): ProtobufHttpPathBindingFitResult {
  if (!plain(input)) return invalid();
  const maxDepth = input.maxDepth === undefined ? MAX_PATH_DEPTH : input.maxDepth;
  if (typeof maxDepth !== 'number' || !Number.isSafeInteger(maxDepth) || maxDepth < 1) {
    return invalid();
  }
  const effectiveMaxDepth = Math.min(maxDepth, MAX_PATH_DEPTH);

  // Canonical bounded validation for service and method identities.
  diffProtobufRpcs({ before: input.beforeRpcs, after: input.afterRpcs });
  const beforeMessages = cleanMessageInventory(input.beforeMessages);
  const afterMessages = cleanMessageInventory(input.afterMessages);

  for (const inv of [input.beforeRpcs, input.afterRpcs]) {
    let totalBindings = 0;
    for (const svc of inv.services) {
      for (const rpc of svc.methods) {
        totalBindings += getMethodBindings(rpc).length;
        if (totalBindings > MAX_BINDINGS) return invalid();
      }
    }
  }

  const diagnostics: ProtobufHttpPathBindingFitDiagnostic[] = [];
  let inconclusive = false;

  for (const [inventory, side, status] of [
    ['rpcs', 'before', input.beforeRpcs.status],
    ['rpcs', 'after', input.afterRpcs.status],
    ['messages', 'before', beforeMessages.status],
    ['messages', 'after', afterMessages.status],
  ] as const) {
    if (status === 'complete') continue;
    inconclusive = true;
    addDiagnostic(diagnostics, {
      code: status === 'unknown' ? 'inventory-unknown' : 'inventory-incomplete',
      inventory,
      side,
      evidenceLevel: 'static_tool',
    });
  }

  const beforeServices = new Map(input.beforeRpcs.services.map((svc) => [svc.fullName, svc]));
  const afterServices = new Map(input.afterRpcs.services.map((svc) => [svc.fullName, svc]));

  for (const fullName of [...beforeServices.keys()]
    .filter((name) => afterServices.has(name))
    .sort(cmp)) {
    const oldService = beforeServices.get(fullName)!;
    const newService = afterServices.get(fullName)!;
    for (const [side, svc] of [
      ['before', oldService],
      ['after', newService],
    ] as const) {
      if (svc.incomplete) {
        inconclusive = true;
        addDiagnostic(diagnostics, {
          code: 'incomplete-service',
          fullName,
          side,
          ...(svc.source ? { source: svc.source } : {}),
          evidenceLevel: 'static_tool',
        });
      }
    }

    const oldMethods = new Map(oldService.methods.map((rpc) => [rpc.name, rpc]));
    const newMethods = new Map(newService.methods.map((rpc) => [rpc.name, rpc]));

    for (const methodName of [...oldMethods.keys()]
      .filter((name) => newMethods.has(name))
      .sort(cmp)) {
      const oldMethod = oldMethods.get(methodName)!;
      const newMethod = newMethods.get(methodName)!;
      // Only check retained methods with unchanged request message types.
      if (oldMethod.requestType !== newMethod.requestType) continue;
      const requestType = oldMethod.requestType;

      const oldBindings = getMethodBindings(oldMethod);
      const newBindingsByRoute = new Map(
        getMethodBindings(newMethod).map((binding) => [routeKey(binding), binding]),
      );

      for (const oldBinding of oldBindings) {
        const newBinding = newBindingsByRoute.get(routeKey(oldBinding));
        if (!newBinding) continue;
        const bindingRole = newBinding.role;
        const sortedVars = [...oldBinding.pathVariables].sort((a, b) =>
          cmp(a.fieldPath.join('.'), b.fieldPath.join('.')),
        );
        const newVarSet = new Set(newBinding.pathVariables.map((v) => v.fieldPath.join('.')));

        for (const variable of sortedVars) {
          const variablePath = variable.fieldPath.join('.');
          if (!newVarSet.has(variablePath)) continue;

          const beforeWalk = walkPath(
            beforeMessages,
            requestType,
            variable.fieldPath,
            effectiveMaxDepth,
          );
          const afterWalk = walkPath(
            afterMessages,
            requestType,
            variable.fieldPath,
            effectiveMaxDepth,
          );

          if (beforeWalk.outcome === 'inconclusive' || afterWalk.outcome === 'inconclusive') {
            inconclusive = true;
            for (const [side, walk] of [
              ['before', beforeWalk],
              ['after', afterWalk],
            ] as const) {
              if (walk.outcome !== 'inconclusive') continue;
              if (walk.code === 'message-missing') {
                addDiagnostic(diagnostics, {
                  code: 'message-missing',
                  fullName,
                  methodName,
                  bindingRole,
                  verb: newBinding.verb,
                  path: newBinding.path,
                  variablePath,
                  messageType: walk.messageType,
                  side,
                  ...(variable.source ? { variableSource: variable.source } : {}),
                  evidenceLevel: 'static_tool',
                });
              } else if (walk.code === 'incomplete-message') {
                addDiagnostic(diagnostics, {
                  code: 'incomplete-message',
                  fullName,
                  methodName,
                  bindingRole,
                  verb: newBinding.verb,
                  path: newBinding.path,
                  variablePath,
                  messageType: walk.messageType,
                  side,
                  segment: walk.segment,
                  segmentIndex: walk.segmentIndex,
                  ...(variable.source ? { variableSource: variable.source } : {}),
                  ...(walk.source ? { source: walk.source } : {}),
                  evidenceLevel: 'static_tool',
                });
              } else {
                addDiagnostic(diagnostics, {
                  code: 'path-depth-exceeded',
                  fullName,
                  methodName,
                  bindingRole,
                  verb: newBinding.verb,
                  path: newBinding.path,
                  requestType,
                  variablePath,
                  side,
                  segment: walk.segment,
                  segmentIndex: walk.segmentIndex,
                  messageType: walk.messageType,
                  cycleDetected: walk.cycleDetected ?? false,
                  ...(variable.source ? { variableSource: variable.source } : {}),
                  evidenceLevel: 'static_tool',
                });
              }
            }
            continue;
          }

          if (beforeWalk.outcome === 'valid' && afterWalk.outcome === 'invalid') {
            const beforeSource = beforeWalk.fieldSources[afterWalk.segmentIndex];
            addDiagnostic(diagnostics, {
              code: 'broken-http-path-binding',
              fullName,
              methodName,
              bindingRole,
              verb: newBinding.verb,
              path: newBinding.path,
              requestType,
              variablePath,
              segment: afterWalk.segment,
              segmentIndex: afterWalk.segmentIndex,
              parentMessage: afterWalk.messageType,
              reason: afterWalk.reason,
              ...(variable.source ? { variableSource: variable.source } : {}),
              ...(beforeSource ? { beforeSource } : {}),
              ...(afterWalk.fieldSource ? { afterSource: afterWalk.fieldSource } : {}),
              evidenceLevel: 'static_tool',
            });
          }
        }
      }
    }
  }

  return {
    validatorVersion: PROTOBUF_HTTP_PATH_BINDING_FIT_VERSION,
    status: inconclusive ? 'inconclusive' : 'compared',
    diagnostics,
  };
}
