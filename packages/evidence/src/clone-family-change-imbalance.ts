import {
  indexChangedLines,
  repositoryRelativePath,
  type ChangedFile,
  type ChangedLineIndex,
} from './changed-lines.js';
import type { CloneBlock } from './clone-block-evidence.js';
import { NormalizationError } from './sarif.js';

/** A caller-authenticated stable correspondence for one clone member across revisions. */
export interface CloneFamilyMemberSnapshot {
  readonly familyId: string;
  readonly memberId: string;
  readonly block: CloneBlock;
  /** Normalized SHA-256 digest of the block content, independent of location. */
  readonly contentDigest: string;
}

export interface CloneFamilyChangeInput {
  readonly base: {
    readonly complete: boolean;
    readonly members: readonly CloneFamilyMemberSnapshot[];
  };
  readonly head: {
    readonly complete: boolean;
    readonly members: readonly CloneFamilyMemberSnapshot[];
  };
  readonly changedLines: { readonly complete: boolean; readonly files: readonly ChangedFile[] };
}

export interface CloneFamilyChangeMember {
  readonly memberId: string;
  readonly block: CloneBlock;
  readonly changed: boolean;
  readonly changedLinesOverlap: boolean;
}

export interface CloneFamilyChangeObservation {
  readonly familyId: string;
  readonly status: 'balanced' | 'imbalanced' | 'baseline-mismatch';
  readonly changedMembers: readonly CloneFamilyChangeMember[];
  readonly untouchedSiblings: readonly CloneFamilyChangeMember[];
  readonly addedMemberIds: readonly string[];
  readonly removedMemberIds: readonly string[];
}

export type CloneFamilyChangeResult =
  | {
      readonly complete: false;
      readonly reason: 'partial_scan' | 'ambiguous_mapping';
      readonly evidenceCeiling: 'static_tool';
      readonly observations: readonly [];
    }
  | {
      readonly complete: true;
      readonly evidenceCeiling: 'static_tool';
      readonly observations: readonly CloneFamilyChangeObservation[];
    };

const MAX_MEMBERS = 10_000;
const MAX_ID_LENGTH = 256;

function invalid(): never {
  throw new NormalizationError('invalid_input');
}

function blockKey(block: CloneBlock): string {
  return JSON.stringify([block.path, block.start, block.end]);
}

function normalizeBlock(value: CloneBlock): CloneBlock {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return invalid();
  const { path, start, end } = value;
  if (
    typeof path !== 'string' ||
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(end) ||
    start < 1 ||
    end < start
  )
    return invalid();
  return { path: repositoryRelativePath(path, 'invalid_input'), start, end };
}

type Member = { familyId: string; memberId: string; block: CloneBlock; contentDigest: string };
function normalizeMembers(input: readonly CloneFamilyMemberSnapshot[]): Map<string, Member> {
  if (!Array.isArray(input) || input.length > MAX_MEMBERS)
    throw new NormalizationError(input?.length > MAX_MEMBERS ? 'size_limit' : 'invalid_input');
  const result = new Map<string, Member>();
  const blocks = new Set<string>();
  for (let i = 0; i < input.length; i++) {
    if (!Object.hasOwn(input, i)) return invalid();
    const row = input[i];
    if (!row || typeof row !== 'object' || Array.isArray(row)) return invalid();
    const { familyId, memberId, contentDigest } = row;
    if (
      typeof familyId !== 'string' ||
      !familyId ||
      familyId.length > MAX_ID_LENGTH ||
      typeof memberId !== 'string' ||
      !memberId ||
      memberId.length > MAX_ID_LENGTH ||
      !/^sha256:[a-f0-9]{64}$/u.test(contentDigest)
    )
      return invalid();
    const key = JSON.stringify([familyId, memberId]);
    const block = normalizeBlock(row.block);
    const location = blockKey(block);
    if (result.has(key) || blocks.has(location)) return invalid();
    result.set(key, { familyId, memberId, block, contentDigest });
    blocks.add(location);
  }
  return result;
}

function overlaps(index: ChangedLineIndex, block: CloneBlock): boolean {
  const ranges = index.get(block.path) ?? [];
  return ranges.some((range) => range.start <= block.end && range.end >= block.start);
}

/** Compares surviving caller-mapped clone families using normalized content digests. */
export function compareCloneFamilyChangeImbalance(
  input: CloneFamilyChangeInput,
): CloneFamilyChangeResult {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return invalid();
  for (const snapshot of [input.base, input.head]) {
    if (
      !snapshot ||
      typeof snapshot !== 'object' ||
      Array.isArray(snapshot) ||
      typeof snapshot.complete !== 'boolean'
    )
      return invalid();
  }
  const base = normalizeMembers(input.base.members);
  const head = normalizeMembers(input.head.members);
  const changedLines = input.changedLines;
  if (
    !changedLines ||
    typeof changedLines !== 'object' ||
    Array.isArray(changedLines) ||
    typeof changedLines.complete !== 'boolean'
  )
    return invalid();
  const changed = indexChangedLines(changedLines.files);
  if (!input.base.complete || !input.head.complete || !changedLines.complete)
    return {
      complete: false,
      reason: 'partial_scan',
      evidenceCeiling: 'static_tool',
      observations: [],
    };

  const families = new Map<string, { base: Map<string, Member>; head: Map<string, Member> }>();
  for (const member of base.values()) {
    const family = families.get(member.familyId) ?? { base: new Map(), head: new Map() };
    family.base.set(member.memberId, member);
    families.set(member.familyId, family);
  }
  for (const member of head.values()) {
    const family = families.get(member.familyId) ?? { base: new Map(), head: new Map() };
    family.head.set(member.memberId, member);
    families.set(member.familyId, family);
  }

  const observations: CloneFamilyChangeObservation[] = [];
  for (const [familyId, family] of families) {
    const survivors = [...family.base.keys()].filter((id) => family.head.has(id)).sort();
    if (survivors.length < 2) continue;
    const beforeDigests = new Set(survivors.map((id) => family.base.get(id)!.contentDigest));
    const addedMemberIds = [...family.head.keys()].filter((id) => !family.base.has(id)).sort();
    const removedMemberIds = [...family.base.keys()].filter((id) => !family.head.has(id)).sort();
    if (beforeDigests.size !== 1) {
      observations.push({
        familyId,
        status: 'baseline-mismatch',
        changedMembers: [],
        untouchedSiblings: [],
        addedMemberIds,
        removedMemberIds,
      });
      continue;
    }
    const changedMembers: CloneFamilyChangeMember[] = [];
    const untouchedSiblings: CloneFamilyChangeMember[] = [];
    for (const memberId of survivors) {
      const previous = family.base.get(memberId)!;
      const current = family.head.get(memberId)!;
      const isChanged = previous.contentDigest !== current.contentDigest;
      const changedLinesOverlap = overlaps(changed, current.block);
      if (isChanged && !changedLinesOverlap)
        return {
          complete: false,
          reason: 'ambiguous_mapping',
          evidenceCeiling: 'static_tool',
          observations: [],
        };
      const detail = { memberId, block: current.block, changed: isChanged, changedLinesOverlap };
      (isChanged ? changedMembers : untouchedSiblings).push(detail);
    }
    observations.push({
      familyId,
      status: changedMembers.length > 0 && untouchedSiblings.length > 0 ? 'imbalanced' : 'balanced',
      changedMembers,
      untouchedSiblings,
      addedMemberIds,
      removedMemberIds,
    });
  }
  observations.sort((a, b) => (a.familyId < b.familyId ? -1 : a.familyId > b.familyId ? 1 : 0));
  return { complete: true, evidenceCeiling: 'static_tool', observations };
}
