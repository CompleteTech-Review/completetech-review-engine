import {
  diffProtobufFieldMaskPaths,
  type ProtobufFieldMaskBreakReason,
  type ProtobufFieldMaskInventory,
  type ProtobufFieldMaskPathEntry,
  type ProtobufFieldMaskPathsResult,
} from './protobuf-field-mask-paths.js';
import {
  diffProtobufRpcHttpBindingLoss,
  type ProtobufRpcHttpBinding,
  type ProtobufRpcHttpInventory,
  type ProtobufRpcHttpMethod,
  type ProtobufSourceRef,
} from './protobuf-rpc-http-binding-loss.js';

export const PROTOBUF_HTTP_SELECTOR_REACH_VERSION = '1.0.0';

export interface ProtobufHttpSelectorReachInput {
  readonly beforeRpcs: ProtobufRpcHttpInventory;
  readonly afterRpcs: ProtobufRpcHttpInventory;
  readonly beforeMessages: ProtobufFieldMaskInventory;
  readonly afterMessages: ProtobufFieldMaskInventory;
}

type Side = 'before' | 'after';
type Position = 'primary' | 'additional';

interface RetainedSelector {
  readonly fullName: string;
  readonly methodName: string;
  readonly requestType: string;
  readonly verb: string;
  readonly path: string;
  readonly body: string;
  readonly beforeBinding: Position;
  readonly afterBinding: Position;
  readonly beforeSource?: ProtobufSourceRef;
  readonly afterSource?: ProtobufSourceRef;
  readonly evidenceLevel: 'static_tool';
}

export type ProtobufHttpSelectorReachDiagnostic =
  | {
      readonly code: 'inventory-incomplete' | 'inventory-unknown';
      readonly inventory: 'rpcs' | 'messages';
      readonly side: Side;
      readonly evidenceLevel: 'static_tool';
    }
  | {
      readonly code: 'incomplete-service';
      readonly fullName: string;
      readonly side: Side;
      readonly evidenceLevel: 'static_tool';
    }
  | (RetainedSelector & { readonly code: 'missing-root-message'; readonly side: Side })
  | (RetainedSelector & {
      readonly code: 'missing-descriptor' | 'incomplete-message';
      readonly side: Side;
      readonly messageFullName: string;
      readonly segment: string;
      readonly segmentIndex: number;
      readonly source?: ProtobufSourceRef;
    })
  | (RetainedSelector & {
      readonly code: 'broken-body-selector';
      readonly parentMessage: string;
      readonly segment: string;
      readonly segmentIndex: number;
      readonly reason: ProtobufFieldMaskBreakReason;
      readonly afterFieldSource?: ProtobufSourceRef;
    });

export interface ProtobufHttpSelectorReachResult {
  readonly validatorVersion: typeof PROTOBUF_HTTP_SELECTOR_REACH_VERSION;
  readonly status: 'compared' | 'inconclusive';
  readonly diagnostics: readonly ProtobufHttpSelectorReachDiagnostic[];
}

interface Route {
  readonly fullName: string;
  readonly method: ProtobufRpcHttpMethod;
  readonly binding: ProtobufRpcHttpBinding;
  readonly position: Position;
}

const MAX_SEGMENTS = 32;
const FIELD_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;

// HTTP validation has already bounded names, selectors and routes and excluded NULs.
function explicitRoutes(inventory: ProtobufRpcHttpInventory): Map<string, Route> {
  const routes = new Map<string, Route>();
  for (const { fullName, methods } of inventory.services) {
    for (const method of methods) {
      const add = (binding: ProtobufRpcHttpBinding, position: Position) => {
        const { verb, path, body } = binding;
        if (body === '' || body === '*') return;
        const segments = body.split('.');
        if (segments.length > MAX_SEGMENTS || segments.some((name) => !FIELD_NAME.test(name))) {
          throw new Error('invalid normalized input');
        }
        routes.set(`${fullName}\0${method.name}\0${verb}\0${path}`, {
          fullName,
          method,
          binding,
          position,
        });
      };
      if (method.primaryHttpBinding) add(method.primaryHttpBinding, 'primary');
      const { additionalHttpBindings = [] } = method;
      if (!Array.isArray(additionalHttpBindings)) throw new Error('invalid normalized input');
      for (const binding of additionalHttpBindings) add(binding, 'additional');
    }
  }
  return routes;
}

function sameSignature(a: ProtobufRpcHttpMethod, b: ProtobufRpcHttpMethod): boolean {
  return (
    a.requestType === b.requestType &&
    a.responseType === b.responseType &&
    (a.clientStreaming ?? false) === (b.clientStreaming ?? false) &&
    (a.serverStreaming ?? false) === (b.serverStreaming ?? false)
  );
}

function copySource({ file, line }: ProtobufSourceRef): ProtobufSourceRef {
  return { file, line };
}

const selectorKey = (root: string, body: string) => `${root}\0${body}`;

function retainedSelectors(
  beforeRpcs: ProtobufRpcHttpInventory,
  afterRpcs: ProtobufRpcHttpInventory,
): RetainedSelector[] {
  const before = explicitRoutes(beforeRpcs);
  const after = explicitRoutes(afterRpcs);
  const selectors: RetainedSelector[] = [];
  for (const key of [...before.keys()].sort()) {
    const old = before.get(key)!;
    const next = after.get(key);
    if (!next || next.binding.body !== old.binding.body || !sameSignature(old.method, next.method))
      continue;
    const { verb, path, body } = old.binding;
    const { name: methodName, requestType } = old.method;
    selectors.push({
      fullName: old.fullName,
      methodName,
      requestType,
      verb,
      path,
      body,
      beforeBinding: old.position,
      afterBinding: next.position,
      ...(old.binding.source ? { beforeSource: copySource(old.binding.source) } : {}),
      ...(next.binding.source ? { afterSource: copySource(next.binding.source) } : {}),
      evidenceLevel: 'static_tool',
    });
  }
  return selectors;
}

type PathDiagnostic = Extract<
  ProtobufFieldMaskPathsResult['diagnostics'][number],
  { readonly rootMessage: string }
>;

function describeSelector(
  selector: RetainedSelector,
  item: PathDiagnostic,
): ProtobufHttpSelectorReachDiagnostic {
  if (item.code === 'broken-field-mask-path') {
    return {
      ...selector,
      code: 'broken-body-selector',
      parentMessage: item.parentMessage,
      segment: item.segment,
      segmentIndex: item.segmentIndex,
      reason: item.reason,
      ...(item.afterSource ? { afterFieldSource: item.afterSource } : {}),
    };
  }
  if (item.code === 'missing-root-message') {
    return { ...selector, code: item.code, side: item.side };
  }
  return {
    ...selector,
    code: item.code,
    side: item.side,
    messageFullName: item.messageFullName,
    segment: item.segment,
    segmentIndex: item.segmentIndex,
    ...(item.source ? { source: item.source } : {}),
  };
}

/** Caller must authenticate the decoded annotations and messages for each revision. */
export function diffProtobufHttpSelectorReach(
  input: ProtobufHttpSelectorReachInput,
): ProtobufHttpSelectorReachResult {
  if (!input || typeof input !== 'object' || Array.isArray(input))
    throw new Error('invalid normalized input');
  const { beforeRpcs, afterRpcs, beforeMessages, afterMessages } = input;
  // Reuse the canonical inventory validation and completeness notices, leaving
  // removed routes and changed selector text to the HTTP binding comparator.
  const http = diffProtobufRpcHttpBindingLoss({ before: beforeRpcs, after: afterRpcs });
  const diagnostics: ProtobufHttpSelectorReachDiagnostic[] = [];
  for (const item of http.diagnostics) {
    if (item.code === 'incomplete-service') diagnostics.push(item);
    if (item.code === 'inventory-incomplete' || item.code === 'inventory-unknown') {
      diagnostics.push({ ...item, inventory: 'rpcs' });
    }
  }

  const selectors = retainedSelectors(beforeRpcs, afterRpcs);
  const paths = new Map<string, ProtobufFieldMaskPathEntry>();
  for (const { requestType, body } of selectors) {
    paths.set(selectorKey(requestType, body), { rootMessage: requestType, path: body });
  }
  // Walk each distinct request/selector pair once, even for shared request types.
  const reach = diffProtobufFieldMaskPaths({
    before: beforeMessages,
    after: afterMessages,
    paths: [...paths.values()],
  });
  const bySelector = new Map<string, PathDiagnostic[]>();
  for (const item of reach.diagnostics) {
    if (!('rootMessage' in item)) {
      diagnostics.push({ ...item, inventory: 'messages' });
      continue;
    }
    const key = selectorKey(item.rootMessage, item.path);
    const entries = bySelector.get(key) ?? [];
    entries.push(item);
    bySelector.set(key, entries);
  }
  for (const selector of selectors) {
    const key = selectorKey(selector.requestType, selector.body);
    for (const item of bySelector.get(key) ?? []) {
      diagnostics.push(describeSelector(selector, item));
    }
  }
  return {
    validatorVersion: PROTOBUF_HTTP_SELECTOR_REACH_VERSION,
    status:
      http.status === 'inconclusive' || reach.status === 'inconclusive'
        ? 'inconclusive'
        : 'compared',
    diagnostics,
  };
}
