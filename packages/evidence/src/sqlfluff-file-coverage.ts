import { repositoryRelativePath } from './changed-lines.js';
import {
  projectSqlfluffChangeEvidence,
  type SqlfluffChangeInput,
  type SqlfluffChangeFileResult,
} from './sqlfluff-change-evidence.js';

const MAX_CORRESPONDENCES = 5000;

export type SqlfluffFileCoverageInput = SqlfluffChangeInput;

export interface SqlfluffFileCorrespondence {
  readonly beforePath: string;
  readonly afterPath: string;
}

export interface SqlfluffFileCoverageComparisonInput {
  readonly before: SqlfluffFileCoverageInput;
  readonly after: SqlfluffFileCoverageInput;
  /** Caller-confirmed one-to-one file identity, including renames. */
  readonly correspondence: readonly SqlfluffFileCorrespondence[];
}

export type SqlfluffCoverageOutcome =
  | 'stable'
  | 'violations_changed'
  | 'new_parsing_failure'
  | 'new_templating_failure'
  | 'recovered'
  | 'failure_persisted'
  | 'failure_cause_changed';

export interface SqlfluffViolationKey {
  readonly code: string;
  readonly line: number;
  readonly position: number;
}

export interface SqlfluffComparedFile {
  readonly beforePath: string;
  readonly afterPath: string;
  readonly outcome: SqlfluffCoverageOutcome;
  /** True only when both revisions produced valid violation lists. */
  readonly comparable: boolean;
  readonly beforeFailure?: 'parsing' | 'templating';
  readonly afterFailure?: 'parsing' | 'templating';
  readonly addedViolations: readonly SqlfluffViolationKey[];
  readonly removedViolations: readonly SqlfluffViolationKey[];
}

export type SqlfluffUnpairedFile =
  | { readonly path: string; readonly status: 'succeeded' }
  | {
      readonly path: string;
      readonly status: 'failed';
      readonly failure: 'parsing' | 'templating';
    };

/** Compares caller-confirmed file identities across two complete pinned report inventories. */
export function compareSqlfluffFileCoverage(input: SqlfluffFileCoverageComparisonInput): {
  readonly toolVersion: '3.4.2';
  readonly evidenceCeiling: 'static_tool';
  readonly files: readonly SqlfluffComparedFile[];
  readonly unpairedBefore: readonly SqlfluffUnpairedFile[];
  readonly unpairedAfter: readonly SqlfluffUnpairedFile[];
} {
  if (!input || typeof input !== 'object' || !Array.isArray(input.correspondence))
    throw new Error('invalid file correspondence');
  const before = projectSqlfluffChangeEvidence(input.before);
  const after = projectSqlfluffChangeEvidence(input.after);
  if (input.correspondence.length > MAX_CORRESPONDENCES)
    throw new Error('invalid file correspondence');

  const beforeFiles = new Map(before.files.map((file) => [file.path, file]));
  const afterFiles = new Map(after.files.map((file) => [file.path, file]));
  const usedBefore = new Set<string>();
  const usedAfter = new Set<string>();
  const files: SqlfluffComparedFile[] = [];
  for (const pair of input.correspondence) {
    if (
      !pair ||
      typeof pair !== 'object' ||
      typeof pair.beforePath !== 'string' ||
      typeof pair.afterPath !== 'string'
    )
      throw new Error('invalid file correspondence');
    const beforePath = repositoryRelativePath(pair.beforePath, 'invalid_input');
    const afterPath = repositoryRelativePath(pair.afterPath, 'invalid_input');
    const oldFile = beforeFiles.get(beforePath);
    const newFile = afterFiles.get(afterPath);
    if (!oldFile || !newFile || usedBefore.has(beforePath) || usedAfter.has(afterPath))
      throw new Error('invalid file correspondence');
    usedBefore.add(beforePath);
    usedAfter.add(afterPath);
    files.push(compareFile(oldFile, newFile));
  }
  files.sort(
    (a, b) => a.beforePath.localeCompare(b.beforePath) || a.afterPath.localeCompare(b.afterPath),
  );
  return {
    toolVersion: before.toolVersion,
    evidenceCeiling: 'static_tool',
    files,
    unpairedBefore: before.files.filter((file) => !usedBefore.has(file.path)).map(unpaired),
    unpairedAfter: after.files.filter((file) => !usedAfter.has(file.path)).map(unpaired),
  };
}

function compareFile(
  oldFile: SqlfluffChangeFileResult,
  newFile: SqlfluffChangeFileResult,
): SqlfluffComparedFile {
  if (oldFile.status === 'failed' || newFile.status === 'failed') {
    let outcome: SqlfluffCoverageOutcome;
    if (oldFile.status === 'succeeded')
      outcome = newFile.failure === 'parsing' ? 'new_parsing_failure' : 'new_templating_failure';
    else if (newFile.status === 'succeeded') outcome = 'recovered';
    else
      outcome = oldFile.failure === newFile.failure ? 'failure_persisted' : 'failure_cause_changed';
    return {
      beforePath: oldFile.path,
      afterPath: newFile.path,
      outcome,
      comparable: false,
      ...(oldFile.status === 'failed' ? { beforeFailure: oldFile.failure } : {}),
      ...(newFile.status === 'failed' ? { afterFailure: newFile.failure } : {}),
      addedViolations: [],
      removedViolations: [],
    };
  }
  const oldKeys = violationMap(oldFile.diagnostics);
  const newKeys = violationMap(newFile.diagnostics);
  const addedViolations = [...newKeys.entries()]
    .filter(([key]) => !oldKeys.has(key))
    .map(([, value]) => value);
  const removedViolations = [...oldKeys.entries()]
    .filter(([key]) => !newKeys.has(key))
    .map(([, value]) => value);
  const sort = (a: SqlfluffViolationKey, b: SqlfluffViolationKey) =>
    a.line - b.line || a.position - b.position || a.code.localeCompare(b.code);
  addedViolations.sort(sort);
  removedViolations.sort(sort);
  return {
    beforePath: oldFile.path,
    afterPath: newFile.path,
    outcome: addedViolations.length || removedViolations.length ? 'violations_changed' : 'stable',
    comparable: true,
    addedViolations,
    removedViolations,
  };
}

function violationMap(
  diagnostics: SqlfluffChangeFileResult['diagnostics'],
): Map<string, SqlfluffViolationKey> {
  return new Map(
    diagnostics.map((diagnostic) => {
      const value = { code: diagnostic.code, line: diagnostic.line, position: diagnostic.position };
      return [JSON.stringify(value), value];
    }),
  );
}

function unpaired(file: SqlfluffChangeFileResult): SqlfluffUnpairedFile {
  if (file.status === 'succeeded') return { path: file.path, status: 'succeeded' };
  if (file.failure !== 'parsing' && file.failure !== 'templating')
    throw new Error('invalid projected failure');
  return { path: file.path, status: 'failed', failure: file.failure };
}
