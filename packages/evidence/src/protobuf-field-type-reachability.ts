import type { ProtobufFieldDiagnostic } from './protobuf-field-delta.js';
import type { ProtobufInventoryStatus, ProtobufSourceRef } from './protobuf-field-delta.js';

/** Offline trace from changed protobuf fields to caller-inventoried RPC message roots. */
export const PROTOBUF_FIELD_TYPE_REACHABILITY_VERSION = '1.0.0';

export interface ProtobufMessageReference {
  readonly fromType: string;
  readonly fieldNumber: number;
  readonly fieldName: string;
  readonly toType: string;
}

export interface ProtobufReferenceGraph {
  readonly status: ProtobufInventoryStatus;
  readonly messageTypes: readonly string[];
  readonly edges: readonly ProtobufMessageReference[];
}

export interface ProtobufReachabilityRpcMethod {
  readonly name: string;
  readonly requestType: string;
  readonly responseType: string;
  readonly clientStreaming?: boolean;
  readonly serverStreaming?: boolean;
  readonly source?: ProtobufSourceRef;
}

export interface ProtobufReachabilityService {
  readonly fullName: string;
  readonly methods: readonly ProtobufReachabilityRpcMethod[];
  readonly incomplete?: boolean;
  readonly source?: ProtobufSourceRef;
}

export interface ProtobufServiceInventory {
  readonly status: ProtobufInventoryStatus;
  readonly services: readonly ProtobufReachabilityService[];
}

export interface ProtobufFieldPathStep {
  readonly messageType: string;
  readonly fieldNumber: number;
  readonly fieldName: string;
  /** Null marks the changed field itself, whose changed type is not traversed. */
  readonly messageTypeTarget: string | null;
}

export interface ProtobufFieldTypeImpact {
  readonly service: string;
  readonly method: string;
  readonly direction: 'request' | 'response';
  readonly changedType: string;
  readonly fieldNumber: number;
  readonly path: readonly ProtobufFieldPathStep[];
  readonly evidenceLevel: 'static_tool';
}

export interface ProtobufUnreachableFieldChange {
  readonly changedType: string;
  readonly fieldNumber: number;
}

export interface ProtobufUnresolvedReference {
  readonly fromType: string;
  readonly fieldNumber: number;
  readonly toType: string;
}

export interface ProtobufFieldTypeReachabilityResult {
  readonly validatorVersion: typeof PROTOBUF_FIELD_TYPE_REACHABILITY_VERSION;
  readonly status: 'complete' | 'incomplete';
  readonly impacts: readonly ProtobufFieldTypeImpact[];
  readonly unreachable: readonly ProtobufUnreachableFieldChange[];
  readonly unresolvedReferences: readonly ProtobufUnresolvedReference[];
  readonly evidenceLevel: 'static_tool';
}

const MAX_MESSAGES = 1000;
const MAX_EDGES = 10000;
const MAX_SERVICES = 1000;
const MAX_METHODS = 10000;
const FULL_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*$/;
const FIELD_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
const invalid = (): never => {
  throw new Error('invalid normalized input');
};
const plain = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === 'object' && !Array.isArray(v);
const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function normalizeSource(value: unknown): ProtobufSourceRef | undefined {
  if (value === undefined) return undefined;
  if (
    !plain(value) ||
    typeof value.file !== 'string' ||
    value.file.length === 0 ||
    value.file.length > 512 ||
    !/^[A-Za-z0-9_-][A-Za-z0-9_.-]*(?:\/[A-Za-z0-9_-][A-Za-z0-9_.-]*)*$/.test(value.file) ||
    typeof value.line !== 'number' ||
    !Number.isSafeInteger(value.line) ||
    value.line < 1
  )
    return invalid();
  return { file: value.file, line: value.line };
}

function validName(value: unknown): value is string {
  return (
    typeof value === 'string' && value.length > 0 && value.length <= 256 && FULL_NAME_RE.test(value)
  );
}

function normalizeGraph(raw: unknown): {
  status: ProtobufInventoryStatus;
  types: Set<string>;
  edges: ProtobufMessageReference[];
} {
  if (
    !plain(raw) ||
    !['complete', 'incomplete', 'unknown'].includes(String(raw.status)) ||
    !Array.isArray(raw.messageTypes) ||
    raw.messageTypes.length > MAX_MESSAGES ||
    !Array.isArray(raw.edges) ||
    raw.edges.length > MAX_EDGES
  )
    return invalid();
  const types = new Set<string>();
  for (let i = 0; i < raw.messageTypes.length; i++) {
    if (
      !(i in raw.messageTypes) ||
      !validName(raw.messageTypes[i]) ||
      types.has(raw.messageTypes[i] as string)
    )
      return invalid();
    types.add(raw.messageTypes[i] as string);
  }
  const edges: ProtobufMessageReference[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < raw.edges.length; i++) {
    const edge = raw.edges[i];
    if (
      !(i in raw.edges) ||
      !plain(edge) ||
      !validName(edge.fromType) ||
      !validName(edge.toType) ||
      !types.has(edge.fromType) ||
      typeof edge.fieldNumber !== 'number' ||
      !Number.isSafeInteger(edge.fieldNumber) ||
      edge.fieldNumber < 1 ||
      edge.fieldNumber > 536870911 ||
      (edge.fieldNumber >= 19000 && edge.fieldNumber <= 19999) ||
      typeof edge.fieldName !== 'string' ||
      !FIELD_NAME_RE.test(edge.fieldName)
    )
      return invalid();
    const key = `${edge.fromType}\0${edge.fieldNumber}`;
    if (seen.has(key)) return invalid();
    seen.add(key);
    edges.push({
      fromType: edge.fromType,
      fieldNumber: edge.fieldNumber,
      fieldName: edge.fieldName,
      toType: edge.toType,
    });
  }
  return { status: raw.status as ProtobufInventoryStatus, types, edges };
}

function normalizeServices(raw: unknown): {
  status: ProtobufInventoryStatus;
  services: ProtobufReachabilityService[];
} {
  if (
    !plain(raw) ||
    !['complete', 'incomplete', 'unknown'].includes(String(raw.status)) ||
    !Array.isArray(raw.services) ||
    raw.services.length > MAX_SERVICES
  )
    return invalid();
  const names = new Set<string>();
  const services: ProtobufReachabilityService[] = [];
  let total = 0;
  for (let i = 0; i < raw.services.length; i++) {
    const s = raw.services[i];
    if (
      !(i in raw.services) ||
      !plain(s) ||
      !validName(s.fullName) ||
      names.has(s.fullName as string) ||
      !Array.isArray(s.methods) ||
      (s.incomplete !== undefined && typeof s.incomplete !== 'boolean')
    )
      return invalid();
    names.add(s.fullName as string);
    total += s.methods.length;
    if (total > MAX_METHODS) return invalid();
    const methodNames = new Set<string>();
    const methods: ProtobufReachabilityRpcMethod[] = [];
    for (let j = 0; j < s.methods.length; j++) {
      const m = s.methods[j];
      if (
        !(j in s.methods) ||
        !plain(m) ||
        typeof m.name !== 'string' ||
        !/^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(m.name) ||
        methodNames.has(m.name) ||
        !validName(m.requestType) ||
        !validName(m.responseType) ||
        (m.clientStreaming !== undefined && typeof m.clientStreaming !== 'boolean') ||
        (m.serverStreaming !== undefined && typeof m.serverStreaming !== 'boolean')
      )
        return invalid();
      methodNames.add(m.name);
      const source = normalizeSource(m.source);
      methods.push({
        name: m.name,
        requestType: m.requestType,
        responseType: m.responseType,
        clientStreaming: m.clientStreaming as boolean | undefined,
        serverStreaming: m.serverStreaming as boolean | undefined,
        ...(source ? { source } : {}),
      });
    }
    const source = normalizeSource(s.source);
    services.push({
      fullName: s.fullName as string,
      methods,
      incomplete: s.incomplete as boolean | undefined,
      ...(source ? { source } : {}),
    });
  }
  return { status: raw.status as ProtobufInventoryStatus, services };
}

function shortestPath(
  root: string,
  target: string,
  edges: readonly ProtobufMessageReference[],
): ProtobufMessageReference[] | undefined {
  if (root === target) return [];
  const adjacency = new Map<string, ProtobufMessageReference[]>();
  for (const edge of edges) {
    const list = adjacency.get(edge.fromType) ?? [];
    list.push(edge);
    adjacency.set(edge.fromType, list);
  }
  for (const list of adjacency.values())
    list.sort(
      (a, b) =>
        a.fieldNumber - b.fieldNumber || cmp(a.fieldName, b.fieldName) || cmp(a.toType, b.toType),
    );
  const queue: { type: string; path: ProtobufMessageReference[] }[] = [{ type: root, path: [] }];
  const seen = new Set([root]);
  for (let i = 0; i < queue.length; i++) {
    const current = queue[i]!;
    for (const edge of adjacency.get(current.type) ?? []) {
      if (seen.has(edge.toType)) continue;
      const path = [...current.path, edge];
      if (edge.toType === target) return path;
      seen.add(edge.toType);
      queue.push({ type: edge.toType, path });
    }
  }
  return undefined;
}

/** Traces field removals and type changes through a bounded normalized graph; reachability is not breakage proof. */
export function traceProtobufFieldTypeReachability(input: {
  readonly diagnostics: readonly ProtobufFieldDiagnostic[];
  readonly graph: ProtobufReferenceGraph;
  readonly services: ProtobufServiceInventory;
}): ProtobufFieldTypeReachabilityResult {
  if (!plain(input) || !Array.isArray(input.diagnostics) || input.diagnostics.length > 10000)
    return invalid();
  const graph = normalizeGraph(input.graph);
  const inventory = normalizeServices(input.services);
  const changes = input.diagnostics.filter(
    (d) => plain(d) && (d.code === 'changed-field-type' || d.code === 'removed-field'),
  ) as Extract<ProtobufFieldDiagnostic, { code: 'changed-field-type' | 'removed-field' }>[];
  const impacts: ProtobufFieldTypeImpact[] = [];
  const reachable = new Set<string>();
  for (const change of changes) {
    if (
      !validName(change.fullName) ||
      typeof change.fieldNumber !== 'number' ||
      !Number.isSafeInteger(change.fieldNumber)
    )
      return invalid();
    const fieldName = change.code === 'removed-field' ? change.fieldName : change.beforeName;
    for (const service of inventory.services)
      for (const method of service.methods) {
        for (const direction of ['request', 'response'] as const) {
          const root = direction === 'request' ? method.requestType : method.responseType;
          const refs = shortestPath(root, change.fullName, graph.edges);
          if (refs === undefined) continue;
          reachable.add(`${change.fullName}\0${change.fieldNumber}`);
          impacts.push({
            service: service.fullName,
            method: method.name,
            direction,
            changedType: change.fullName,
            fieldNumber: change.fieldNumber,
            path: [
              ...refs.map((ref) => ({
                messageType: ref.fromType,
                fieldNumber: ref.fieldNumber,
                fieldName: ref.fieldName,
                messageTypeTarget: ref.toType,
              })),
              {
                messageType: change.fullName,
                fieldNumber: change.fieldNumber,
                fieldName,
                messageTypeTarget: null,
              },
            ],
            evidenceLevel: 'static_tool',
          });
        }
      }
  }
  impacts.sort(
    (a, b) =>
      cmp(a.service, b.service) ||
      cmp(a.method, b.method) ||
      cmp(a.direction, b.direction) ||
      cmp(a.changedType, b.changedType) ||
      a.fieldNumber - b.fieldNumber,
  );
  const uniqueChanges = new Map<string, ProtobufUnreachableFieldChange>();
  for (const change of changes)
    uniqueChanges.set(`${change.fullName}\0${change.fieldNumber}`, {
      changedType: change.fullName,
      fieldNumber: change.fieldNumber,
    });
  const incomplete =
    graph.status !== 'complete' ||
    inventory.status !== 'complete' ||
    inventory.services.some((s) => s.incomplete);
  const unresolvedReferences = graph.edges
    .filter((edge) => !graph.types.has(edge.toType))
    .map(({ fromType, fieldNumber, toType }) => ({ fromType, fieldNumber, toType }))
    .sort(
      (a, b) =>
        cmp(a.fromType, b.fromType) || a.fieldNumber - b.fieldNumber || cmp(a.toType, b.toType),
    );
  const unreachable = incomplete
    ? []
    : [...uniqueChanges.entries()]
        .filter(([key]) => !reachable.has(key))
        .map(([, value]) => value)
        .sort((a, b) => cmp(a.changedType, b.changedType) || a.fieldNumber - b.fieldNumber);
  return {
    validatorVersion: PROTOBUF_FIELD_TYPE_REACHABILITY_VERSION,
    status: incomplete ? 'incomplete' : 'complete',
    impacts,
    unreachable,
    unresolvedReferences,
    evidenceLevel: 'static_tool',
  };
}
