/** Compares caller-normalized initialization graphs; it does not parse or execute source code. */
export const SHARED_STATE_PUBLICATION_ORDER_VERSION = '1.0.0';

const OBJECT_LIMIT = 100;
const NODE_LIMIT = 500;
const FIELD_LIMIT = 256;
const PUBLICATION_LIMIT = 500;
const EDGE_LIMIT = 5000;

export interface SharedStatePublicationLocation {
  readonly file: string;
  readonly line: number;
  readonly column: number;
}

export interface SharedStatePublicationNode {
  readonly nodeId: string;
  readonly initializes: readonly string[];
  readonly successors: readonly string[];
  readonly publication?: {
    readonly siteId: string;
    readonly location: SharedStatePublicationLocation;
  };
}

export interface SharedStatePublicationGraph {
  /** Caller-assigned identity for the object; field names do not identify objects. */
  readonly objectId: string;
  readonly complete: boolean;
  readonly aliasesResolved: boolean;
  readonly entryNodeId: string;
  readonly requiredFields: readonly string[];
  readonly nodes: readonly SharedStatePublicationNode[];
}

export interface SharedStatePublicationOrderInput {
  readonly before: readonly SharedStatePublicationGraph[];
  readonly after: readonly SharedStatePublicationGraph[];
}

export interface NewlyLostInitializationGuarantee {
  readonly objectId: string;
  readonly siteId: string;
  readonly lostFields: readonly string[];
  readonly location: SharedStatePublicationLocation;
  readonly evidenceLevel: 'model_inferred';
}

export interface SharedStatePublicationOrderReport {
  readonly checkerVersion: typeof SHARED_STATE_PUBLICATION_ORDER_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly findings: readonly NewlyLostInitializationGuarantee[];
  readonly inconclusive: readonly { readonly objectId?: string; readonly reason: string }[];
}

const invalid = (): never => {
  throw new Error('invalid normalized input');
};
const compareText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);

function isId(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 256) return false;
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if (code <= 0x1f || code === 0x7f) return false;
  }
  return true;
}

function normalizeGraphs(value: unknown): Map<string, SharedStatePublicationGraph> {
  if (!Array.isArray(value) || value.length > OBJECT_LIMIT) return invalid();
  const graphs = new Map<string, SharedStatePublicationGraph>();
  let nodeCount = 0;
  let edgeCount = 0;
  let publicationCount = 0;
  for (const raw of value) {
    if (
      !isRecord(raw) ||
      !isId(raw.objectId) ||
      graphs.has(raw.objectId) ||
      typeof raw.complete !== 'boolean' ||
      typeof raw.aliasesResolved !== 'boolean' ||
      !isId(raw.entryNodeId) ||
      !Array.isArray(raw.requiredFields) ||
      raw.requiredFields.length === 0 ||
      raw.requiredFields.length > FIELD_LIMIT ||
      raw.requiredFields.some((field) => !isId(field)) ||
      new Set(raw.requiredFields).size !== raw.requiredFields.length ||
      !Array.isArray(raw.nodes) ||
      raw.nodes.length === 0 ||
      raw.nodes.length > NODE_LIMIT
    )
      return invalid();
    nodeCount += raw.nodes.length;
    if (nodeCount > NODE_LIMIT * OBJECT_LIMIT) return invalid();
    const required = new Set(raw.requiredFields as string[]);
    const nodes = new Map<string, SharedStatePublicationNode>();
    const siteIds = new Set<string>();
    for (const candidate of raw.nodes) {
      if (
        !isRecord(candidate) ||
        !isId(candidate.nodeId) ||
        nodes.has(candidate.nodeId) ||
        !Array.isArray(candidate.initializes) ||
        candidate.initializes.length > FIELD_LIMIT ||
        candidate.initializes.some((field) => !isId(field) || !required.has(field)) ||
        new Set(candidate.initializes).size !== candidate.initializes.length ||
        !Array.isArray(candidate.successors) ||
        candidate.successors.length > NODE_LIMIT ||
        candidate.successors.some((id) => !isId(id)) ||
        new Set(candidate.successors).size !== candidate.successors.length
      )
        return invalid();
      edgeCount += candidate.successors.length;
      if (edgeCount > EDGE_LIMIT) return invalid();
      let publication: SharedStatePublicationNode['publication'];
      if (candidate.publication !== undefined) {
        const site = candidate.publication;
        if (
          !isRecord(site) ||
          !isId(site.siteId) ||
          siteIds.has(site.siteId) ||
          !isRecord(site.location) ||
          typeof site.location.file !== 'string' ||
          site.location.file.length === 0 ||
          site.location.file.length > 512 ||
          !Number.isSafeInteger(site.location.line) ||
          (site.location.line as number) < 1 ||
          !Number.isSafeInteger(site.location.column) ||
          (site.location.column as number) < 1
        )
          return invalid();
        if (++publicationCount > PUBLICATION_LIMIT) return invalid();
        siteIds.add(site.siteId);
        publication = {
          siteId: site.siteId,
          location: {
            file: site.location.file,
            line: site.location.line as number,
            column: site.location.column as number,
          },
        };
      }
      nodes.set(candidate.nodeId, {
        nodeId: candidate.nodeId,
        initializes: [...candidate.initializes] as string[],
        successors: [...candidate.successors] as string[],
        ...(publication ? { publication } : {}),
      });
    }
    if (!nodes.has(raw.entryNodeId)) return invalid();
    for (const node of nodes.values()) {
      if (node.successors.some((successor) => !nodes.has(successor))) return invalid();
    }
    graphs.set(raw.objectId, {
      objectId: raw.objectId,
      complete: raw.complete,
      aliasesResolved: raw.aliasesResolved,
      entryNodeId: raw.entryNodeId,
      requiredFields: [...raw.requiredFields] as string[],
      nodes: [...nodes.values()],
    });
  }
  return graphs;
}

interface PublicationState {
  readonly fields: Set<string>;
  readonly location: SharedStatePublicationLocation;
}

function analyze(graph: SharedStatePublicationGraph): Map<string, PublicationState> {
  const nodes = new Map(graph.nodes.map((node) => [node.nodeId, node]));
  const predecessors = new Map<string, string[]>();
  for (const node of graph.nodes) {
    for (const successor of node.successors) {
      const prior = predecessors.get(successor) ?? [];
      prior.push(node.nodeId);
      predecessors.set(successor, prior);
    }
  }
  const reachable = new Set<string>([graph.entryNodeId]);
  const queue = [graph.entryNodeId];
  for (let index = 0; index < queue.length; index++) {
    for (const successor of nodes.get(queue[index]!)!.successors) {
      if (!reachable.has(successor)) {
        reachable.add(successor);
        queue.push(successor);
      }
    }
  }

  const universe = new Set(graph.requiredFields);
  const incoming = new Map<string, Set<string>>();
  const outgoing = new Map<string, Set<string>>();
  for (const id of reachable) {
    incoming.set(id, id === graph.entryNodeId ? new Set() : new Set(universe));
    outgoing.set(
      id,
      id === graph.entryNodeId ? new Set(nodes.get(id)!.initializes) : new Set(universe),
    );
  }
  let changed = true;
  while (changed) {
    changed = false;
    for (const id of reachable) {
      if (id === graph.entryNodeId) continue;
      const preds = (predecessors.get(id) ?? []).filter((prior) => reachable.has(prior));
      if (preds.length === 0) continue;
      const nextIn = new Set(outgoing.get(preds[0]!)!);
      for (const prior of preds.slice(1)) {
        for (const field of nextIn) if (!outgoing.get(prior)!.has(field)) nextIn.delete(field);
      }
      const nextOut = new Set(nextIn);
      for (const field of nodes.get(id)!.initializes) nextOut.add(field);
      if (!setEqual(incoming.get(id)!, nextIn) || !setEqual(outgoing.get(id)!, nextOut)) {
        incoming.set(id, nextIn);
        outgoing.set(id, nextOut);
        changed = true;
      }
    }
  }
  const publications = new Map<string, PublicationState>();
  for (const id of reachable) {
    const node = nodes.get(id)!;
    if (node.publication) {
      publications.set(node.publication.siteId, {
        fields: new Set(outgoing.get(id)!),
        location: node.publication.location,
      });
    }
  }
  return publications;
}

function setEqual(a: Set<string>, b: Set<string>): boolean {
  return a.size === b.size && [...a].every((value) => b.has(value));
}

/** Reports required fields newly not guaranteed initialized at retained reachable publication sites. */
export function compareSharedStatePublicationOrder(
  input: SharedStatePublicationOrderInput,
): SharedStatePublicationOrderReport {
  if (!isRecord(input)) return invalid();
  const before = normalizeGraphs(input.before);
  const after = normalizeGraphs(input.after);
  const findings: NewlyLostInitializationGuarantee[] = [];
  const inconclusive: { objectId?: string; reason: string }[] = [];
  const baseline = new Map<string, Map<string, PublicationState>>();
  const current = new Map<string, Map<string, PublicationState>>();
  for (const [objectId, graph] of after) {
    const prior = before.get(objectId);
    if (!prior) continue;
    if (!prior.complete || !graph.complete) {
      inconclusive.push({ objectId, reason: 'incomplete-graph' });
      continue;
    }
    if (!prior.aliasesResolved || !graph.aliasesResolved) {
      inconclusive.push({ objectId, reason: 'unresolved-aliases' });
      continue;
    }
    if (
      prior.requiredFields.length !== graph.requiredFields.length ||
      prior.requiredFields.some((field) => !graph.requiredFields.includes(field))
    ) {
      inconclusive.push({ objectId, reason: 'required-fields-changed' });
      continue;
    }
    baseline.set(objectId, analyze(prior));
    current.set(objectId, analyze(graph));
  }
  for (const [objectId, currentSites] of current) {
    const priorSites = baseline.get(objectId)!;
    for (const [siteId, site] of currentSites) {
      const prior = priorSites.get(siteId);
      if (!prior) continue;
      const lostFields = [...before.get(objectId)!.requiredFields]
        .filter((field) => prior.fields.has(field) && !site.fields.has(field))
        .sort(compareText);
      if (lostFields.length > 0) {
        findings.push({
          objectId,
          siteId,
          lostFields,
          location: site.location,
          evidenceLevel: 'model_inferred',
        });
      }
    }
  }
  findings.sort((a, b) => compareText(a.objectId, b.objectId) || compareText(a.siteId, b.siteId));
  inconclusive.sort(
    (a, b) => compareText(a.objectId ?? '', b.objectId ?? '') || compareText(a.reason, b.reason),
  );
  return {
    checkerVersion: SHARED_STATE_PUBLICATION_ORDER_VERSION,
    evidenceLevel: 'model_inferred',
    findings,
    inconclusive,
  };
}
