/** Offline detection of changed argument grouping among repeated sibling ICU rich text tags. */

import {
  ICU_RICH_TEXT_ARGUMENT_SCOPE_LIMITS,
  type IcuRichTextArgumentScopeInput,
  type IcuRichTextArgumentScopeObservationStatus,
  type IcuRichTextScopeBranch,
  type IcuRichTextScopeNode,
  type IcuRichTextScopeSelectNode,
  type IcuRichTextScopeTagNode,
} from './icu-rich-text-argument-scope.js';
import type { IcuRichTextLocation } from './icu-rich-text-parity.js';

export const ICU_RICH_TEXT_SIBLING_GROUPING_VERSION = '1.0.0';

/** Reuses the existing ICU depth, node, and inventory bounds. */
export const ICU_RICH_TEXT_SIBLING_GROUPING_LIMITS = ICU_RICH_TEXT_ARGUMENT_SCOPE_LIMITS;

export type IcuRichTextSiblingGroupingInput = IcuRichTextArgumentScopeInput;

export type IcuRichTextSiblingGroupingDiagnosticCode =
  | 'sibling-grouping-mismatch'
  | 'syntax-unavailable'
  | 'unsupported-syntax'
  | 'unmatched-branch'
  | 'ambiguous-branch'
  | 'ambiguous-parent'
  | 'tag-tree-changed'
  | 'argument-count-changed'
  | 'missing-message'
  | 'missing-source-message';

export interface IcuRichTextSiblingGroupingDiagnostic {
  readonly code: IcuRichTextSiblingGroupingDiagnosticCode;
  readonly messageId: string;
  readonly tagId?: string;
  readonly selectorPath?: readonly string[];
  readonly tagPath?: readonly string[];
  readonly branchSelector?: string;
  readonly sourceSignatures?: readonly string[];
  readonly targetSignatures?: readonly string[];
  readonly sourceLocation?: IcuRichTextLocation;
  readonly targetLocation?: IcuRichTextLocation;
}

export interface IcuRichTextSiblingGroupingResult {
  readonly validatorVersion: string;
  readonly evidenceLevel: 'static_tool';
  readonly status: 'checked' | 'inconclusive';
  readonly diagnostics: readonly IcuRichTextSiblingGroupingDiagnostic[];
}

interface NormalizedObservation {
  readonly status: IcuRichTextArgumentScopeObservationStatus;
  readonly location: IcuRichTextLocation;
  readonly nodes?: readonly IcuRichTextScopeNode[];
}

interface ScopePartition {
  readonly directArgCounts: Map<string, number>;
  readonly tagsById: Map<string, IcuRichTextScopeTagNode[]>;
  readonly selectorsByKey: Map<string, IcuRichTextScopeSelectNode[]>;
  readonly ambiguousSelectors: Set<string>;
}

const INPUT_KEYS = new Set(['source', 'target']);
const OBSERVATION_KEYS = new Set(['messageId', 'location', 'status', 'nodes']);
const LOCATION_KEYS = new Set(['file', 'line', 'column']);
const ARG_KEYS = new Set(['kind', 'name', 'location']);
const TAG_KEYS = new Set(['kind', 'id', 'children', 'location']);
const SELECT_KEYS = new Set(['kind', 'name', 'branches', 'location']);
const BRANCH_KEYS = new Set(['selector', 'children']);

const INCONCLUSIVE_CODES = new Set<IcuRichTextSiblingGroupingDiagnosticCode>([
  'syntax-unavailable',
  'unsupported-syntax',
  'unmatched-branch',
  'ambiguous-branch',
  'ambiguous-parent',
  'tag-tree-changed',
  'argument-count-changed',
  'missing-message',
  'missing-source-message',
]);

function cmp(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function plain(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return (
    (proto === Object.prototype || proto === null) &&
    Object.getOwnPropertySymbols(value).length === 0
  );
}

function assertAllowedKeys(record: Record<string, unknown>, allowed: ReadonlySet<string>): void {
  for (const key of Object.keys(record)) {
    if (!allowed.has(key)) throw new Error('invalid input');
  }
}

function dense(value: unknown): asserts value is readonly unknown[] {
  if (!Array.isArray(value)) throw new Error('invalid input');
  for (let i = 0; i < value.length; i++) {
    if (!Object.hasOwn(value, i)) throw new Error('invalid input');
  }
}

function str(value: unknown, max: number, allowEmpty = false): string {
  if (typeof value !== 'string') throw new Error('invalid input');
  if (value.length > max) throw new Error('resource limit');
  if (!allowEmpty && !value.trim()) throw new Error('invalid input');
  return value;
}

function validateLocation(raw: unknown, seen: Set<object>): IcuRichTextLocation {
  if (!plain(raw) || seen.has(raw)) throw new Error('invalid input');
  seen.add(raw);
  assertAllowedKeys(raw, LOCATION_KEYS);
  const file = str(raw.file, ICU_RICH_TEXT_SIBLING_GROUPING_LIMITS.maxFilePathLength);
  if (typeof raw.line !== 'number' || !Number.isSafeInteger(raw.line) || raw.line < 1) {
    throw new Error('invalid input');
  }
  if (
    raw.column !== undefined &&
    (typeof raw.column !== 'number' || !Number.isSafeInteger(raw.column) || raw.column < 1)
  ) {
    throw new Error('invalid input');
  }
  return raw.column === undefined
    ? { file, line: raw.line }
    : { file, line: raw.line, column: raw.column };
}

function validateInventory(raw: unknown, seen: Set<object>): Map<string, NormalizedObservation> {
  dense(raw);
  if (raw.length > ICU_RICH_TEXT_SIBLING_GROUPING_LIMITS.maxMessagesPerInventory) {
    throw new Error('resource limit');
  }
  let nodes = 0;
  let chars = 0;
  const count = (value: string): void => {
    chars += value.length;
    if (chars > ICU_RICH_TEXT_SIBLING_GROUPING_LIMITS.maxTotalCharacters) {
      throw new Error('resource limit');
    }
  };
  const walk = (list: unknown, depth: number): IcuRichTextScopeNode[] => {
    dense(list);
    if (
      depth > ICU_RICH_TEXT_SIBLING_GROUPING_LIMITS.maxNestingDepth ||
      list.length > ICU_RICH_TEXT_SIBLING_GROUPING_LIMITS.maxNodesPerList
    ) {
      throw new Error('resource limit');
    }
    const out: IcuRichTextScopeNode[] = [];
    for (const entry of list) {
      if (!plain(entry) || seen.has(entry)) throw new Error('invalid input');
      seen.add(entry);
      if (++nodes > ICU_RICH_TEXT_SIBLING_GROUPING_LIMITS.maxNodesPerInventory) {
        throw new Error('resource limit');
      }
      const kind = entry.kind;
      const location =
        entry.location !== undefined ? validateLocation(entry.location, seen) : undefined;
      if (location) count(location.file);
      if (kind === 'argument') {
        assertAllowedKeys(entry, ARG_KEYS);
        const name = str(entry.name, ICU_RICH_TEXT_SIBLING_GROUPING_LIMITS.maxIdentifierLength);
        count(name);
        out.push({ kind: 'argument', name, ...(location ? { location } : {}) });
      } else if (kind === 'tag') {
        assertAllowedKeys(entry, TAG_KEYS);
        const id = str(entry.id, ICU_RICH_TEXT_SIBLING_GROUPING_LIMITS.maxIdentifierLength);
        count(id);
        const children = entry.children !== undefined ? walk(entry.children, depth + 1) : [];
        out.push({ kind: 'tag', id, children, ...(location ? { location } : {}) });
      } else if (kind === 'plural' || kind === 'select' || kind === 'selectordinal') {
        assertAllowedKeys(entry, SELECT_KEYS);
        const name = str(entry.name, ICU_RICH_TEXT_SIBLING_GROUPING_LIMITS.maxIdentifierLength);
        count(name);
        dense(entry.branches);
        if (entry.branches.length > ICU_RICH_TEXT_SIBLING_GROUPING_LIMITS.maxBranchesPerSelector) {
          throw new Error('resource limit');
        }
        const selectors = new Set<string>();
        const branches: IcuRichTextScopeBranch[] = [];
        for (const branch of entry.branches) {
          if (!plain(branch) || seen.has(branch)) throw new Error('invalid input');
          seen.add(branch);
          assertAllowedKeys(branch, BRANCH_KEYS);
          const selector = str(
            branch.selector,
            ICU_RICH_TEXT_SIBLING_GROUPING_LIMITS.maxIdentifierLength,
            true,
          );
          count(selector);
          if (selectors.has(selector)) throw new Error('invalid input');
          selectors.add(selector);
          branches.push({ selector, children: walk(branch.children, depth + 1) });
        }
        out.push({ kind, name, branches, ...(location ? { location } : {}) });
      } else {
        throw new Error('invalid input');
      }
    }
    return out;
  };

  const result = new Map<string, NormalizedObservation>();
  for (const item of raw) {
    if (!plain(item) || seen.has(item)) throw new Error('invalid input');
    seen.add(item);
    assertAllowedKeys(item, OBSERVATION_KEYS);
    if (++nodes > ICU_RICH_TEXT_SIBLING_GROUPING_LIMITS.maxNodesPerInventory) {
      throw new Error('resource limit');
    }
    const messageId = str(item.messageId, ICU_RICH_TEXT_SIBLING_GROUPING_LIMITS.maxMessageIdLength);
    count(messageId);
    if (result.has(messageId)) throw new Error('duplicate message id');
    const location = validateLocation(item.location, seen);
    count(location.file);
    const status = item.status;
    if (status !== 'parsed' && status !== 'unavailable' && status !== 'unsupported') {
      throw new Error('invalid input');
    }
    let nodesList: readonly IcuRichTextScopeNode[] | undefined;
    if (status === 'parsed') {
      nodesList = walk(item.nodes, 0);
    } else if (item.nodes !== undefined) {
      throw new Error('invalid input');
    }
    result.set(messageId, {
      status,
      location,
      ...(nodesList !== undefined ? { nodes: nodesList } : {}),
    });
  }
  return result;
}

function partitionScope(nodes: readonly IcuRichTextScopeNode[]): ScopePartition {
  const directArgCounts = new Map<string, number>();
  const tagsById = new Map<string, IcuRichTextScopeTagNode[]>();
  const selectorsByKey = new Map<string, IcuRichTextScopeSelectNode[]>();
  const ambiguousSelectors = new Set<string>();

  for (const node of nodes) {
    if (node.kind === 'tag') {
      const list = tagsById.get(node.id) ?? [];
      list.push(node);
      tagsById.set(node.id, list);
      continue;
    }
    directArgCounts.set(node.name, (directArgCounts.get(node.name) ?? 0) + 1);
    if (node.kind !== 'argument') {
      const key = `${node.kind}:${node.name}`;
      const list = selectorsByKey.get(key) ?? [];
      if (list.length > 0) ambiguousSelectors.add(key);
      list.push(node);
      selectorsByKey.set(key, list);
    }
  }

  return { directArgCounts, tagsById, selectorsByKey, ambiguousSelectors };
}

function directArgSignature(tag: IcuRichTextScopeTagNode): string {
  const counts = new Map<string, number>();
  for (const child of tag.children ?? []) {
    if (child.kind !== 'tag') {
      counts.set(child.name, (counts.get(child.name) ?? 0) + 1);
    }
  }
  const entries = [...counts.entries()].sort((a, b) => cmp(a[0], b[0]));
  return JSON.stringify(entries);
}

function sameCounts(a: ReadonlyMap<string, number>, b: ReadonlyMap<string, number>): boolean {
  if (a.size !== b.size) return false;
  for (const [name, count] of a) {
    if (b.get(name) !== count) return false;
  }
  return true;
}

function sameTagCounts(
  a: ReadonlyMap<string, readonly IcuRichTextScopeTagNode[]>,
  b: ReadonlyMap<string, readonly IcuRichTextScopeTagNode[]>,
): boolean {
  if (a.size !== b.size) return false;
  for (const [id, list] of a) {
    if (b.get(id)?.length !== list.length) return false;
  }
  return true;
}

function sameStringList(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function compareScopes(
  messageId: string,
  sourceNodes: readonly IcuRichTextScopeNode[],
  targetNodes: readonly IcuRichTextScopeNode[],
  selectorPath: readonly string[],
  parentTagPath: readonly string[],
  sourceLocation: IcuRichTextLocation,
  targetLocation: IcuRichTextLocation,
  append: (diagnostic: IcuRichTextSiblingGroupingDiagnostic) => void,
): void {
  const sourceScope = partitionScope(sourceNodes);
  const targetScope = partitionScope(targetNodes);

  if (!sameTagCounts(sourceScope.tagsById, targetScope.tagsById)) {
    append({
      code: 'tag-tree-changed',
      messageId,
      selectorPath,
      tagPath: parentTagPath,
      sourceLocation,
      targetLocation,
    });
  } else if (!sameCounts(sourceScope.directArgCounts, targetScope.directArgCounts)) {
    append({
      code: 'argument-count-changed',
      messageId,
      selectorPath,
      tagPath: parentTagPath,
      sourceLocation,
      targetLocation,
    });
  } else {
    const tagIds = [...sourceScope.tagsById.keys()].sort(cmp);
    for (const tagId of tagIds) {
      const srcOcc = sourceScope.tagsById.get(tagId)!;
      const tgtOcc = targetScope.tagsById.get(tagId)!;
      const tagPath = [...parentTagPath, tagId];

      if (srcOcc.length === 1) {
        const srcTag = srcOcc[0]!;
        const tgtTag = tgtOcc[0]!;
        compareScopes(
          messageId,
          srcTag.children ?? [],
          tgtTag.children ?? [],
          selectorPath,
          tagPath,
          srcTag.location ?? sourceLocation,
          tgtTag.location ?? targetLocation,
          append,
        );
        continue;
      }

      const hasNestedStructure =
        srcOcc.some((t) => (t.children ?? []).some((c) => c.kind !== 'argument')) ||
        tgtOcc.some((t) => (t.children ?? []).some((c) => c.kind !== 'argument'));
      if (hasNestedStructure) {
        append({
          code: 'ambiguous-parent',
          messageId,
          tagId,
          selectorPath,
          tagPath,
          sourceLocation,
          targetLocation,
        });
        continue;
      }

      const sourceSignatures = srcOcc.map(directArgSignature).sort(cmp);
      const targetSignatures = tgtOcc.map(directArgSignature).sort(cmp);
      if (!sameStringList(sourceSignatures, targetSignatures)) {
        append({
          code: 'sibling-grouping-mismatch',
          messageId,
          tagId,
          selectorPath,
          tagPath,
          sourceSignatures,
          targetSignatures,
          sourceLocation: srcOcc[0]!.location ?? sourceLocation,
          targetLocation: tgtOcc[0]!.location ?? targetLocation,
        });
      }
    }
  }

  const selectorKeys = [
    ...new Set([...sourceScope.selectorsByKey.keys(), ...targetScope.selectorsByKey.keys()]),
  ].sort(cmp);
  for (const key of selectorKeys) {
    const sourceList = sourceScope.selectorsByKey.get(key);
    const targetList = targetScope.selectorsByKey.get(key);
    const nextSelectorPath = [...selectorPath, key];
    if (
      sourceScope.ambiguousSelectors.has(key) ||
      targetScope.ambiguousSelectors.has(key) ||
      !sourceList ||
      !targetList
    ) {
      append({
        code: 'ambiguous-branch',
        messageId,
        selectorPath: nextSelectorPath,
        sourceLocation,
        targetLocation,
      });
      continue;
    }

    const sourceBranches = new Map(sourceList[0]!.branches.map((b) => [b.selector, b]));
    const targetBranches = new Map(targetList[0]!.branches.map((b) => [b.selector, b]));
    const branchSelectors = [...new Set([...sourceBranches.keys(), ...targetBranches.keys()])].sort(
      cmp,
    );
    for (const branchSelector of branchSelectors) {
      const srcBranch = sourceBranches.get(branchSelector);
      const tgtBranch = targetBranches.get(branchSelector);
      if (!srcBranch || !tgtBranch) {
        append({
          code: 'unmatched-branch',
          messageId,
          selectorPath: nextSelectorPath,
          branchSelector,
          sourceLocation,
          targetLocation,
        });
        continue;
      }
      compareScopes(
        messageId,
        srcBranch.children,
        tgtBranch.children,
        [...selectorPath, `${key}=${branchSelector}`],
        parentTagPath,
        sourceLocation,
        targetLocation,
        append,
      );
    }
  }
}

/**
 * Compares multisets of per-occurrence argument signatures among repeated
 * sibling ICU rich text tags with the same identifier within matching message,
 * selector branch, and parent context. Returns deterministic `static_tool`
 * structural observations containing only identifiers, counts, and locations.
 */
export function compareIcuRichTextSiblingGrouping(
  input: IcuRichTextSiblingGroupingInput,
): IcuRichTextSiblingGroupingResult {
  if (!plain(input)) throw new Error('invalid input');
  assertAllowedKeys(input, INPUT_KEYS);
  const seen = new Set<object>([input]);
  const source = validateInventory(input.source, seen);
  const target = validateInventory(input.target, seen);

  const diagnostics: IcuRichTextSiblingGroupingDiagnostic[] = [];
  const append = (diagnostic: IcuRichTextSiblingGroupingDiagnostic): void => {
    if (diagnostics.length >= ICU_RICH_TEXT_SIBLING_GROUPING_LIMITS.maxDiagnostics) {
      throw new Error('resource limit');
    }
    diagnostics.push(diagnostic);
  };

  const messageIds = [...new Set([...source.keys(), ...target.keys()])].sort(cmp);
  for (const messageId of messageIds) {
    const a = source.get(messageId);
    const b = target.get(messageId);
    if (!a) {
      append({
        code: 'missing-source-message',
        messageId,
        targetLocation: b!.location,
      });
      continue;
    }
    if (!b) {
      append({
        code: 'missing-message',
        messageId,
        sourceLocation: a.location,
      });
      continue;
    }
    if (a.status !== 'parsed' || b.status !== 'parsed') {
      append({
        code:
          a.status === 'unavailable' || b.status === 'unavailable'
            ? 'syntax-unavailable'
            : 'unsupported-syntax',
        messageId,
        sourceLocation: a.location,
        targetLocation: b.location,
      });
      continue;
    }
    compareScopes(messageId, a.nodes!, b.nodes!, [], [], a.location, b.location, append);
  }

  diagnostics.sort(
    (a, b) =>
      cmp(a.messageId, b.messageId) ||
      cmp(a.selectorPath?.join('\u0000') ?? '', b.selectorPath?.join('\u0000') ?? '') ||
      cmp(a.tagPath?.join('\u0000') ?? '', b.tagPath?.join('\u0000') ?? '') ||
      cmp(a.branchSelector ?? '', b.branchSelector ?? '') ||
      cmp(a.tagId ?? '', b.tagId ?? '') ||
      cmp(a.code, b.code),
  );

  const inconclusive = diagnostics.some((d) => INCONCLUSIVE_CODES.has(d.code));
  return {
    validatorVersion: ICU_RICH_TEXT_SIBLING_GROUPING_VERSION,
    evidenceLevel: 'static_tool',
    status: inconclusive ? 'inconclusive' : 'checked',
    diagnostics,
  };
}
