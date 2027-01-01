import { repositoryRelativePath, type ChangedLineIndex } from './changed-lines.js';
import { mapSqlfluffJsonAdmission, type SqlfluffJsonFile } from './sqlfluff-json-admission.js';
import {
  SQLFLUFF_PINNED_VERSION,
  type SqlfluffChangeFileResult,
} from './sqlfluff-change-evidence.js';

const MAX_FILES = 5000;
const MAX_BATCHES = 100;
const MAX_VIOLATIONS = 20000;
const MAX_BATCH_ID_LENGTH = 128;
const MAX_REVISION_LENGTH = 128;

export interface SqlfluffReportBatch {
  readonly id: string;
  readonly revision: string;
  readonly status: 'available' | 'unavailable';
  /** Caller-declared files assigned to this batch. All batches partition the inventory. */
  readonly files: readonly string[];
  /** Complete SQLFluff output for available batches; empty for unavailable batches. */
  readonly lintFiles: readonly SqlfluffJsonFile[];
}

export interface SqlfluffSplitFileAdmissionInput {
  readonly toolVersion: string;
  /** Caller-declared immutable revision shared by every batch. */
  readonly revision: string;
  readonly reviewedFiles: readonly string[];
  readonly batches: readonly SqlfluffReportBatch[];
  readonly changedLines: ChangedLineIndex;
}

export type SqlfluffSplitFileResult =
  | SqlfluffChangeFileResult
  | {
      readonly path: string;
      readonly status: 'unavailable';
      readonly reason: 'batch_unavailable';
      readonly diagnostics: readonly [];
    };

/** Joins bounded, caller-assigned SQLFluff report batches for one revision. */
export function mapSqlfluffSplitFileAdmission(input: SqlfluffSplitFileAdmissionInput): {
  readonly toolVersion: typeof SQLFLUFF_PINNED_VERSION;
  readonly evidenceCeiling: 'static_tool';
  readonly files: readonly SqlfluffSplitFileResult[];
} {
  if (
    !input ||
    input.toolVersion !== SQLFLUFF_PINNED_VERSION ||
    !validRevision(input.revision) ||
    !Array.isArray(input.reviewedFiles) ||
    input.reviewedFiles.length > MAX_FILES ||
    !Array.isArray(input.batches) ||
    input.batches.length < 1 ||
    input.batches.length > MAX_BATCHES
  )
    throw new Error('invalid SQLFluff split admission input');

  const inventory = new Set<string>();
  for (let i = 0; i < input.reviewedFiles.length; i++) {
    if (!Object.hasOwn(input.reviewedFiles, i))
      throw new Error('invalid SQLFluff split admission input');
    const path = input.reviewedFiles[i];
    if (
      typeof path !== 'string' ||
      repositoryRelativePath(path, 'invalid_input') !== path ||
      !/\.sql$/iu.test(path) ||
      inventory.has(path)
    )
      throw new Error('invalid SQLFluff split admission input');
    inventory.add(path);
  }

  const seenIds = new Set<string>();
  const assigned = new Set<string>();
  const joinedReports: SqlfluffJsonFile[] = [];
  const unavailable = new Set<string>();
  let assignmentCount = 0;
  let violationCount = 0;
  for (let i = 0; i < input.batches.length; i++) {
    if (!Object.hasOwn(input.batches, i)) throw new Error('invalid SQLFluff split admission input');
    const batch = input.batches[i];
    if (
      !batch ||
      typeof batch.id !== 'string' ||
      batch.id.length < 1 ||
      batch.id.length > MAX_BATCH_ID_LENGTH ||
      seenIds.has(batch.id) ||
      batch.revision !== input.revision ||
      !Array.isArray(batch.files) ||
      !Array.isArray(batch.lintFiles)
    )
      throw new Error('invalid SQLFluff split admission input');
    seenIds.add(batch.id);
    assignmentCount += batch.files.length;
    if (assignmentCount > MAX_FILES) throw new Error('SQLFluff split admission limit exceeded');
    for (let j = 0; j < batch.files.length; j++) {
      if (!Object.hasOwn(batch.files, j)) throw new Error('invalid SQLFluff split admission input');
      const path = batch.files[j];
      if (typeof path !== 'string' || !inventory.has(path) || assigned.has(path))
        throw new Error('invalid SQLFluff split admission assignment');
      assigned.add(path);
    }
    if (batch.status === 'unavailable') {
      if (batch.lintFiles.length !== 0) throw new Error('invalid unavailable SQLFluff batch');
      for (const path of batch.files) unavailable.add(path);
      continue;
    }
    if (batch.status !== 'available' || batch.files.length === 0)
      throw new Error('invalid SQLFluff split admission input');
    if (batch.lintFiles.length !== batch.files.length)
      throw new Error('incomplete SQLFluff batch output');
    const filesInBatch = new Set(batch.files);
    for (let j = 0; j < batch.lintFiles.length; j++) {
      if (!Object.hasOwn(batch.lintFiles, j))
        throw new Error('invalid SQLFluff split admission input');
      const report = batch.lintFiles[j];
      if (!report || typeof report.filepath !== 'string' || !filesInBatch.has(report.filepath))
        throw new Error('SQLFluff receipt outside assigned batch');
      violationCount += report.violations.length;
      if (violationCount > MAX_VIOLATIONS)
        throw new Error('SQLFluff split admission limit exceeded');
      joinedReports.push(report);
    }
  }
  if (assigned.size !== inventory.size) throw new Error('incomplete SQLFluff split assignment');

  const availableFiles = input.reviewedFiles.filter((path) => !unavailable.has(path));
  const admitted = mapSqlfluffJsonAdmission({
    toolVersion: input.toolVersion,
    reviewedFiles: availableFiles,
    lintFiles: joinedReports,
    changedLines: input.changedLines,
  });
  const byPath = new Map(admitted.files.map((file) => [file.path, file]));
  const files: SqlfluffSplitFileResult[] = input.reviewedFiles.map((path) =>
    unavailable.has(path)
      ? { path, status: 'unavailable', reason: 'batch_unavailable', diagnostics: [] }
      : byPath.get(path)!,
  );
  files.sort((left, right) => left.path.localeCompare(right.path));
  return { toolVersion: SQLFLUFF_PINNED_VERSION, evidenceCeiling: 'static_tool', files };
}

function validRevision(revision: unknown): revision is string {
  return (
    typeof revision === 'string' &&
    revision.length > 0 &&
    revision.length <= MAX_REVISION_LENGTH &&
    /^[A-Za-z0-9._:-]+$/u.test(revision)
  );
}
