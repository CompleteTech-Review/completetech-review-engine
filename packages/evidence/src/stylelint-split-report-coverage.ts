import { checkedRepositoryRoot, repositoryRelativePath } from './changed-lines.js';
import {
  admitStylelintJson,
  type StylelintJsonAdmissionInput,
} from './stylelint-json-admission.js';

const MAX_PARTITIONS = 1000;
const MAX_FILES = 1000;

export interface StylelintSplitPartitionAssignment {
  readonly id: string;
  readonly files: readonly string[];
}

export interface StylelintSplitReportPart {
  readonly id: string;
  readonly runId: string;
  readonly revision: string;
  readonly checkoutRoot: string;
  readonly execution: StylelintJsonAdmissionInput['execution'];
  readonly status: 'complete' | 'failed';
  readonly results?: unknown;
}

export interface StylelintSplitReportInput {
  readonly runId: string;
  readonly revision: string;
  readonly checkoutRoot: string;
  readonly execution: StylelintJsonAdmissionInput['execution'];
  readonly roster: readonly StylelintSplitPartitionAssignment[];
  readonly changedFiles: StylelintJsonAdmissionInput['changedFiles'];
  readonly parts: readonly StylelintSplitReportPart[];
}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function fail(): never {
  throw new Error('invalid Stylelint split report');
}

function boundedArray(value: unknown, max: number): value is readonly unknown[] {
  return Array.isArray(value) && value.length <= max;
}

function validIdentity(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value);
}

function canonical(value: unknown, root: string): string {
  if (typeof value !== 'string' || value.length > 4096) return fail();
  try {
    return repositoryRelativePath(value, 'invalid_input', root);
  } catch {
    return fail();
  }
}

function sameExecution(left: unknown, right: StylelintJsonAdmissionInput['execution']): boolean {
  return (
    record(left) &&
    left.status === right.status &&
    left.tier === right.tier &&
    left.tool === right.tool &&
    left.toolVersion === right.toolVersion
  );
}

/** Assembles disjoint decoded parts from one pinned execution before JSON admission. */
export function assembleStylelintSplitReport(input: StylelintSplitReportInput) {
  if (
    !record(input) ||
    !validIdentity(input.runId) ||
    typeof input.revision !== 'string' ||
    !/^(?:[a-fA-F0-9]{40}|[a-fA-F0-9]{64})$/.test(input.revision) ||
    !boundedArray(input.roster, MAX_PARTITIONS) ||
    input.roster.length === 0 ||
    !boundedArray(input.parts, MAX_PARTITIONS) ||
    !input.execution ||
    !sameExecution(input.execution, input.execution)
  )
    return fail();

  let root: string | undefined;
  try {
    root = checkedRepositoryRoot(input.checkoutRoot, 'invalid_input');
  } catch {
    return fail();
  }
  if (!root) return fail();

  const assignments = new Map<string, Set<string>>();
  const allFiles = new Set<string>();
  for (const entry of input.roster) {
    if (!record(entry) || !validIdentity(entry.id) || assignments.has(entry.id)) return fail();
    if (!boundedArray(entry.files, MAX_FILES)) return fail();
    const files = new Set<string>();
    for (const raw of entry.files) {
      const path = canonical(raw, root);
      if (files.has(path) || allFiles.has(path)) return fail();
      files.add(path);
      allFiles.add(path);
    }
    if (files.size === 0) return fail();
    assignments.set(entry.id, files);
  }
  if (allFiles.size > MAX_FILES) return fail();

  const seenParts = new Set<string>();
  const results: unknown[] = [];
  let complete = input.parts.length === input.roster.length;
  for (const part of input.parts) {
    if (
      !record(part) ||
      !validIdentity(part.id) ||
      seenParts.has(part.id) ||
      !assignments.has(part.id) ||
      part.runId !== input.runId ||
      part.revision !== input.revision ||
      part.checkoutRoot !== root ||
      !sameExecution(part.execution, input.execution) ||
      (part.status !== 'complete' && part.status !== 'failed')
    )
      return fail();
    seenParts.add(part.id);
    if (part.status === 'failed') {
      if (part.results !== undefined) return fail();
      complete = false;
      continue;
    }
    if (!boundedArray(part.results, MAX_FILES)) return fail();
    const allowedFiles = assignments.get(part.id)!;
    for (const result of part.results) {
      if (!record(result)) return fail();
      const path = canonical(result.source, root);
      if (!allowedFiles.has(path)) return fail();
      results.push(result);
      if (results.length > MAX_FILES) return fail();
    }
  }
  if (seenParts.size !== input.parts.length) return fail();
  for (const id of assignments.keys()) if (!seenParts.has(id)) complete = false;

  return admitStylelintJson({
    execution: input.execution,
    inventory: { complete, files: [...allFiles] },
    changedFiles: input.changedFiles,
    results,
    checkoutRoot: root,
  });
}
