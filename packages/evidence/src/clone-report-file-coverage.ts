import {
  checkedRepositoryRoot,
  repositoryRelativePath,
  type ChangedFile,
} from './changed-lines.js';
import { CLONE_BLOCK_MAX_PAIRS, type CloneBlock, type ClonePair } from './clone-block-evidence.js';
import { NormalizationError } from './sarif.js';

export interface CloneReportScanInventory {
  readonly executionId: string;
  readonly repositoryRoot: string;
  readonly revision: string;
  readonly files: readonly string[];
}

export interface CloneReportFileCoverageInput {
  readonly executionId: string;
  readonly repositoryRoot: string;
  readonly reviewedRevision: string;
  readonly changedFiles: readonly ChangedFile[];
  readonly pairs: readonly ClonePair[];
  readonly inventory?: CloneReportScanInventory;
}

export interface CloneReportFileCoverage {
  readonly status: 'complete' | 'incomplete';
  readonly filesWithClones: readonly string[] | null;
  readonly filesWithoutClones: readonly string[] | null;
  readonly omittedFiles: readonly string[] | null;
  readonly pairs: readonly ClonePair[] | null;
}

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new NormalizationError('invalid_input');
  return value as Record<string, unknown>;
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function compareBlock(a: CloneBlock, b: CloneBlock): number {
  return compareText(a.path, b.path) || a.start - b.start || a.end - b.end;
}

function normalizedBlock(value: unknown, root: string): CloneBlock {
  const row = record(value);
  if (
    typeof row.path !== 'string' ||
    !Number.isSafeInteger(row.start) ||
    !Number.isSafeInteger(row.end) ||
    (row.start as number) < 1 ||
    (row.end as number) < (row.start as number)
  )
    throw new NormalizationError('invalid_input');
  return {
    path: repositoryRelativePath(row.path, 'invalid_input', root),
    start: row.start as number,
    end: row.end as number,
  };
}

function normalizePairs(values: readonly ClonePair[], root: string): ClonePair[] {
  if (!Array.isArray(values)) throw new NormalizationError('invalid_input');
  const count = values.length;
  if (!Number.isSafeInteger(count) || count < 0) throw new NormalizationError('invalid_input');
  if (count > CLONE_BLOCK_MAX_PAIRS) throw new NormalizationError('size_limit');
  const unique = new Map<string, ClonePair>();
  for (let i = 0; i < count; i++) {
    if (!Object.hasOwn(values, i)) throw new NormalizationError('invalid_input');
    const pair = record(values[i]);
    let first = normalizedBlock(pair.first, root);
    let second = normalizedBlock(pair.second, root);
    if (compareBlock(first, second) > 0) [first, second] = [second, first];
    const key = JSON.stringify([
      first.path,
      first.start,
      first.end,
      second.path,
      second.start,
      second.end,
    ]);
    if (!unique.has(key)) unique.set(key, { first, second });
  }
  return [...unique.values()].sort(
    (a, b) => compareBlock(a.first, b.first) || compareBlock(a.second, b.second),
  );
}

/** Projects changed-file clone coverage from caller-attested scan inventory and pairs. */
export function projectCloneReportFileCoverage(
  input: CloneReportFileCoverageInput,
): CloneReportFileCoverage {
  const row = record(input);
  const root = checkedRepositoryRoot(row.repositoryRoot as string, 'invalid_input');
  if (
    !root ||
    typeof row.executionId !== 'string' ||
    row.executionId.length === 0 ||
    typeof row.reviewedRevision !== 'string' ||
    row.reviewedRevision.length === 0 ||
    !Array.isArray(row.changedFiles)
  )
    throw new NormalizationError('invalid_input');

  if (row.inventory === undefined) {
    return {
      status: 'incomplete',
      filesWithClones: null,
      filesWithoutClones: null,
      omittedFiles: null,
      pairs: null,
    };
  }
  const inventory = record(row.inventory);
  const inventoryRoot = checkedRepositoryRoot(inventory.repositoryRoot as string, 'invalid_input');
  if (
    inventory.executionId !== row.executionId ||
    inventory.revision !== row.reviewedRevision ||
    inventoryRoot !== root
  )
    throw new NormalizationError('invalid_provenance');
  if (!Array.isArray(inventory.files)) throw new NormalizationError('invalid_input');
  if (inventory.files.length > 5000) throw new NormalizationError('size_limit');

  const scanned = new Set<string>();
  for (let i = 0; i < inventory.files.length; i++) {
    if (!Object.hasOwn(inventory.files, i) || typeof inventory.files[i] !== 'string')
      throw new NormalizationError('invalid_input');
    const path = repositoryRelativePath(inventory.files[i] as string, 'invalid_input', root);
    if (scanned.has(path)) throw new NormalizationError('invalid_input');
    scanned.add(path);
  }

  const changed = new Set<string>();
  for (let i = 0; i < row.changedFiles.length; i++) {
    if (!Object.hasOwn(row.changedFiles, i)) throw new NormalizationError('invalid_input');
    const file = record(row.changedFiles[i]);
    if (typeof file.path !== 'string') throw new NormalizationError('invalid_input');
    const path = repositoryRelativePath(file.path, 'invalid_input', root);
    if (changed.has(path)) throw new NormalizationError('invalid_changed_lines');
    changed.add(path);
  }

  const pairs = normalizePairs(row.pairs as readonly ClonePair[], root);
  const cloned = new Set<string>();
  for (const pair of pairs) {
    for (const endpoint of [pair.first.path, pair.second.path]) {
      if (!scanned.has(endpoint)) throw new NormalizationError('invalid_input');
      if (changed.has(endpoint)) cloned.add(endpoint);
    }
  }

  const reviewed = [...changed].sort(compareText);
  return {
    status: 'complete',
    filesWithClones: reviewed.filter((path) => cloned.has(path) && scanned.has(path)),
    filesWithoutClones: reviewed.filter((path) => scanned.has(path) && !cloned.has(path)),
    omittedFiles: reviewed.filter((path) => !scanned.has(path)),
    pairs,
  };
}
