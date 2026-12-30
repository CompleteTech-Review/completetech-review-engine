import { repositoryRelativePath, type ChangedFile } from './changed-lines.js';
import {
  CLONE_BLOCK_MAX_PAIRS,
  correlateCloneBlocks,
  type CloneBlock,
  type CloneBlockDiagnostic,
  type ClonePair,
  type MatchedCloneBlock,
} from './clone-block-evidence.js';
import type { JsonEvidenceOrigin } from './json-normalizer.js';
import {
  assertProvenance,
  NormalizationError,
  unsafeCharacters,
  type TrustedToolProvenance,
} from './sarif.js';

export const CLONE_COMPONENT_MAX_FILES = 5000;
const CLONE_COMPONENT_NAME_MAX_LENGTH = 128;

export interface ComponentOwner {
  readonly path: string;
  readonly component: string;
}

export interface ComponentInventory {
  readonly complete: boolean;
  readonly files: readonly ComponentOwner[];
}

export interface CloneComponentSnapshot {
  readonly complete: boolean;
  readonly pairs: readonly ClonePair[];
  readonly components: ComponentInventory;
  readonly provenance: TrustedToolProvenance;
  readonly origin: JsonEvidenceOrigin;
}

export type CloneComponentSpreadStatus = 'newly_connected' | 'expanded_pair';

export interface CloneComponentPairDiagnostic {
  readonly code: 'cross-component-duplicate-spread';
  readonly status: CloneComponentSpreadStatus;
  readonly components: readonly [string, string];
  readonly basePairCount: number;
  readonly headPairCount: number;
  readonly baseFileCount: number;
  readonly headFileCount: number;
  readonly affectedFiles: readonly string[];
  readonly example: {
    readonly first: MatchedCloneBlock;
    readonly second: MatchedCloneBlock;
  };
}

export interface CloneComponentSpreadResult {
  readonly source: 'static_tool';
  readonly evidenceLevel: 'static_tool';
  readonly tool: { readonly name: string; readonly version: string; readonly tier: 0 };
  readonly diagnostics: readonly CloneComponentPairDiagnostic[];
}

interface CanonicalPair {
  readonly key: string;
  readonly first: CloneBlock;
  readonly second: CloneBlock;
}

interface ComponentPairGroup {
  readonly components: readonly [string, string];
  readonly pairs: Set<string>;
  readonly files: Set<string>;
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function compareBlock(a: CloneBlock, b: CloneBlock): number {
  return compareText(a.path, b.path) || a.start - b.start || a.end - b.end;
}

function assertRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new NormalizationError('invalid_input');
  return value as Record<string, unknown>;
}

function pairKey(first: CloneBlock, second: CloneBlock): string {
  return JSON.stringify([
    first.path,
    first.start,
    first.end,
    second.path,
    second.start,
    second.end,
  ]);
}

function canonicalComponentPair(a: string, b: string): readonly [string, string] {
  return compareText(a, b) <= 0 ? [a, b] : [b, a];
}

function componentPairKey(components: readonly [string, string]): string {
  return JSON.stringify([components[0], components[1]]);
}

function validateBlock(value: unknown): CloneBlock {
  const row = assertRecord(value);
  const { path, start, end } = row;
  if (
    typeof path !== 'string' ||
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(end) ||
    (start as number) < 1 ||
    (end as number) < (start as number)
  )
    throw new NormalizationError('invalid_input');
  return {
    path: repositoryRelativePath(path, 'invalid_input'),
    start: start as number,
    end: end as number,
  };
}

function canonicalizePairs(pairs: readonly ClonePair[]): CanonicalPair[] {
  if (!Array.isArray(pairs)) throw new NormalizationError('invalid_input');
  const count = pairs.length;
  if (!Number.isSafeInteger(count) || count < 0) throw new NormalizationError('invalid_input');
  if (count > CLONE_BLOCK_MAX_PAIRS) throw new NormalizationError('size_limit');
  const unique = new Map<string, CanonicalPair>();
  for (let i = 0; i < count; i++) {
    if (!Object.hasOwn(pairs, i)) throw new NormalizationError('invalid_input');
    const pair = assertRecord(pairs[i]);
    let first = validateBlock(pair.first);
    let second = validateBlock(pair.second);
    if (compareBlock(first, second) > 0) [first, second] = [second, first];
    const key = pairKey(first, second);
    if (!unique.has(key)) unique.set(key, { key, first, second });
  }
  return [...unique.values()].sort(
    (a, b) => compareBlock(a.first, b.first) || compareBlock(a.second, b.second),
  );
}

function normalizeComponentName(value: unknown): string {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > CLONE_COMPONENT_NAME_MAX_LENGTH ||
    value.trim() !== value ||
    unsafeCharacters(value)
  )
    throw new NormalizationError('invalid_input');
  return value;
}

function indexComponents(inventory: ComponentInventory): Map<string, string> {
  const row = assertRecord(inventory);
  if (row.complete !== true || !Array.isArray(row.files))
    throw new NormalizationError('invalid_input');
  const count = row.files.length;
  if (!Number.isSafeInteger(count) || count < 0) throw new NormalizationError('invalid_input');
  if (count > CLONE_COMPONENT_MAX_FILES) throw new NormalizationError('size_limit');
  const map = new Map<string, string>();
  for (let i = 0; i < count; i++) {
    if (!Object.hasOwn(row.files, i)) throw new NormalizationError('invalid_input');
    const entry = assertRecord(row.files[i]);
    if (typeof entry.path !== 'string') throw new NormalizationError('invalid_input');
    const path = repositoryRelativePath(entry.path, 'invalid_input');
    if (map.has(path)) throw new NormalizationError('invalid_input');
    const component = normalizeComponentName(entry.component);
    map.set(path, component);
  }
  return map;
}

function assertSnapshotHeader(snapshot: CloneComponentSnapshot): {
  readonly provenance: TrustedToolProvenance;
  readonly origin: 'executed';
} {
  const row = assertRecord(snapshot);
  if (row.complete !== true) throw new NormalizationError('invalid_input');
  const origin = row.origin;
  if (!['executed', 'caller_claimed', 'model_inferred'].includes(origin as string))
    throw new NormalizationError('invalid_input');
  if (origin !== 'executed') throw new NormalizationError('invalid_provenance');
  const provenance = row.provenance as TrustedToolProvenance;
  assertProvenance(provenance);
  if (provenance.toolName !== 'jscpd' || provenance.tier !== 0)
    throw new NormalizationError('invalid_provenance');
  return { provenance, origin: 'executed' };
}

function resolveComponent(components: ReadonlyMap<string, string>, path: string): string {
  const component = components.get(path);
  if (component === undefined) throw new NormalizationError('invalid_input');
  return component;
}

function groupCrossComponentPairs(
  pairs: readonly CanonicalPair[],
  components: ReadonlyMap<string, string>,
): Map<string, ComponentPairGroup> {
  const groups = new Map<string, ComponentPairGroup>();
  for (const pair of pairs) {
    const firstComponent = resolveComponent(components, pair.first.path);
    const secondComponent = resolveComponent(components, pair.second.path);
    if (firstComponent === secondComponent) continue;
    const ordered = canonicalComponentPair(firstComponent, secondComponent);
    const key = componentPairKey(ordered);
    let group = groups.get(key);
    if (!group) {
      group = { components: ordered, pairs: new Set(), files: new Set() };
      groups.set(key, group);
    }
    group.pairs.add(pair.key);
    group.files.add(pair.first.path);
    group.files.add(pair.second.path);
  }
  return groups;
}

function copyMatchedBlock(block: MatchedCloneBlock): MatchedCloneBlock {
  return {
    path: block.path,
    start: block.start,
    end: block.end,
    overlapsChangedLines: block.overlapsChangedLines,
  };
}

/**
 * Compares complete, trusted jscpd clone snapshots against caller-defined component
 * inventories to identify duplicate blocks newly spanning multiple components or
 * expanding an existing cross-component pair.
 */
export function detectCloneComponentSpread(
  base: CloneComponentSnapshot,
  head: CloneComponentSnapshot,
  changedFiles: readonly ChangedFile[],
): CloneComponentSpreadResult {
  const baseHeader = assertSnapshotHeader(base);
  const headHeader = assertSnapshotHeader(head);
  if (baseHeader.provenance.toolVersion !== headHeader.provenance.toolVersion)
    throw new NormalizationError('invalid_provenance');

  const headCorrelation = correlateCloneBlocks(
    head.pairs,
    changedFiles,
    headHeader.provenance,
    headHeader.origin,
  );
  const basePairs = canonicalizePairs(base.pairs);
  const headPairs = canonicalizePairs(head.pairs);
  const baseComponents = indexComponents(base.components);
  const headComponents = indexComponents(head.components);

  const baseGroups = groupCrossComponentPairs(basePairs, baseComponents);
  const headGroups = groupCrossComponentPairs(headPairs, headComponents);

  const examples = new Map<string, CloneBlockDiagnostic>();
  for (const diagnostic of headCorrelation.diagnostics) {
    const firstComponent = resolveComponent(headComponents, diagnostic.first.path);
    const secondComponent = resolveComponent(headComponents, diagnostic.second.path);
    if (firstComponent === secondComponent) continue;
    const key = componentPairKey(canonicalComponentPair(firstComponent, secondComponent));
    if (!examples.has(key)) examples.set(key, diagnostic);
  }

  const diagnostics: CloneComponentPairDiagnostic[] = [];
  for (const [key, headGroup] of headGroups.entries()) {
    const example = examples.get(key);
    if (!example) continue;
    const baseGroup = baseGroups.get(key);
    const basePairCount = baseGroup ? baseGroup.pairs.size : 0;
    const baseFileCount = baseGroup ? baseGroup.files.size : 0;
    const headPairCount = headGroup.pairs.size;
    const headFileCount = headGroup.files.size;

    let status: CloneComponentSpreadStatus;
    if (basePairCount === 0) status = 'newly_connected';
    else if (headPairCount > basePairCount || headFileCount > baseFileCount)
      status = 'expanded_pair';
    else continue;

    diagnostics.push({
      code: 'cross-component-duplicate-spread',
      status,
      components: [headGroup.components[0], headGroup.components[1]],
      basePairCount,
      headPairCount,
      baseFileCount,
      headFileCount,
      affectedFiles: [...headGroup.files].sort(compareText),
      example: {
        first: copyMatchedBlock(example.first),
        second: copyMatchedBlock(example.second),
      },
    });
  }

  diagnostics.sort(
    (a, b) =>
      compareText(a.components[0], b.components[0]) ||
      compareText(a.components[1], b.components[1]),
  );

  return {
    source: 'static_tool',
    evidenceLevel: 'static_tool',
    tool: {
      name: headCorrelation.tool.name,
      version: headCorrelation.tool.version,
      tier: 0,
    },
    diagnostics,
  };
}
