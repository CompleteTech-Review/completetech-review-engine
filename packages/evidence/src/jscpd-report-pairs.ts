import {
  checkedRepositoryRoot,
  repositoryRelativePath,
  type ChangedFile,
} from './changed-lines.js';
import {
  CLONE_BLOCK_MAX_PAIRS,
  correlateCloneBlocks,
  type ClonePair,
} from './clone-block-evidence.js';
import { NormalizationError, type TrustedToolProvenance } from './sarif.js';
import type { JsonEvidenceOrigin } from './json-normalizer.js';

interface JscpdFileLocation {
  readonly name: string;
  readonly start: number;
  readonly end: number;
}

interface JscpdDuplicate {
  readonly firstFile: JscpdFileLocation;
  readonly secondFile: JscpdFileLocation;
}

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new NormalizationError('invalid_input');
  return value as Record<string, unknown>;
}

function location(value: unknown, root: string): JscpdFileLocation {
  const row = record(value);
  if (
    typeof row.name !== 'string' ||
    !Number.isSafeInteger(row.start) ||
    !Number.isSafeInteger(row.end) ||
    (row.start as number) < 1 ||
    (row.end as number) < (row.start as number)
  )
    throw new NormalizationError('invalid_input');
  return {
    name: repositoryRelativePath(row.name, 'invalid_input', root),
    start: row.start as number,
    end: row.end as number,
  };
}

/** Adapts an already decoded, narrowly shaped jscpd report into clone correlation. */
export function correlateJscpdReportPairs(
  report: unknown,
  repositoryRoot: string,
  changedFiles: readonly ChangedFile[],
  provenance: TrustedToolProvenance,
  origin: JsonEvidenceOrigin,
) {
  const root = checkedRepositoryRoot(repositoryRoot, 'invalid_input');
  if (!root) throw new NormalizationError('invalid_input');
  const duplicatesValue = record(report).duplicates;
  if (!Array.isArray(duplicatesValue)) throw new NormalizationError('invalid_input');
  const count = duplicatesValue.length;
  if (!Number.isSafeInteger(count) || count < 0) throw new NormalizationError('invalid_input');
  if (count > CLONE_BLOCK_MAX_PAIRS) throw new NormalizationError('size_limit');

  // Validate every row and path before building the projected pair list.
  const validated: JscpdDuplicate[] = [];
  for (let i = 0; i < count; i++) {
    if (!Object.hasOwn(duplicatesValue, i)) throw new NormalizationError('invalid_input');
    const row = record(duplicatesValue[i]);
    validated.push({
      firstFile: location(row.firstFile, root),
      secondFile: location(row.secondFile, root),
    });
  }
  const pairs: ClonePair[] = validated.map(({ firstFile, secondFile }) => ({
    first: { path: firstFile.name, start: firstFile.start, end: firstFile.end },
    second: { path: secondFile.name, start: secondFile.start, end: secondFile.end },
  }));
  return correlateCloneBlocks(pairs, changedFiles, provenance, origin);
}
