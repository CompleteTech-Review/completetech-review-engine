import {
  ARIA_RELATIONSHIP_MAX_DOCUMENTS,
  ARIA_RELATIONSHIP_MAX_NODES,
  ARIA_RELATIONSHIP_MAX_TOKENS,
  type AriaRelationshipDocument,
  type AriaRelationshipInput,
  type AriaRelationshipLocation,
  type AriaRelationshipNode,
} from './aria-relationship-targets.js';
import { repositoryRelativePath } from './changed-lines.js';

/** Bounded offline detection of multi-element cycles in normalized aria-labelledby references. */
export const ARIA_LABEL_REFERENCE_CYCLES_VERSION = '1.0.0';
export const ARIA_LABEL_REFERENCE_MAX_DOCUMENTS = ARIA_RELATIONSHIP_MAX_DOCUMENTS;
export const ARIA_LABEL_REFERENCE_MAX_NODES = ARIA_RELATIONSHIP_MAX_NODES;
export const ARIA_LABEL_REFERENCE_MAX_TOKENS = ARIA_RELATIONSHIP_MAX_TOKENS;
export const ARIA_LABEL_REFERENCE_MAX_CHARACTERS = 1_000_000;
export const ARIA_LABEL_REFERENCE_MAX_WITNESS_NODES = 16;
export const ARIA_LABEL_REFERENCE_CYCLE_RULE = 'aria/labelledby-reference-cycle';

export type AriaLabelReferenceCycleInput = AriaRelationshipInput;
export type AriaLabelReferenceCycleRule = typeof ARIA_LABEL_REFERENCE_CYCLE_RULE;

export interface AriaLabelCycleNode {
  readonly id: string;
  readonly location: AriaRelationshipLocation;
}
export interface AriaLabelReferenceCycle {
  readonly document: string;
  readonly treeScope: string;
  readonly memberCount: number;
  readonly locations: readonly AriaRelationshipLocation[];
  readonly witness: readonly AriaLabelCycleNode[];
  readonly witnessTruncated: boolean;
}
export interface AriaLabelReferenceCycleObservation {
  readonly rule: AriaLabelReferenceCycleRule;
  readonly location: AriaRelationshipLocation;
}
export interface AriaLabelReferenceCycleReport {
  readonly validatorVersion: typeof ARIA_LABEL_REFERENCE_CYCLES_VERSION;
  readonly cycles: readonly AriaLabelReferenceCycle[];
  readonly observations: readonly AriaLabelReferenceCycleObservation[];
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}
function hasControlCharacter(value: string): boolean {
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if (code < 32 || code === 127) return true;
  }
  return false;
}
function label(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= 512 &&
    !hasControlCharacter(value)
  );
}
function hasNonWhitespaceControlCharacter(value: string): boolean {
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if ((code < 32 && code !== 9 && code !== 10 && code !== 12 && code !== 13) || code === 127)
      return true;
  }
  return false;
}
function reference(value: unknown): value is string {
  return (
    typeof value === 'string' && value.length <= 100_000 && !hasNonWhitespaceControlCharacter(value)
  );
}
function locationIsValid(value: unknown): value is AriaRelationshipLocation {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const candidate = value as AriaRelationshipLocation;
  if (
    typeof candidate.path !== 'string' ||
    candidate.path.length > 512 ||
    !Number.isSafeInteger(candidate.line) ||
    candidate.line < 1 ||
    (candidate.column !== undefined &&
      (!Number.isSafeInteger(candidate.column) || candidate.column < 1))
  )
    return false;
  try {
    repositoryRelativePath(candidate.path, 'invalid_input');
    return true;
  } catch {
    return false;
  }
}
function copyLocation(location: AriaRelationshipLocation): AriaRelationshipLocation {
  return {
    path: location.path,
    line: location.line,
    ...(location.column === undefined ? {} : { column: location.column }),
  };
}
function compareNodes(left: AriaRelationshipNode, right: AriaRelationshipNode): number {
  return (
    compareText(left.treeScope, right.treeScope) ||
    compareText(left.location.path, right.location.path) ||
    left.location.line - right.location.line ||
    (left.location.column ?? 0) - (right.location.column ?? 0) ||
    compareText(left.id ?? '', right.id ?? '') ||
    compareText(left.ariaLabelledby ?? '', right.ariaLabelledby ?? '') ||
    compareText(left.ariaDescribedby ?? '', right.ariaDescribedby ?? '')
  );
}
function splitTokens(value: string): string[] {
  return value.split(/[\t\n\f\r ]+/).filter(Boolean);
}

/** Iterative Tarjan SCC to stay stack-safe at ARIA_RELATIONSHIP_MAX_NODES. */
function findCyclicComponents(adjacency: readonly (readonly number[])[]): number[][] {
  const count = adjacency.length;
  const indices = new Int32Array(count).fill(-1);
  const lowlink = new Int32Array(count);
  const onStack = new Uint8Array(count);
  const sccStack: number[] = [];
  const callStack: Array<{ node: number; next: number }> = [];
  const components: number[][] = [];
  let nextIndex = 0;

  for (let root = 0; root < count; root++) {
    if (indices[root] !== -1) continue;
    indices[root] = nextIndex;
    lowlink[root] = nextIndex;
    nextIndex++;
    sccStack.push(root);
    onStack[root] = 1;
    callStack.push({ node: root, next: 0 });

    while (callStack.length > 0) {
      const frame = callStack[callStack.length - 1]!;
      const u = frame.node;
      const neighbors = adjacency[u]!;
      if (frame.next < neighbors.length) {
        const v = neighbors[frame.next++]!;
        if (indices[v] === -1) {
          indices[v] = nextIndex;
          lowlink[v] = nextIndex;
          nextIndex++;
          sccStack.push(v);
          onStack[v] = 1;
          callStack.push({ node: v, next: 0 });
        } else if (onStack[v] === 1 && indices[v]! < lowlink[u]!) {
          lowlink[u] = indices[v]!;
        }
      } else {
        callStack.pop();
        if (callStack.length > 0) {
          const parent = callStack[callStack.length - 1]!.node;
          if (lowlink[u]! < lowlink[parent]!) lowlink[parent] = lowlink[u]!;
        }
        if (lowlink[u] === indices[u]) {
          const component: number[] = [];
          while (true) {
            const member = sccStack.pop()!;
            onStack[member] = 0;
            component.push(member);
            if (member === u) break;
          }
          if (component.length >= 2) {
            component.sort((a, b) => a - b);
            components.push(component);
          }
        }
      }
    }
  }

  components.sort((left, right) => left[0]! - right[0]!);
  return components;
}

function findBoundedWitness(
  component: readonly number[],
  adjacency: readonly (readonly number[])[],
): { readonly nodeIndices: readonly number[]; readonly truncated: boolean } {
  const memberSet = new Set(component);
  const start = component[0]!;
  const parent = new Map<number, number>();
  const queue: number[] = [];
  let cyclePrev = -1;

  for (const neighbor of adjacency[start]!) {
    if (!memberSet.has(neighbor) || parent.has(neighbor)) continue;
    parent.set(neighbor, start);
    queue.push(neighbor);
  }

  for (let head = 0; head < queue.length && cyclePrev === -1; head++) {
    const current = queue[head]!;
    for (const neighbor of adjacency[current]!) {
      if (!memberSet.has(neighbor)) continue;
      if (neighbor === start) {
        cyclePrev = current;
        break;
      }
      if (!parent.has(neighbor)) {
        parent.set(neighbor, current);
        queue.push(neighbor);
      }
    }
  }

  const tail: number[] = [];
  let cursor = cyclePrev;
  while (cursor !== -1 && cursor !== start) {
    tail.push(cursor);
    cursor = parent.get(cursor) ?? -1;
  }
  tail.reverse();

  const distinctCount = tail.length + 1;
  const fullWitness = [start, ...tail, start];
  if (distinctCount > ARIA_LABEL_REFERENCE_MAX_WITNESS_NODES) {
    return {
      nodeIndices: fullWitness.slice(0, ARIA_LABEL_REFERENCE_MAX_WITNESS_NODES),
      truncated: true,
    };
  }
  return { nodeIndices: fullWitness, truncated: false };
}

/**
 * Inspects caller-normalized document inventories for cycles spanning distinct
 * elements in aria-labelledby references. Runs no parser, browser, or network I/O.
 */
export function inspectAriaLabelReferenceCycles(
  input: AriaLabelReferenceCycleInput,
): AriaLabelReferenceCycleReport {
  if (
    !input ||
    !Array.isArray(input.documents) ||
    input.documents.length > ARIA_LABEL_REFERENCE_MAX_DOCUMENTS
  )
    throw new Error('invalid normalized input');

  let nodeCount = 0;
  let tokenCount = 0;
  let characters = 0;
  const documentIds = new Set<string>();
  const validatedDocuments: Array<{
    readonly document: AriaRelationshipDocument;
    readonly nodes: readonly AriaRelationshipNode[];
    readonly labelledbyTokens: readonly (readonly string[])[];
  }> = [];

  for (let docIndex = 0; docIndex < input.documents.length; docIndex++) {
    if (!Object.hasOwn(input.documents, docIndex)) throw new Error('invalid normalized input');
    const document = input.documents[docIndex];
    if (
      !document ||
      !label(document.id) ||
      typeof document.complete !== 'boolean' ||
      typeof document.dynamicContent !== 'boolean' ||
      !Array.isArray(document.nodes) ||
      documentIds.has(document.id)
    )
      throw new Error('invalid normalized input');
    documentIds.add(document.id);
    nodeCount += document.nodes.length;
    if (nodeCount > ARIA_LABEL_REFERENCE_MAX_NODES) throw new Error('invalid normalized input');

    const normalizedNodes: AriaRelationshipNode[] = [];
    for (let index = 0; index < document.nodes.length; index++) {
      if (!Object.hasOwn(document.nodes, index)) throw new Error('invalid normalized input');
      const node = document.nodes[index];
      if (
        !node ||
        !label(node.treeScope) ||
        !locationIsValid(node.location) ||
        (node.id !== undefined && !label(node.id)) ||
        (node.ariaLabelledby !== undefined && !reference(node.ariaLabelledby)) ||
        (node.ariaDescribedby !== undefined && !reference(node.ariaDescribedby))
      )
        throw new Error('invalid normalized input');
      characters +=
        document.id.length +
        node.treeScope.length +
        node.location.path.length +
        (node.id?.length ?? 0) +
        (node.ariaLabelledby?.length ?? 0) +
        (node.ariaDescribedby?.length ?? 0);
      if (characters > ARIA_LABEL_REFERENCE_MAX_CHARACTERS)
        throw new Error('invalid normalized input');
      normalizedNodes.push(node);
    }

    normalizedNodes.sort(compareNodes);

    const labelledbyTokens: string[][] = [];
    for (const node of normalizedNodes) {
      const labelTokens = node.ariaLabelledby === undefined ? [] : splitTokens(node.ariaLabelledby);
      tokenCount += labelTokens.length;
      if (tokenCount > ARIA_LABEL_REFERENCE_MAX_TOKENS) throw new Error('invalid normalized input');
      for (const token of labelTokens) {
        if (token.length > 512) throw new Error('invalid normalized input');
      }
      labelledbyTokens.push(labelTokens);

      if (node.ariaDescribedby !== undefined) {
        const describedTokens = splitTokens(node.ariaDescribedby);
        tokenCount += describedTokens.length;
        if (tokenCount > ARIA_LABEL_REFERENCE_MAX_TOKENS)
          throw new Error('invalid normalized input');
        for (const token of describedTokens) {
          if (token.length > 512) throw new Error('invalid normalized input');
        }
      }
    }

    validatedDocuments.push({ document, nodes: normalizedNodes, labelledbyTokens });
  }

  validatedDocuments.sort((left, right) => compareText(left.document.id, right.document.id));

  const cycles: AriaLabelReferenceCycle[] = [];
  const observations: AriaLabelReferenceCycleObservation[] = [];

  for (const { document, nodes, labelledbyTokens } of validatedDocuments) {
    const idCounts = new Map<string, Map<string, number>>();
    const uniqueTargets = new Map<string, Map<string, number>>();

    for (let index = 0; index < nodes.length; index++) {
      const node = nodes[index]!;
      if (node.id === undefined) continue;
      let scopeCounts = idCounts.get(node.treeScope);
      let scopeTargets = uniqueTargets.get(node.treeScope);
      if (!scopeCounts || !scopeTargets) {
        scopeCounts = new Map<string, number>();
        scopeTargets = new Map<string, number>();
        idCounts.set(node.treeScope, scopeCounts);
        uniqueTargets.set(node.treeScope, scopeTargets);
      }
      const nextCount = (scopeCounts.get(node.id) ?? 0) + 1;
      scopeCounts.set(node.id, nextCount);
      if (nextCount === 1) {
        scopeTargets.set(node.id, index);
      } else {
        scopeTargets.delete(node.id);
      }
    }

    const adjacency: number[][] = Array.from({ length: nodes.length }, () => []);
    for (let index = 0; index < nodes.length; index++) {
      const node = nodes[index]!;
      const tokens = labelledbyTokens[index]!;
      if (tokens.length === 0) continue;
      const scopeTargets = uniqueTargets.get(node.treeScope);
      if (!scopeTargets) continue;

      const edgeSet = new Set<number>();
      for (const token of tokens) {
        const target = scopeTargets.get(token);
        if (target === undefined || target === index) continue;
        edgeSet.add(target);
      }
      if (edgeSet.size > 0) {
        adjacency[index] = [...edgeSet].sort((a, b) => a - b);
      }
    }

    for (const component of findCyclicComponents(adjacency)) {
      const firstNode = nodes[component[0]!]!;
      const locations = component.map((memberIndex) => copyLocation(nodes[memberIndex]!.location));
      const witnessResult = findBoundedWitness(component, adjacency);
      const witness: AriaLabelCycleNode[] = witnessResult.nodeIndices.map((memberIndex) => {
        const member = nodes[memberIndex]!;
        return {
          id: member.id!,
          location: copyLocation(member.location),
        };
      });

      cycles.push({
        document: document.id,
        treeScope: firstNode.treeScope,
        memberCount: component.length,
        locations,
        witness,
        witnessTruncated: witnessResult.truncated,
      });
      observations.push({
        rule: ARIA_LABEL_REFERENCE_CYCLE_RULE,
        location: copyLocation(firstNode.location),
      });
    }
  }

  return {
    validatorVersion: ARIA_LABEL_REFERENCE_CYCLES_VERSION,
    cycles,
    observations,
  };
}
