import {
  diffProtobufFields,
  type ProtobufField,
  type ProtobufInventory,
  type ProtobufMessage,
  type ProtobufSourceRef,
} from './protobuf-field-delta.js';
import {
  diffProtobufRpcHttpBindingLoss,
  type ProtobufRpcHttpBinding,
  type ProtobufRpcHttpInventory,
  type ProtobufRpcHttpMethod,
  type ProtobufRpcHttpService,
} from './protobuf-rpc-http-binding-loss.js';

export type {
  ProtobufField,
  ProtobufInventory,
  ProtobufMessage,
  ProtobufRpcHttpBinding,
  ProtobufRpcHttpInventory,
  ProtobufRpcHttpMethod,
  ProtobufRpcHttpService,
  ProtobufSourceRef,
};

/** Offline check for retained google.api.http bindings whose explicit body field no longer resolves. */
export const PROTOBUF_RPC_BODY_FIELD_LOSS_VERSION = '1.0.0';

export interface ProtobufRpcBodyFieldLossInput {
  readonly before: ProtobufRpcHttpInventory;
  readonly after: ProtobufRpcHttpInventory;
  readonly beforeMessages: ProtobufInventory;
  readonly afterMessages: ProtobufInventory;
}

export type ProtobufRpcBodyFieldLossDiagnostic =
  | {
      readonly code: 'lost-body-field';
      readonly fullName: string;
      readonly methodName: string;
      readonly requestType: string;
      readonly verb: string;
      readonly path: string;
      readonly body: string;
      readonly beforeFieldNumber: number;
      readonly beforeFieldType: string;
      readonly renamedTo?: string;
      readonly beforeBindingSource?: ProtobufSourceRef;
      readonly afterBindingSource?: ProtobufSourceRef;
      readonly beforeFieldSource?: ProtobufSourceRef;
      readonly afterFieldSource?: ProtobufSourceRef;
      readonly beforeMessageSource?: ProtobufSourceRef;
      readonly afterMessageSource?: ProtobufSourceRef;
      readonly evidenceLevel: 'static_tool';
    }
  | {
      readonly code: 'missing-message';
      readonly fullName: string;
      readonly methodName: string;
      readonly requestType: string;
      readonly side: 'before' | 'after';
      readonly verb: string;
      readonly path: string;
      readonly body: string;
      readonly evidenceLevel: 'static_tool';
    }
  | {
      readonly code: 'incomplete-message';
      readonly fullName: string;
      readonly methodName: string;
      readonly requestType: string;
      readonly side: 'before' | 'after';
      readonly source?: ProtobufSourceRef;
      readonly evidenceLevel: 'static_tool';
    }
  | {
      readonly code: 'inventory-incomplete' | 'inventory-unknown';
      readonly side: 'before' | 'after';
      readonly evidenceLevel: 'static_tool';
    }
  | {
      readonly code: 'message-inventory-incomplete' | 'message-inventory-unknown';
      readonly side: 'before' | 'after';
      readonly evidenceLevel: 'static_tool';
    }
  | {
      readonly code: 'incomplete-service';
      readonly fullName: string;
      readonly side: 'before' | 'after';
      readonly evidenceLevel: 'static_tool';
    };

export interface ProtobufRpcBodyFieldLossResult {
  readonly validatorVersion: typeof PROTOBUF_RPC_BODY_FIELD_LOSS_VERSION;
  readonly status: 'compared' | 'inconclusive';
  readonly diagnostics: readonly ProtobufRpcBodyFieldLossDiagnostic[];
}

const MAX_DIAGNOSTICS = 10_000;
const TOP_LEVEL_FIELD_RE = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;

const compareText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const invalid = (): never => {
  throw new Error('invalid normalized input');
};
const isObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const routeKey = (binding: ProtobufRpcHttpBinding): string => `${binding.verb}\0${binding.path}`;

function isExplicitTopLevelBody(body: string): boolean {
  return body !== '' && body !== '*' && TOP_LEVEL_FIELD_RE.test(body);
}

function getMethodBindings(method: ProtobufRpcHttpMethod): ProtobufRpcHttpBinding[] {
  const all: ProtobufRpcHttpBinding[] = [];
  if (method.primaryHttpBinding !== undefined) all.push(method.primaryHttpBinding);
  if (method.additionalHttpBindings !== undefined) {
    for (const item of method.additionalHttpBindings) all.push(item);
  }
  return all;
}

function indexMessageFields(inventory: ProtobufInventory): Map<
  string,
  {
    readonly message: ProtobufMessage;
    readonly byName: Map<string, ProtobufField>;
    readonly byNumber: Map<number, ProtobufField>;
  }
> {
  const indexed = new Map<
    string,
    {
      readonly message: ProtobufMessage;
      readonly byName: Map<string, ProtobufField>;
      readonly byNumber: Map<number, ProtobufField>;
    }
  >();
  for (const message of inventory.messages) {
    const byName = new Map<string, ProtobufField>();
    const byNumber = new Map<number, ProtobufField>();
    for (const field of message.fields) {
      if (byName.has(field.name)) return invalid();
      byName.set(field.name, field);
      byNumber.set(field.number, field);
    }
    indexed.set(message.fullName, { message, byName, byNumber });
  }
  return indexed;
}

function pushDiagnostic(
  diagnostics: ProtobufRpcBodyFieldLossDiagnostic[],
  diagnostic: ProtobufRpcBodyFieldLossDiagnostic,
): void {
  if (diagnostics.length >= MAX_DIAGNOSTICS) {
    throw new Error('protobuf RPC body field loss limit exceeded');
  }
  diagnostics.push(diagnostic);
}

function diagnosticSortKey(diagnostic: ProtobufRpcBodyFieldLossDiagnostic): string {
  switch (diagnostic.code) {
    case 'inventory-incomplete':
    case 'inventory-unknown':
      return `0\0${diagnostic.side}\0${diagnostic.code}`;
    case 'message-inventory-incomplete':
    case 'message-inventory-unknown':
      return `1\0${diagnostic.side}\0${diagnostic.code}`;
    case 'incomplete-service':
      return `2\0${diagnostic.fullName}\0${diagnostic.side}\0${diagnostic.code}`;
    case 'incomplete-message':
      return `3\0${diagnostic.fullName}\0${diagnostic.methodName}\0${diagnostic.requestType}\0${diagnostic.side}\0${diagnostic.code}`;
    case 'missing-message':
      return `4\0${diagnostic.fullName}\0${diagnostic.methodName}\0${diagnostic.verb}\0${diagnostic.path}\0${diagnostic.side}\0${diagnostic.code}`;
    case 'lost-body-field':
      return `5\0${diagnostic.fullName}\0${diagnostic.methodName}\0${diagnostic.verb}\0${diagnostic.path}\0${diagnostic.body}`;
  }
}

/**
 * Caller must authenticate and bind both RPC/HTTP and message inventories to the intended revisions.
 * Does not interpret response selectors, run protoc, or claim any deployed route failed.
 */
export function diffProtobufRpcBodyFieldLoss(
  input: ProtobufRpcBodyFieldLossInput,
): ProtobufRpcBodyFieldLossResult {
  if (!isObject(input)) return invalid();
  const bindingCheck = diffProtobufRpcHttpBindingLoss({
    before: input.before,
    after: input.after,
  });
  diffProtobufFields({
    before: input.beforeMessages,
    after: input.afterMessages,
  });

  const beforeMessages = indexMessageFields(input.beforeMessages);
  const afterMessages = indexMessageFields(input.afterMessages);

  const diagnostics: ProtobufRpcBodyFieldLossDiagnostic[] = [];
  let inconclusive = false;

  for (const item of bindingCheck.diagnostics) {
    if (item.code === 'inventory-incomplete' || item.code === 'inventory-unknown') {
      inconclusive = true;
      pushDiagnostic(diagnostics, item);
    } else if (item.code === 'incomplete-service') {
      inconclusive = true;
      pushDiagnostic(diagnostics, item);
    }
  }

  for (const [side, inventory] of [
    ['before', input.beforeMessages],
    ['after', input.afterMessages],
  ] as const) {
    if (inventory.status !== 'complete') {
      inconclusive = true;
      pushDiagnostic(diagnostics, {
        code:
          inventory.status === 'unknown'
            ? 'message-inventory-unknown'
            : 'message-inventory-incomplete',
        side,
        evidenceLevel: 'static_tool',
      });
    }
  }

  const messagesComplete =
    input.beforeMessages.status === 'complete' && input.afterMessages.status === 'complete';

  const beforeServices = new Map(input.before.services.map((svc) => [svc.fullName, svc]));
  const afterServices = new Map(input.after.services.map((svc) => [svc.fullName, svc]));
  const incompleteMessageKeys = new Set<string>();

  for (const fullName of [...beforeServices.keys()]
    .filter((name) => afterServices.has(name))
    .sort(compareText)) {
    const oldService = beforeServices.get(fullName)!;
    const newService = afterServices.get(fullName)!;
    const oldMethods = new Map(oldService.methods.map((rpc) => [rpc.name, rpc]));
    const newMethods = new Map(newService.methods.map((rpc) => [rpc.name, rpc]));

    for (const methodName of [...oldMethods.keys()]
      .filter((name) => newMethods.has(name))
      .sort(compareText)) {
      const oldMethod = oldMethods.get(methodName)!;
      const newMethod = newMethods.get(methodName)!;
      if (oldMethod.requestType !== newMethod.requestType) continue;

      const requestType = oldMethod.requestType;
      const afterByRoute = new Map(
        getMethodBindings(newMethod).map((binding) => [routeKey(binding), binding]),
      );

      for (const oldBinding of getMethodBindings(oldMethod)) {
        const newBinding = afterByRoute.get(routeKey(oldBinding));
        if (!newBinding) continue;
        if (oldBinding.body !== newBinding.body) continue;
        if (!isExplicitTopLevelBody(oldBinding.body)) continue;

        if (!messagesComplete) continue;

        const oldEntry = beforeMessages.get(requestType);
        const newEntry = afterMessages.get(requestType);

        if (!oldEntry) {
          inconclusive = true;
          pushDiagnostic(diagnostics, {
            code: 'missing-message',
            fullName,
            methodName,
            requestType,
            side: 'before',
            verb: oldBinding.verb,
            path: oldBinding.path,
            body: oldBinding.body,
            evidenceLevel: 'static_tool',
          });
        }
        if (!newEntry) {
          inconclusive = true;
          pushDiagnostic(diagnostics, {
            code: 'missing-message',
            fullName,
            methodName,
            requestType,
            side: 'after',
            verb: oldBinding.verb,
            path: oldBinding.path,
            body: oldBinding.body,
            evidenceLevel: 'static_tool',
          });
        }
        if (!oldEntry || !newEntry) continue;

        let messageIncomplete = false;
        for (const [side, entry] of [
          ['before', oldEntry],
          ['after', newEntry],
        ] as const) {
          if (entry.message.incomplete) {
            messageIncomplete = true;
            inconclusive = true;
            const key = `${fullName}\0${methodName}\0${requestType}\0${side}`;
            if (!incompleteMessageKeys.has(key)) {
              incompleteMessageKeys.add(key);
              pushDiagnostic(diagnostics, {
                code: 'incomplete-message',
                fullName,
                methodName,
                requestType,
                side,
                ...(entry.message.source ? { source: entry.message.source } : {}),
                evidenceLevel: 'static_tool',
              });
            }
          }
        }
        if (messageIncomplete) continue;

        const beforeField = oldEntry.byName.get(oldBinding.body);
        if (!beforeField) continue;

        if (newEntry.byName.has(oldBinding.body)) continue;

        const sameNumberField = newEntry.byNumber.get(beforeField.number);
        const renamedTo =
          sameNumberField && sameNumberField.name !== beforeField.name
            ? sameNumberField.name
            : undefined;

        pushDiagnostic(diagnostics, {
          code: 'lost-body-field',
          fullName,
          methodName,
          requestType,
          verb: oldBinding.verb,
          path: oldBinding.path,
          body: oldBinding.body,
          beforeFieldNumber: beforeField.number,
          beforeFieldType: beforeField.type,
          ...(renamedTo !== undefined ? { renamedTo } : {}),
          ...(oldBinding.source ? { beforeBindingSource: oldBinding.source } : {}),
          ...(newBinding.source ? { afterBindingSource: newBinding.source } : {}),
          ...(beforeField.source ? { beforeFieldSource: beforeField.source } : {}),
          ...(renamedTo !== undefined && sameNumberField?.source
            ? { afterFieldSource: sameNumberField.source }
            : {}),
          ...(oldEntry.message.source ? { beforeMessageSource: oldEntry.message.source } : {}),
          ...(newEntry.message.source ? { afterMessageSource: newEntry.message.source } : {}),
          evidenceLevel: 'static_tool',
        });
      }
    }
  }

  diagnostics.sort((a, b) => compareText(diagnosticSortKey(a), diagnosticSortKey(b)));

  return {
    validatorVersion: PROTOBUF_RPC_BODY_FIELD_LOSS_VERSION,
    status: inconclusive ? 'inconclusive' : 'compared',
    diagnostics,
  };
}
