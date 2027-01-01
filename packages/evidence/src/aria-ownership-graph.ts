/** Offline graph checks over caller-normalized ARIA relationships; no DOM is executed. */
export const ARIA_OWNERSHIP_GRAPH_VERSION = '1.0.0';
export const ARIA_OWNERSHIP_GRAPH_MAX_ITEMS = 1000;

export interface AriaOwnershipLocation {
  readonly path: string;
  readonly line: number;
  readonly column?: number;
}
export interface AriaOwnershipDocument {
  readonly documentId: string;
  readonly inventory: 'complete' | 'partial';
}
export interface AriaOwnershipNode {
  readonly documentId: string;
  /** Stable identity unique within the document, independent of the authored DOM id. */
  readonly identity: string;
  readonly id: string;
  readonly location: AriaOwnershipLocation;
}
export interface AriaOwnershipRelationship {
  readonly documentId: string;
  readonly ownerIdentity: string;
  readonly relationship: string;
  readonly targetId: string;
  readonly location: AriaOwnershipLocation;
}
export interface AriaOwnershipDiagnostic {
  readonly code: 'self-ownership' | 'ownership-cycle' | 'conflicting-owners';
  readonly documentId: string;
  readonly identities: readonly string[];
  readonly locations: readonly AriaOwnershipLocation[];
  readonly evidenceLevel: 'static_tool';
  readonly evidence: { readonly source: 'static_tool'; readonly tier: 0 };
}
export interface AriaOwnershipUnresolved {
  readonly documentId: string;
  readonly ownerIdentity: string;
  readonly targetId: string;
  readonly reason: 'not-found' | 'ambiguous';
  readonly inventory: 'complete' | 'partial';
  readonly location: AriaOwnershipLocation;
}

const invalid = () => new Error('invalid normalized input');
const validId = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9_@][A-Za-z0-9_@./:-]{0,127}$/.test(value);
const validLocation = (value: unknown): value is AriaOwnershipLocation => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const loc = value as AriaOwnershipLocation;
  return (
    typeof loc.path === 'string' &&
    loc.path.length > 0 &&
    loc.path.length <= 512 &&
    !loc.path.startsWith('/') &&
    !loc.path.includes('\\') &&
    !loc.path.split('/').some((part) => part === '' || part === '.' || part === '..') &&
    Number.isSafeInteger(loc.line) &&
    loc.line > 0 &&
    (loc.column === undefined || (Number.isSafeInteger(loc.column) && loc.column > 0))
  );
};
const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const locKey = (location: AriaOwnershipLocation) =>
  JSON.stringify([location.path, location.line, location.column ?? 0]);
const copyLocation = (location: AriaOwnershipLocation): AriaOwnershipLocation => ({
  path: location.path,
  line: location.line,
  ...(location.column === undefined ? {} : { column: location.column }),
});

/** Analyze uniquely resolved aria-owns references within each supplied document scope. */
export function analyzeAriaOwnershipGraph(input: {
  readonly documents: readonly AriaOwnershipDocument[];
  readonly nodes: readonly AriaOwnershipNode[];
  readonly relationships: readonly AriaOwnershipRelationship[];
}): {
  readonly validatorVersion: typeof ARIA_OWNERSHIP_GRAPH_VERSION;
  readonly evidenceLevel: 'static_tool';
  readonly diagnostics: readonly AriaOwnershipDiagnostic[];
  readonly unresolved: readonly AriaOwnershipUnresolved[];
} {
  if (
    !input ||
    typeof input !== 'object' ||
    !Array.isArray(input.documents) ||
    !Array.isArray(input.nodes) ||
    !Array.isArray(input.relationships) ||
    input.documents.length > ARIA_OWNERSHIP_GRAPH_MAX_ITEMS ||
    input.nodes.length > ARIA_OWNERSHIP_GRAPH_MAX_ITEMS ||
    input.relationships.length > ARIA_OWNERSHIP_GRAPH_MAX_ITEMS
  )
    throw invalid();

  const documents = new Map<string, AriaOwnershipDocument>();
  for (const document of input.documents) {
    if (
      !document ||
      !validId(document.documentId) ||
      !['complete', 'partial'].includes(document.inventory) ||
      documents.has(document.documentId)
    )
      throw invalid();
    documents.set(document.documentId, document);
  }
  const nodesByIdentity = new Map<string, AriaOwnershipNode>();
  const nodesById = new Map<string, AriaOwnershipNode[]>();
  for (const node of input.nodes) {
    if (
      !node ||
      !documents.has(node.documentId) ||
      !validId(node.identity) ||
      !validId(node.id) ||
      !validLocation(node.location)
    )
      throw invalid();
    const identityKey = JSON.stringify([node.documentId, node.identity]);
    if (nodesByIdentity.has(identityKey)) throw invalid();
    const normalized = { ...node, location: copyLocation(node.location) };
    nodesByIdentity.set(identityKey, normalized);
    const idKey = JSON.stringify([node.documentId, node.id]);
    nodesById.set(idKey, [...(nodesById.get(idKey) ?? []), normalized]);
  }

  type Edge = { doc: string; owner: string; child: string; locations: AriaOwnershipLocation[] };
  const edges = new Map<string, Edge>();
  const unresolved: AriaOwnershipUnresolved[] = [];
  for (const relationship of input.relationships) {
    if (
      !relationship ||
      !documents.has(relationship.documentId) ||
      !validId(relationship.ownerIdentity) ||
      !validId(relationship.targetId) ||
      typeof relationship.relationship !== 'string' ||
      relationship.relationship.length > 64 ||
      !validLocation(relationship.location)
    )
      throw invalid();
    if (relationship.relationship !== 'aria-owns') continue;
    const ownerKey = JSON.stringify([relationship.documentId, relationship.ownerIdentity]);
    if (!nodesByIdentity.has(ownerKey)) throw invalid();
    const targets =
      nodesById.get(JSON.stringify([relationship.documentId, relationship.targetId])) ?? [];
    if (targets.length !== 1) {
      unresolved.push({
        documentId: relationship.documentId,
        ownerIdentity: relationship.ownerIdentity,
        targetId: relationship.targetId,
        reason: targets.length === 0 ? 'not-found' : 'ambiguous',
        inventory: documents.get(relationship.documentId)!.inventory,
        location: copyLocation(relationship.location),
      });
      continue;
    }
    const child = targets[0]!.identity;
    const key = JSON.stringify([relationship.documentId, relationship.ownerIdentity, child]);
    const previous = edges.get(key);
    if (previous) {
      if (
        !previous.locations.some((location) => locKey(location) === locKey(relationship.location))
      )
        previous.locations.push(copyLocation(relationship.location));
    } else {
      edges.set(key, {
        doc: relationship.documentId,
        owner: relationship.ownerIdentity,
        child,
        locations: [copyLocation(relationship.location)],
      });
    }
  }

  const diagnostics: AriaOwnershipDiagnostic[] = [];
  const edgeList = [...edges.values()];
  const emit = (
    code: AriaOwnershipDiagnostic['code'],
    doc: string,
    identities: string[],
    locations: AriaOwnershipLocation[],
  ) => {
    diagnostics.push({
      code,
      documentId: doc,
      identities: [...new Set(identities)].sort(cmp),
      locations: [
        ...new Map(locations.map((location) => [locKey(location), location])).values(),
      ].sort((a, b) => cmp(locKey(a), locKey(b))),
      evidenceLevel: 'static_tool',
      evidence: { source: 'static_tool', tier: 0 },
    });
  };
  for (const edge of edgeList)
    if (edge.owner === edge.child) emit('self-ownership', edge.doc, [edge.owner], edge.locations);

  const byChild = new Map<string, Edge[]>();
  for (const edge of edgeList) {
    const key = JSON.stringify([edge.doc, edge.child]);
    byChild.set(key, [...(byChild.get(key) ?? []), edge]);
  }
  for (const edgesForChild of byChild.values()) {
    const owners = [...new Set(edgesForChild.map((edge) => edge.owner))].sort(cmp);
    if (owners.length > 1)
      emit(
        'conflicting-owners',
        edgesForChild[0]!.doc,
        [edgesForChild[0]!.child, ...owners],
        edgesForChild.flatMap((edge) => edge.locations),
      );
  }

  // Tarjan strongly connected components identify each multi-node ownership cycle once.
  const adjacency = new Map<string, Edge[]>();
  for (const edge of edgeList) {
    const key = JSON.stringify([edge.doc, edge.owner]);
    adjacency.set(key, [...(adjacency.get(key) ?? []), edge]);
  }
  const visited = new Set<string>();
  const active = new Set<string>();
  const index = new Map<string, number>();
  const low = new Map<string, number>();
  const stack: string[] = [];
  let nextIndex = 0;
  const visit = (key: string) => {
    visited.add(key);
    active.add(key);
    index.set(key, nextIndex);
    low.set(key, nextIndex++);
    stack.push(key);
    for (const edge of adjacency.get(key) ?? []) {
      const target = JSON.stringify([edge.doc, edge.child]);
      if (!visited.has(target)) {
        visit(target);
        low.set(key, Math.min(low.get(key)!, low.get(target)!));
      } else if (active.has(target)) low.set(key, Math.min(low.get(key)!, index.get(target)!));
    }
    if (low.get(key) !== index.get(key)) return;
    const component: string[] = [];
    let member: string;
    do {
      member = stack.pop()!;
      active.delete(member);
      component.push(member);
    } while (member !== key);
    const identities = component.map((entry) => JSON.parse(entry) as [string, string]);
    const doc = identities[0]![0];
    const members = new Set(identities.map((entry) => entry[1]));
    if (members.size > 1) {
      const cycleEdges = edgeList.filter(
        (edge) => edge.doc === doc && members.has(edge.owner) && members.has(edge.child),
      );
      emit(
        'ownership-cycle',
        doc,
        [...members],
        cycleEdges.flatMap((edge) => edge.locations),
      );
    }
  };
  for (const node of nodesByIdentity.values()) {
    const key = JSON.stringify([node.documentId, node.identity]);
    if (!visited.has(key)) visit(key);
  }

  const codeOrder = { 'self-ownership': 0, 'ownership-cycle': 1, 'conflicting-owners': 2 };
  diagnostics.sort(
    (a, b) =>
      cmp(a.documentId, b.documentId) ||
      codeOrder[a.code] - codeOrder[b.code] ||
      cmp(a.identities.join('\0'), b.identities.join('\0')),
  );
  unresolved.sort(
    (a, b) =>
      cmp(a.documentId, b.documentId) ||
      cmp(a.ownerIdentity, b.ownerIdentity) ||
      cmp(a.targetId, b.targetId) ||
      cmp(locKey(a.location), locKey(b.location)),
  );
  return {
    validatorVersion: ARIA_OWNERSHIP_GRAPH_VERSION,
    evidenceLevel: 'static_tool',
    diagnostics,
    unresolved,
  };
}
