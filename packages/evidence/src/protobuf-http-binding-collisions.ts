import { diffProtobufRpcs } from './protobuf-rpc-delta.js';
import type {
  ProtobufRpcHttpBinding,
  ProtobufRpcHttpInventory,
  ProtobufRpcHttpMethod,
  ProtobufRpcHttpService,
  ProtobufSourceRef,
} from './protobuf-rpc-http-binding-loss.js';

export type {
  ProtobufRpcHttpBinding,
  ProtobufRpcHttpInventory,
  ProtobufRpcHttpMethod,
  ProtobufRpcHttpService,
  ProtobufSourceRef,
};

/** Offline comparison of decoded google.api.http bindings for newly colliding verb/route pairs. */
export const PROTOBUF_HTTP_BINDING_COLLISIONS_VERSION = '1.0.0';

export type ProtobufHttpBindingPosition = 'primary' | 'additional';

export interface ProtobufHttpBindingRef {
  readonly fullName: string;
  readonly methodName: string;
  readonly position: ProtobufHttpBindingPosition;
  readonly path: string;
  readonly body: string;
  readonly source?: ProtobufSourceRef;
}

export type ProtobufHttpBindingCollisionDiagnostic =
  | {
      readonly code: 'http-binding-collision';
      readonly verb: string;
      readonly normalizedPath: string;
      readonly bindings: readonly [ProtobufHttpBindingRef, ProtobufHttpBindingRef];
      readonly evidenceLevel: 'static_tool';
    }
  | {
      readonly code: 'unsupported-binding-template';
      readonly reason: 'custom-verb' | 'wildcard-template' | 'unsupported-template';
      readonly side: 'before' | 'after';
      readonly fullName: string;
      readonly methodName: string;
      readonly position: ProtobufHttpBindingPosition;
      readonly verb: string;
      readonly path: string;
      readonly source?: ProtobufSourceRef;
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
    }
  | {
      readonly code: 'collision-limit-exceeded';
      readonly limit: number;
      readonly evidenceLevel: 'static_tool';
    };

export interface ProtobufHttpBindingCollisionsResult {
  readonly validatorVersion: typeof PROTOBUF_HTTP_BINDING_COLLISIONS_VERSION;
  readonly status: 'compared' | 'inconclusive';
  readonly diagnostics: readonly ProtobufHttpBindingCollisionDiagnostic[];
}

const MAX_BINDINGS = 10_000;
const MAX_ADDITIONAL_BINDINGS = 1_000;
const MAX_SEGMENTS = 64;
const MAX_COLLISIONS = 10_000;

const VERB_RE = /^[A-Z][A-Z0-9-]{0,15}$/;
const SOURCE_FILE_RE = /^[A-Za-z0-9_-][A-Za-z0-9_.-]*(?:\/[A-Za-z0-9_-][A-Za-z0-9_.-]*)*$/;
const PLACEHOLDER_RE = /^\{[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*\}$/;
const LITERAL_SEGMENT_RE = /^[A-Za-z0-9._-]*$/;

const compareText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const invalid = (): never => {
  throw new Error('invalid normalized input');
};
const hasControl = (value: string): boolean =>
  [...value].some((character) => {
    const code = character.charCodeAt(0);
    return code <= 0x20 || code === 0x7f;
  });
const isObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

interface PositionedBinding {
  readonly position: ProtobufHttpBindingPosition;
  readonly binding: ProtobufRpcHttpBinding;
}

type NormalizedTemplate =
  | { readonly ok: true; readonly normalizedPath: string }
  | {
      readonly ok: false;
      readonly reason: 'custom-verb' | 'wildcard-template' | 'unsupported-template';
    };

function validateBinding(raw: unknown): ProtobufRpcHttpBinding {
  if (!isObject(raw)) return invalid();
  const { verb, path, body, source } = raw;
  if (
    typeof verb !== 'string' ||
    !VERB_RE.test(verb) ||
    typeof path !== 'string' ||
    path.length < 2 ||
    path.length > 2048 ||
    !path.startsWith('/') ||
    /[?#]/.test(path) ||
    hasControl(path) ||
    typeof body !== 'string' ||
    body.length > 256 ||
    hasControl(body)
  ) {
    return invalid();
  }
  if (source !== undefined) {
    if (
      !isObject(source) ||
      typeof source.file !== 'string' ||
      source.file.length === 0 ||
      source.file.length > 512 ||
      !SOURCE_FILE_RE.test(source.file) ||
      typeof source.line !== 'number' ||
      !Number.isSafeInteger(source.line) ||
      source.line < 1
    ) {
      return invalid();
    }
    return { verb, path, body, source: { file: source.file, line: source.line } };
  }
  return { verb, path, body };
}

function getPositionedBindings(method: ProtobufRpcHttpMethod): PositionedBinding[] {
  const rawAdditional = method.additionalHttpBindings ?? [];
  if (!Array.isArray(rawAdditional) || rawAdditional.length > MAX_ADDITIONAL_BINDINGS) {
    return invalid();
  }
  const all: PositionedBinding[] = [];
  if (method.primaryHttpBinding !== undefined) {
    all.push({ position: 'primary', binding: validateBinding(method.primaryHttpBinding) });
  }
  for (let i = 0; i < rawAdditional.length; i++) {
    if (!(i in rawAdditional)) return invalid();
    all.push({ position: 'additional', binding: validateBinding(rawAdditional[i]) });
  }
  const seenExact = new Set<string>();
  for (const item of all) {
    const key = `${item.binding.verb}\0${item.binding.path}`;
    if (seenExact.has(key)) return invalid();
    seenExact.add(key);
  }
  return all;
}

function normalizePathTemplate(path: string): NormalizedTemplate {
  const segments = path.slice(1).split('/');
  if (segments.length > MAX_SEGMENTS) return invalid();
  if (path.includes(':')) {
    return { ok: false, reason: 'custom-verb' };
  }
  if (path.includes('*') || path.includes('=')) {
    return { ok: false, reason: 'wildcard-template' };
  }
  const normalizedSegments: string[] = [];
  for (const segment of segments) {
    if (PLACEHOLDER_RE.test(segment)) {
      normalizedSegments.push('{}');
    } else if (LITERAL_SEGMENT_RE.test(segment)) {
      normalizedSegments.push(segment);
    } else {
      return { ok: false, reason: 'unsupported-template' };
    }
  }
  return { ok: true, normalizedPath: `/${normalizedSegments.join('/')}` };
}

const rpcId = (fullName: string, methodName: string): string => `${fullName}\0${methodName}`;
const routeKey = (verb: string, normalizedPath: string): string => `${verb}\0${normalizedPath}`;
const pairKey = (idA: string, idB: string): string =>
  compareText(idA, idB) <= 0 ? `${idA}\x01${idB}` : `${idB}\x01${idA}`;

function bindingPreferenceCompare(a: ProtobufHttpBindingRef, b: ProtobufHttpBindingRef): number {
  if (a.position !== b.position) return a.position === 'primary' ? -1 : 1;
  const pathCmp = compareText(a.path, b.path);
  if (pathCmp !== 0) return pathCmp;
  const bodyCmp = compareText(a.body, b.body);
  if (bodyCmp !== 0) return bodyCmp;
  const fileCmp = compareText(a.source?.file ?? '', b.source?.file ?? '');
  if (fileCmp !== 0) return fileCmp;
  return (a.source?.line ?? 0) - (b.source?.line ?? 0);
}

interface CollectedInventory {
  readonly routes: Map<
    string,
    { verb: string; normalizedPath: string; byRpc: Map<string, ProtobufHttpBindingRef> }
  >;
  readonly incompleteServices: Set<string>;
}

function collectInventory(
  side: 'before' | 'after',
  inventory: ProtobufRpcHttpInventory,
  diagnostics: ProtobufHttpBindingCollisionDiagnostic[],
): { collected: CollectedInventory; inconclusive: boolean } {
  let inconclusive = false;
  let totalBindings = 0;
  const routes: CollectedInventory['routes'] = new Map();
  const incompleteServices = new Set<string>();

  if (inventory.status !== 'complete') {
    inconclusive = true;
    diagnostics.push({
      code: inventory.status === 'unknown' ? 'inventory-unknown' : 'inventory-incomplete',
      side,
      evidenceLevel: 'static_tool',
    });
  }

  for (const svc of inventory.services) {
    if (svc.incomplete) {
      inconclusive = true;
      incompleteServices.add(svc.fullName);
      diagnostics.push({
        code: 'incomplete-service',
        fullName: svc.fullName,
        side,
        evidenceLevel: 'static_tool',
      });
    }
    for (const rpc of svc.methods) {
      const positioned = getPositionedBindings(rpc);
      totalBindings += positioned.length;
      if (totalBindings > MAX_BINDINGS) return invalid();
      const id = rpcId(svc.fullName, rpc.name);
      for (const { position, binding } of positioned) {
        const normalized = normalizePathTemplate(binding.path);
        if (!normalized.ok) {
          inconclusive = true;
          diagnostics.push({
            code: 'unsupported-binding-template',
            reason: normalized.reason,
            side,
            fullName: svc.fullName,
            methodName: rpc.name,
            position,
            verb: binding.verb,
            path: binding.path,
            ...(binding.source ? { source: binding.source } : {}),
            evidenceLevel: 'static_tool',
          });
          continue;
        }
        const key = routeKey(binding.verb, normalized.normalizedPath);
        let entry = routes.get(key);
        if (!entry) {
          entry = {
            verb: binding.verb,
            normalizedPath: normalized.normalizedPath,
            byRpc: new Map(),
          };
          routes.set(key, entry);
        }
        const ref: ProtobufHttpBindingRef = {
          fullName: svc.fullName,
          methodName: rpc.name,
          position,
          path: binding.path,
          body: binding.body,
          ...(binding.source ? { source: binding.source } : {}),
        };
        const existing = entry.byRpc.get(id);
        if (!existing || bindingPreferenceCompare(ref, existing) < 0) {
          entry.byRpc.set(id, ref);
        }
      }
    }
  }

  return { collected: { routes, incompleteServices }, inconclusive };
}

function diagnosticSortKey(diagnostic: ProtobufHttpBindingCollisionDiagnostic): string {
  switch (diagnostic.code) {
    case 'http-binding-collision':
      return `1\0${diagnostic.verb}\0${diagnostic.normalizedPath}\0${diagnostic.bindings[0].fullName}\0${diagnostic.bindings[0].methodName}\0${diagnostic.bindings[1].fullName}\0${diagnostic.bindings[1].methodName}`;
    case 'unsupported-binding-template':
      return `2\0${diagnostic.side}\0${diagnostic.fullName}\0${diagnostic.methodName}\0${diagnostic.position}\0${diagnostic.verb}\0${diagnostic.path}\0${diagnostic.reason}`;
    case 'incomplete-service':
      return `3\0${diagnostic.side}\0${diagnostic.fullName}`;
    case 'inventory-incomplete':
    case 'inventory-unknown':
      return `0\0${diagnostic.side}\0${diagnostic.code}`;
    case 'collision-limit-exceeded':
      return `4\0${diagnostic.limit}`;
  }
}

/** Caller must authenticate and bind both decoded inventories to the intended revisions. */
export function diffProtobufHttpBindingCollisions(input: {
  readonly before: ProtobufRpcHttpInventory;
  readonly after: ProtobufRpcHttpInventory;
}): ProtobufHttpBindingCollisionsResult {
  if (!isObject(input)) return invalid();
  // Reuse the canonical bounded validator for service and method identities.
  diffProtobufRpcs(input);

  const diagnostics: ProtobufHttpBindingCollisionDiagnostic[] = [];
  const beforeResult = collectInventory('before', input.before, diagnostics);
  const afterResult = collectInventory('after', input.after, diagnostics);
  let inconclusive = beforeResult.inconclusive || afterResult.inconclusive;

  if (input.before.status === 'complete') {
    const preExisting = new Map<string, Set<string>>();
    for (const [key, entry] of beforeResult.collected.routes) {
      const ids = [...entry.byRpc.keys()].sort(compareText);
      if (ids.length < 2) continue;
      const pairs = new Set<string>();
      for (let i = 0; i < ids.length; i++) {
        for (let j = i + 1; j < ids.length; j++) {
          pairs.add(pairKey(ids[i]!, ids[j]!));
        }
      }
      preExisting.set(key, pairs);
    }

    let emittedCollisions = 0;
    let limitExceeded = false;
    const routeKeys = [...afterResult.collected.routes.keys()].sort(compareText);
    for (const key of routeKeys) {
      if (limitExceeded) break;
      const entry = afterResult.collected.routes.get(key)!;
      const ids = [...entry.byRpc.keys()].sort(compareText);
      if (ids.length < 2) continue;
      const oldPairs = preExisting.get(key);
      for (let i = 0; i < ids.length && !limitExceeded; i++) {
        const refA = entry.byRpc.get(ids[i]!)!;
        for (let j = i + 1; j < ids.length; j++) {
          const refB = entry.byRpc.get(ids[j]!)!;
          if (
            beforeResult.collected.incompleteServices.has(refA.fullName) ||
            beforeResult.collected.incompleteServices.has(refB.fullName)
          ) {
            continue;
          }
          if (oldPairs?.has(pairKey(ids[i]!, ids[j]!))) continue;
          if (emittedCollisions >= MAX_COLLISIONS) {
            inconclusive = true;
            limitExceeded = true;
            diagnostics.push({
              code: 'collision-limit-exceeded',
              limit: MAX_COLLISIONS,
              evidenceLevel: 'static_tool',
            });
            break;
          }
          emittedCollisions += 1;
          diagnostics.push({
            code: 'http-binding-collision',
            verb: entry.verb,
            normalizedPath: entry.normalizedPath,
            bindings: [refA, refB],
            evidenceLevel: 'static_tool',
          });
        }
      }
    }
  }

  diagnostics.sort((a, b) => compareText(diagnosticSortKey(a), diagnosticSortKey(b)));

  return {
    validatorVersion: PROTOBUF_HTTP_BINDING_COLLISIONS_VERSION,
    status: inconclusive ? 'inconclusive' : 'compared',
    diagnostics,
  };
}
