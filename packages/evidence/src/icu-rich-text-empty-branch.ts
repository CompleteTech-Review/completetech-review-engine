/** Offline detection of retained ICU rich text tags emptied in one branch while surrounding text remains. */

import { ICU_RICH_TEXT_PARITY_LIMITS, type IcuRichTextLocation } from './icu-rich-text-parity.js';

export const ICU_RICH_TEXT_EMPTY_BRANCH_VERSION = '1.0.0';

/** Reuses existing ICU inventory bounds and adds a per-literal text bound. */
export const ICU_RICH_TEXT_EMPTY_BRANCH_LIMITS = {
  maxMessagesPerInventory: ICU_RICH_TEXT_PARITY_LIMITS.maxMessagesPerInventory,
  maxMessageIdLength: ICU_RICH_TEXT_PARITY_LIMITS.maxMessageIdLength,
  maxIdentifierLength: ICU_RICH_TEXT_PARITY_LIMITS.maxTagIdLength,
  maxFilePathLength: ICU_RICH_TEXT_PARITY_LIMITS.maxFilePathLength,
  maxTextLength: 4096,
  maxNodesPerList: ICU_RICH_TEXT_PARITY_LIMITS.maxTagsPerList,
  maxBranchesPerSelector: ICU_RICH_TEXT_PARITY_LIMITS.maxBranchesPerTag,
  maxNestingDepth: ICU_RICH_TEXT_PARITY_LIMITS.maxNestingDepth,
  maxNodesPerInventory: ICU_RICH_TEXT_PARITY_LIMITS.maxNodesPerInventory,
  maxTotalCharacters: ICU_RICH_TEXT_PARITY_LIMITS.maxTotalCharacters,
  maxDiagnostics: ICU_RICH_TEXT_PARITY_LIMITS.maxDiagnostics,
} as const;

export type IcuRichTextEmptyBranchSelectorKind = 'plural' | 'select' | 'selectordinal';

export interface IcuRichTextEmptyBranchLiteralNode {
  readonly kind: 'literal';
  readonly text: string;
  readonly location?: IcuRichTextLocation;
}

export interface IcuRichTextEmptyBranchArgumentNode {
  readonly kind: 'argument';
  readonly name: string;
  readonly location?: IcuRichTextLocation;
}

export interface IcuRichTextEmptyBranchPoundNode {
  readonly kind: 'pound';
  readonly location?: IcuRichTextLocation;
}

export interface IcuRichTextEmptyBranchUnsupportedNode {
  readonly kind: 'unsupported';
  readonly location?: IcuRichTextLocation;
}

export interface IcuRichTextEmptyBranchTagNode {
  readonly kind: 'tag';
  readonly id: string;
  readonly occurrence: string;
  readonly children: readonly IcuRichTextEmptyBranchNode[];
  readonly location?: IcuRichTextLocation;
}

export interface IcuRichTextEmptyBranchBranch {
  readonly selector: string;
  readonly children: readonly IcuRichTextEmptyBranchNode[];
}

export interface IcuRichTextEmptyBranchSelectNode {
  readonly kind: IcuRichTextEmptyBranchSelectorKind;
  readonly name: string;
  readonly branches: readonly IcuRichTextEmptyBranchBranch[];
  readonly location?: IcuRichTextLocation;
}

export type IcuRichTextEmptyBranchNode =
  | IcuRichTextEmptyBranchLiteralNode
  | IcuRichTextEmptyBranchArgumentNode
  | IcuRichTextEmptyBranchPoundNode
  | IcuRichTextEmptyBranchUnsupportedNode
  | IcuRichTextEmptyBranchTagNode
  | IcuRichTextEmptyBranchSelectNode;

export type IcuRichTextEmptyBranchObservationStatus = 'parsed' | 'unavailable' | 'unsupported';

export interface IcuRichTextEmptyBranchObservation {
  readonly messageId: string;
  readonly location: IcuRichTextLocation;
  readonly status: IcuRichTextEmptyBranchObservationStatus;
  /** Required (including []) when status is parsed. */
  readonly nodes?: readonly IcuRichTextEmptyBranchNode[];
}

export interface IcuRichTextEmptyBranchInput {
  readonly source: readonly IcuRichTextEmptyBranchObservation[];
  readonly target: readonly IcuRichTextEmptyBranchObservation[];
}

export interface IcuRichTextContentSummary {
  readonly hasLiteral: boolean;
  readonly hasPlaceholder: boolean;
  readonly hasUnsupported: boolean;
  readonly literalCount: number;
  readonly placeholderCount: number;
  readonly unsupportedCount: number;
}

export type IcuRichTextEmptyBranchDiagnosticCode =
  | 'empty-retained-tag'
  | 'missing-message'
  | 'missing-source-message'
  | 'syntax-unavailable'
  | 'unsupported-syntax'
  | 'unsupported-node'
  | 'ambiguous-selector'
  | 'unmatched-selector'
  | 'unmatched-branch'
  | 'ambiguous-tag-occurrence'
  | 'unmatched-tag-occurrence';

export interface IcuRichTextEmptyBranchDiagnostic {
  readonly code: IcuRichTextEmptyBranchDiagnosticCode;
  readonly messageId: string;
  readonly branchPath: readonly string[];
  readonly tagId?: string;
  readonly occurrence?: string;
  readonly selectorKey?: string;
  readonly branchSelector?: string;
  readonly sourceLocation?: IcuRichTextLocation;
  readonly targetLocation?: IcuRichTextLocation;
  readonly sourceContent?: IcuRichTextContentSummary;
  readonly targetContent?: IcuRichTextContentSummary;
}

export interface IcuRichTextEmptyBranchResult {
  readonly validatorVersion: string;
  readonly evidenceLevel: 'static_tool';
  readonly status: 'checked' | 'inconclusive';
  readonly diagnostics: readonly IcuRichTextEmptyBranchDiagnostic[];
}

interface NormalizedObservation {
  readonly status: IcuRichTextEmptyBranchObservationStatus;
  readonly location: IcuRichTextLocation;
  readonly nodes?: readonly IcuRichTextEmptyBranchNode[];
}

interface TagEntry {
  readonly node: IcuRichTextEmptyBranchTagNode;
  readonly location: IcuRichTextLocation;
  readonly content: IcuRichTextContentSummary;
  readonly surroundingProvenContent: boolean;
  readonly surroundingHasUnsupported: boolean;
}

interface SelectorEntry {
  readonly key: string;
  readonly node: IcuRichTextEmptyBranchSelectNode;
  readonly location: IcuRichTextLocation;
  readonly surroundingProvenContent: boolean;
  readonly surroundingHasUnsupported: boolean;
}

interface BranchIndex {
  readonly tags: Map<string, TagEntry[]>;
  readonly ambiguousTags: Set<string>;
  readonly selectors: Map<string, SelectorEntry[]>;
  readonly ambiguousSelectors: Set<string>;
}

const INPUT_KEYS = new Set(['source', 'target']);
const OBSERVATION_KEYS = new Set(['messageId', 'location', 'status', 'nodes']);
const LOCATION_KEYS = new Set(['file', 'line', 'column']);
const LITERAL_KEYS = new Set(['kind', 'text', 'location']);
const ARG_KEYS = new Set(['kind', 'name', 'location']);
const POUND_KEYS = new Set(['kind', 'location']);
const UNSUPPORTED_KEYS = new Set(['kind', 'location']);
const TAG_KEYS = new Set(['kind', 'id', 'occurrence', 'children', 'location']);
const SELECT_KEYS = new Set(['kind', 'name', 'branches', 'location']);
const BRANCH_KEYS = new Set(['selector', 'children']);

const EMPTY_CONTENT: IcuRichTextContentSummary = {
  hasLiteral: false,
  hasPlaceholder: false,
  hasUnsupported: false,
  literalCount: 0,
  placeholderCount: 0,
  unsupportedCount: 0,
};

const INCONCLUSIVE_CODES = new Set<IcuRichTextEmptyBranchDiagnosticCode>([
  'missing-message',
  'missing-source-message',
  'syntax-unavailable',
  'unsupported-syntax',
  'unsupported-node',
  'ambiguous-selector',
  'unmatched-selector',
  'unmatched-branch',
  'ambiguous-tag-occurrence',
  'unmatched-tag-occurrence',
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
  const file = str(raw.file, ICU_RICH_TEXT_EMPTY_BRANCH_LIMITS.maxFilePathLength);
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
  if (raw.length > ICU_RICH_TEXT_EMPTY_BRANCH_LIMITS.maxMessagesPerInventory) {
    throw new Error('resource limit');
  }
  let nodes = 0;
  let chars = 0;
  const count = (value: string): void => {
    chars += value.length;
    if (chars > ICU_RICH_TEXT_EMPTY_BRANCH_LIMITS.maxTotalCharacters) {
      throw new Error('resource limit');
    }
  };
  const walk = (list: unknown, depth: number, inPlural: boolean): IcuRichTextEmptyBranchNode[] => {
    dense(list);
    if (
      depth > ICU_RICH_TEXT_EMPTY_BRANCH_LIMITS.maxNestingDepth ||
      list.length > ICU_RICH_TEXT_EMPTY_BRANCH_LIMITS.maxNodesPerList
    ) {
      throw new Error('resource limit');
    }
    const out: IcuRichTextEmptyBranchNode[] = [];
    for (const entry of list) {
      if (!plain(entry) || seen.has(entry)) throw new Error('invalid input');
      seen.add(entry);
      if (++nodes > ICU_RICH_TEXT_EMPTY_BRANCH_LIMITS.maxNodesPerInventory) {
        throw new Error('resource limit');
      }
      const kind = entry.kind;
      const location =
        entry.location !== undefined ? validateLocation(entry.location, seen) : undefined;
      if (location) count(location.file);
      if (kind === 'literal') {
        assertAllowedKeys(entry, LITERAL_KEYS);
        const text = str(entry.text, ICU_RICH_TEXT_EMPTY_BRANCH_LIMITS.maxTextLength, true);
        count(text);
        out.push({ kind: 'literal', text, ...(location ? { location } : {}) });
      } else if (kind === 'argument') {
        assertAllowedKeys(entry, ARG_KEYS);
        const name = str(entry.name, ICU_RICH_TEXT_EMPTY_BRANCH_LIMITS.maxIdentifierLength);
        count(name);
        out.push({ kind: 'argument', name, ...(location ? { location } : {}) });
      } else if (kind === 'pound') {
        if (!inPlural) throw new Error('invalid input');
        assertAllowedKeys(entry, POUND_KEYS);
        out.push({ kind: 'pound', ...(location ? { location } : {}) });
      } else if (kind === 'unsupported') {
        assertAllowedKeys(entry, UNSUPPORTED_KEYS);
        out.push({ kind: 'unsupported', ...(location ? { location } : {}) });
      } else if (kind === 'tag') {
        assertAllowedKeys(entry, TAG_KEYS);
        const id = str(entry.id, ICU_RICH_TEXT_EMPTY_BRANCH_LIMITS.maxIdentifierLength);
        const occurrence = str(
          entry.occurrence,
          ICU_RICH_TEXT_EMPTY_BRANCH_LIMITS.maxIdentifierLength,
        );
        count(id);
        count(occurrence);
        const children = walk(entry.children, depth + 1, inPlural);
        out.push({ kind: 'tag', id, occurrence, children, ...(location ? { location } : {}) });
      } else if (kind === 'plural' || kind === 'select' || kind === 'selectordinal') {
        assertAllowedKeys(entry, SELECT_KEYS);
        const name = str(entry.name, ICU_RICH_TEXT_EMPTY_BRANCH_LIMITS.maxIdentifierLength);
        count(name);
        dense(entry.branches);
        if (entry.branches.length > ICU_RICH_TEXT_EMPTY_BRANCH_LIMITS.maxBranchesPerSelector) {
          throw new Error('resource limit');
        }
        const selectors = new Set<string>();
        const branches: IcuRichTextEmptyBranchBranch[] = [];
        const branchInPlural = kind === 'plural' || kind === 'selectordinal';
        for (const branch of entry.branches) {
          if (!plain(branch) || seen.has(branch)) throw new Error('invalid input');
          seen.add(branch);
          assertAllowedKeys(branch, BRANCH_KEYS);
          const selector = str(
            branch.selector,
            ICU_RICH_TEXT_EMPTY_BRANCH_LIMITS.maxIdentifierLength,
            true,
          );
          count(selector);
          if (selectors.has(selector)) throw new Error('invalid input');
          selectors.add(selector);
          branches.push({
            selector,
            children: walk(branch.children, depth + 1, branchInPlural),
          });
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
    if (++nodes > ICU_RICH_TEXT_EMPTY_BRANCH_LIMITS.maxNodesPerInventory) {
      throw new Error('resource limit');
    }
    const messageId = str(item.messageId, ICU_RICH_TEXT_EMPTY_BRANCH_LIMITS.maxMessageIdLength);
    count(messageId);
    if (result.has(messageId)) throw new Error('duplicate message id');
    const location = validateLocation(item.location, seen);
    count(location.file);
    const status = item.status;
    if (status !== 'parsed' && status !== 'unavailable' && status !== 'unsupported') {
      throw new Error('invalid input');
    }
    let nodesList: readonly IcuRichTextEmptyBranchNode[] | undefined;
    if (status === 'parsed') {
      nodesList = walk(item.nodes, 0, false);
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

function mergeContent(
  a: IcuRichTextContentSummary,
  b: IcuRichTextContentSummary,
): IcuRichTextContentSummary {
  const literalCount = a.literalCount + b.literalCount;
  const placeholderCount = a.placeholderCount + b.placeholderCount;
  const unsupportedCount = a.unsupportedCount + b.unsupportedCount;
  return {
    hasLiteral: literalCount > 0,
    hasPlaceholder: placeholderCount > 0,
    hasUnsupported: unsupportedCount > 0,
    literalCount,
    placeholderCount,
    unsupportedCount,
  };
}

function summarizeNode(node: IcuRichTextEmptyBranchNode): IcuRichTextContentSummary {
  if (node.kind === 'literal') {
    const meaningful = node.text.trim().length > 0;
    return meaningful ? { ...EMPTY_CONTENT, hasLiteral: true, literalCount: 1 } : EMPTY_CONTENT;
  }
  if (node.kind === 'argument' || node.kind === 'pound') {
    return { ...EMPTY_CONTENT, hasPlaceholder: true, placeholderCount: 1 };
  }
  if (node.kind === 'unsupported') {
    return { ...EMPTY_CONTENT, hasUnsupported: true, unsupportedCount: 1 };
  }
  if (node.kind === 'tag') {
    return summarizeList(node.children);
  }
  if (node.branches.length === 0) {
    return EMPTY_CONTENT;
  }
  const branchSummaries = node.branches.map((branch) => summarizeList(branch.children));
  const literalCount = branchSummaries.reduce((sum, s) => sum + s.literalCount, 0);
  const placeholderCount = branchSummaries.reduce((sum, s) => sum + s.placeholderCount, 0);
  const unsupportedCount = branchSummaries.reduce((sum, s) => sum + s.unsupportedCount, 0);
  // A selector is proven to render literal/placeholder only when every branch does.
  return {
    hasLiteral: branchSummaries.every((s) => s.hasLiteral),
    hasPlaceholder: branchSummaries.every((s) => s.hasPlaceholder),
    hasUnsupported: unsupportedCount > 0,
    literalCount,
    placeholderCount,
    unsupportedCount,
  };
}

function summarizeList(nodes: readonly IcuRichTextEmptyBranchNode[]): IcuRichTextContentSummary {
  let summary = EMPTY_CONTENT;
  for (const node of nodes) {
    summary = mergeContent(summary, summarizeNode(node));
  }
  return summary;
}

function isProvenPopulated(summary: IcuRichTextContentSummary): boolean {
  return summary.hasLiteral || summary.hasPlaceholder;
}

function isProvenEmpty(summary: IcuRichTextContentSummary): boolean {
  return !summary.hasLiteral && !summary.hasPlaceholder && !summary.hasUnsupported;
}

function tagOccurrenceKey(id: string, occurrence: string): string {
  return JSON.stringify([id, occurrence]);
}

function indexBranchScope(
  nodes: readonly IcuRichTextEmptyBranchNode[],
  fallbackLocation: IcuRichTextLocation,
  ancestorProvenContent: boolean,
  ancestorHasUnsupported: boolean,
): BranchIndex {
  const tags = new Map<string, TagEntry[]>();
  const ambiguousTags = new Set<string>();
  const selectors = new Map<string, SelectorEntry[]>();
  const ambiguousSelectors = new Set<string>();

  const walk = (
    list: readonly IcuRichTextEmptyBranchNode[],
    outsideProvenContent: boolean,
    outsideHasUnsupported: boolean,
  ): void => {
    const summaries = list.map((node) => summarizeNode(node));
    const totalProvenCount = summaries.filter((s) => isProvenPopulated(s)).length;
    const totalUnsupportedCount = summaries.filter((s) => s.hasUnsupported).length;

    for (let i = 0; i < list.length; i++) {
      const node = list[i]!;
      const self = summaries[i]!;
      const otherProven =
        outsideProvenContent || totalProvenCount - (isProvenPopulated(self) ? 1 : 0) > 0;
      const otherUnsupported =
        outsideHasUnsupported || totalUnsupportedCount - (self.hasUnsupported ? 1 : 0) > 0;
      const location = node.location ?? fallbackLocation;

      if (node.kind === 'tag') {
        const key = tagOccurrenceKey(node.id, node.occurrence);
        const existing = tags.get(key) ?? [];
        if (existing.length > 0) ambiguousTags.add(key);
        existing.push({
          node,
          location,
          content: self,
          surroundingProvenContent: otherProven,
          surroundingHasUnsupported: otherUnsupported,
        });
        tags.set(key, existing);
        walk(node.children, otherProven, otherUnsupported);
      } else if (
        node.kind === 'plural' ||
        node.kind === 'select' ||
        node.kind === 'selectordinal'
      ) {
        const key = `${node.kind}:${node.name}`;
        const existing = selectors.get(key) ?? [];
        if (existing.length > 0) ambiguousSelectors.add(key);
        existing.push({
          key,
          node,
          location,
          surroundingProvenContent: otherProven,
          surroundingHasUnsupported: otherUnsupported,
        });
        selectors.set(key, existing);
      }
    }
  };

  walk(nodes, ancestorProvenContent, ancestorHasUnsupported);
  return { tags, ambiguousTags, selectors, ambiguousSelectors };
}

function compareScopes(
  messageId: string,
  sourceNodes: readonly IcuRichTextEmptyBranchNode[],
  targetNodes: readonly IcuRichTextEmptyBranchNode[],
  branchPath: readonly string[],
  sourceLocation: IcuRichTextLocation,
  targetLocation: IcuRichTextLocation,
  sourceAncestorProven: boolean,
  sourceAncestorUnsupported: boolean,
  targetAncestorProven: boolean,
  targetAncestorUnsupported: boolean,
  append: (diagnostic: IcuRichTextEmptyBranchDiagnostic) => void,
): void {
  const sourceIndex = indexBranchScope(
    sourceNodes,
    sourceLocation,
    sourceAncestorProven,
    sourceAncestorUnsupported,
  );
  const targetIndex = indexBranchScope(
    targetNodes,
    targetLocation,
    targetAncestorProven,
    targetAncestorUnsupported,
  );

  const tagKeys = [...new Set([...sourceIndex.tags.keys(), ...targetIndex.tags.keys()])].sort(cmp);
  for (const key of tagKeys) {
    const srcList = sourceIndex.tags.get(key);
    const tgtList = targetIndex.tags.get(key);
    const [tagId, occurrence] = JSON.parse(key) as [string, string];
    if (sourceIndex.ambiguousTags.has(key) || targetIndex.ambiguousTags.has(key)) {
      append({
        code: 'ambiguous-tag-occurrence',
        messageId,
        branchPath,
        tagId,
        occurrence,
        sourceLocation: srcList?.[0]?.location ?? sourceLocation,
        targetLocation: tgtList?.[0]?.location ?? targetLocation,
      });
      continue;
    }
    if (!srcList || !tgtList) {
      append({
        code: 'unmatched-tag-occurrence',
        messageId,
        branchPath,
        tagId,
        occurrence,
        ...(srcList ? { sourceLocation: srcList[0]!.location } : {}),
        ...(tgtList ? { targetLocation: tgtList[0]!.location } : {}),
      });
      continue;
    }

    const src = srcList[0]!;
    const tgt = tgtList[0]!;
    const srcPopulated = isProvenPopulated(src.content);
    const tgtEmpty = isProvenEmpty(tgt.content);

    if (!srcPopulated && src.content.hasUnsupported && tgtEmpty) {
      append({
        code: 'unsupported-node',
        messageId,
        branchPath,
        tagId,
        occurrence,
        sourceLocation: src.location,
        targetLocation: tgt.location,
        sourceContent: src.content,
        targetContent: tgt.content,
      });
      continue;
    }

    if (srcPopulated && !isProvenPopulated(tgt.content) && tgt.content.hasUnsupported) {
      append({
        code: 'unsupported-node',
        messageId,
        branchPath,
        tagId,
        occurrence,
        sourceLocation: src.location,
        targetLocation: tgt.location,
        sourceContent: src.content,
        targetContent: tgt.content,
      });
      continue;
    }

    if (srcPopulated && tgtEmpty) {
      if (tgt.surroundingProvenContent) {
        append({
          code: 'empty-retained-tag',
          messageId,
          branchPath,
          tagId,
          occurrence,
          sourceLocation: src.location,
          targetLocation: tgt.location,
          sourceContent: src.content,
          targetContent: tgt.content,
        });
      } else if (tgt.surroundingHasUnsupported) {
        append({
          code: 'unsupported-node',
          messageId,
          branchPath,
          tagId,
          occurrence,
          sourceLocation: src.location,
          targetLocation: tgt.location,
          sourceContent: src.content,
          targetContent: tgt.content,
        });
      }
    }
  }

  const selectorKeys = [
    ...new Set([...sourceIndex.selectors.keys(), ...targetIndex.selectors.keys()]),
  ].sort(cmp);
  for (const selectorKey of selectorKeys) {
    const srcList = sourceIndex.selectors.get(selectorKey);
    const tgtList = targetIndex.selectors.get(selectorKey);
    if (
      sourceIndex.ambiguousSelectors.has(selectorKey) ||
      targetIndex.ambiguousSelectors.has(selectorKey)
    ) {
      append({
        code: 'ambiguous-selector',
        messageId,
        branchPath,
        selectorKey,
        sourceLocation: srcList?.[0]?.location ?? sourceLocation,
        targetLocation: tgtList?.[0]?.location ?? targetLocation,
      });
      continue;
    }
    if (!srcList || !tgtList) {
      append({
        code: 'unmatched-selector',
        messageId,
        branchPath,
        selectorKey,
        ...(srcList ? { sourceLocation: srcList[0]!.location } : {}),
        ...(tgtList ? { targetLocation: tgtList[0]!.location } : {}),
      });
      continue;
    }

    const srcSelector = srcList[0]!;
    const tgtSelector = tgtList[0]!;
    const srcBranches = new Map(srcSelector.node.branches.map((b) => [b.selector, b]));
    const tgtBranches = new Map(tgtSelector.node.branches.map((b) => [b.selector, b]));
    const branchSelectors = [...new Set([...srcBranches.keys(), ...tgtBranches.keys()])].sort(cmp);
    for (const branchSelector of branchSelectors) {
      const srcBranch = srcBranches.get(branchSelector);
      const tgtBranch = tgtBranches.get(branchSelector);
      if (!srcBranch || !tgtBranch) {
        append({
          code: 'unmatched-branch',
          messageId,
          branchPath,
          selectorKey,
          branchSelector,
          sourceLocation: srcSelector.location,
          targetLocation: tgtSelector.location,
        });
        continue;
      }
      compareScopes(
        messageId,
        srcBranch.children,
        tgtBranch.children,
        [...branchPath, `${selectorKey}=${branchSelector}`],
        srcSelector.location,
        tgtSelector.location,
        srcSelector.surroundingProvenContent,
        srcSelector.surroundingHasUnsupported,
        tgtSelector.surroundingProvenContent,
        tgtSelector.surroundingHasUnsupported,
        append,
      );
    }
  }
}

/**
 * Compares caller-parsed ICU trees by message, branch path, and explicitly matched
 * tag occurrence to detect retained tags that lose all meaningful literal and
 * placeholder content while the surrounding message still renders text.
 */
export function compareIcuRichTextEmptyBranches(
  input: IcuRichTextEmptyBranchInput,
): IcuRichTextEmptyBranchResult {
  if (!plain(input)) throw new Error('invalid input');
  assertAllowedKeys(input, INPUT_KEYS);
  const seen = new Set<object>([input]);
  const source = validateInventory(input.source, seen);
  const target = validateInventory(input.target, seen);

  const diagnostics: IcuRichTextEmptyBranchDiagnostic[] = [];
  const append = (diagnostic: IcuRichTextEmptyBranchDiagnostic): void => {
    if (diagnostics.length >= ICU_RICH_TEXT_EMPTY_BRANCH_LIMITS.maxDiagnostics) {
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
        branchPath: [],
        targetLocation: b!.location,
      });
      continue;
    }
    if (!b) {
      append({
        code: 'missing-message',
        messageId,
        branchPath: [],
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
        branchPath: [],
        sourceLocation: a.location,
        targetLocation: b.location,
      });
      continue;
    }
    compareScopes(
      messageId,
      a.nodes!,
      b.nodes!,
      [],
      a.location,
      b.location,
      false,
      false,
      false,
      false,
      append,
    );
  }

  diagnostics.sort(
    (a, b) =>
      cmp(a.messageId, b.messageId) ||
      cmp(a.branchPath.join('\u0000'), b.branchPath.join('\u0000')) ||
      cmp(a.selectorKey ?? '', b.selectorKey ?? '') ||
      cmp(a.branchSelector ?? '', b.branchSelector ?? '') ||
      cmp(a.tagId ?? '', b.tagId ?? '') ||
      cmp(a.occurrence ?? '', b.occurrence ?? '') ||
      cmp(a.code, b.code),
  );

  const inconclusive = diagnostics.some((d) => INCONCLUSIVE_CODES.has(d.code));
  return {
    validatorVersion: ICU_RICH_TEXT_EMPTY_BRANCH_VERSION,
    evidenceLevel: 'static_tool',
    status: inconclusive ? 'inconclusive' : 'checked',
    diagnostics,
  };
}
