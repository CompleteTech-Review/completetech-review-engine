import { NormalizationError, unsafeCharacters } from './sarif.js';

export const CHANGED_MAX_FILES = 5000;
export const CHANGED_MAX_LINES = 200_000;

/** An inclusive range of head-side line numbers. */
export interface LineRange {
  readonly start: number;
  readonly end: number;
}

/** Lines added or modified at the head SHA, as computed from the pull request diff. */
export interface ChangedFile {
  readonly path: string;
  readonly lines: readonly LineRange[];
}

/**
 * How a report location relates to the change: on a changed line, in a changed file
 * but outside its changed lines (or without a line), in an unchanged file, or with
 * no repository location at all.
 */
export type ChangeMatch = 'changed_line' | 'changed_file' | 'unchanged_file' | 'unmapped';

export type ChangedLineIndex = ReadonlyMap<string, readonly LineRange[]>;

type Reason =
  'invalid_junit' | 'invalid_coverage' | 'invalid_json' | 'invalid_changed_lines' | 'invalid_input';

/**
 * Validates a repository-relative path. A trusted checkout root, when supplied, is
 * stripped from absolute report paths; any other absolute or traversing path is
 * rejected rather than guessed at. A single leading `./` is accepted.
 */
export function repositoryRelativePath(
  value: string,
  reason: Reason,
  repositoryRoot?: string,
): string {
  let path = value;
  if (repositoryRoot !== undefined && path.startsWith(`${repositoryRoot}/`))
    path = path.slice(repositoryRoot.length + 1);
  if (path.startsWith('./')) path = path.slice(2);
  if (
    path.length === 0 ||
    path.length > 4096 ||
    path.startsWith('/') ||
    /[\\:]/u.test(path) ||
    unsafeCharacters(path) ||
    path.split('/').some((part) => part === '' || part === '.' || part === '..')
  )
    throw new NormalizationError(reason);
  return path;
}

/** The trusted checkout root must itself be a clean absolute POSIX path. */
export function checkedRepositoryRoot(
  root: string | undefined,
  reason: Reason,
): string | undefined {
  if (root === undefined) return undefined;
  if (
    typeof root !== 'string' ||
    root.length < 2 ||
    root.length > 4096 ||
    !root.startsWith('/') ||
    root.endsWith('/') ||
    /[\\]/u.test(root) ||
    unsafeCharacters(root) ||
    root
      .slice(1)
      .split('/')
      .some((part) => part === '' || part === '.' || part === '..')
  )
    throw new NormalizationError(reason);
  return root;
}

/** Validates and indexes changed lines, merging overlapping or adjacent ranges. */
export function indexChangedLines(files: readonly ChangedFile[]): ChangedLineIndex {
  if (!Array.isArray(files) || files.length > CHANGED_MAX_FILES)
    throw new NormalizationError('invalid_changed_lines');
  const index = new Map<string, readonly LineRange[]>();
  let total = 0;
  let rawRangeCount = 0;
  for (const [position, file] of files.entries()) {
    if (
      !Object.hasOwn(files, position) ||
      !file ||
      typeof file.path !== 'string' ||
      !Array.isArray(file.lines)
    )
      throw new NormalizationError('invalid_changed_lines');
    const path = repositoryRelativePath(file.path, 'invalid_changed_lines');
    if (path !== file.path || index.has(path))
      throw new NormalizationError('invalid_changed_lines');
    const inputRanges = file.lines as readonly LineRange[];
    rawRangeCount += inputRanges.length;
    if (rawRangeCount > CHANGED_MAX_LINES) throw new NormalizationError('invalid_changed_lines');
    const ranges: LineRange[] = [];
    for (const [position, range] of inputRanges.entries()) {
      if (
        !Object.hasOwn(inputRanges, position) ||
        !range ||
        !Number.isSafeInteger(range.start) ||
        !Number.isSafeInteger(range.end) ||
        range.start < 1 ||
        range.end < range.start
      )
        throw new NormalizationError('invalid_changed_lines');
      ranges.push({ start: range.start, end: range.end });
    }
    ranges.sort((left, right) => left.start - right.start);
    const merged: LineRange[] = [];
    for (const range of ranges) {
      const last = merged.at(-1);
      if (last && range.start <= last.end + 1)
        merged[merged.length - 1] = { start: last.start, end: Math.max(last.end, range.end) };
      else merged.push(range);
    }
    for (const range of merged) {
      total += range.end - range.start + 1;
      if (total > CHANGED_MAX_LINES) throw new NormalizationError('invalid_changed_lines');
    }
    index.set(path, Object.freeze(merged.map((range) => Object.freeze(range))));
  }
  return index;
}

function lineInRanges(ranges: readonly LineRange[], line: number): boolean {
  let low = 0;
  let high = ranges.length - 1;
  while (low <= high) {
    const middle = (low + high) >> 1;
    const range = ranges[middle]!;
    if (line < range.start) high = middle - 1;
    else if (line > range.end) low = middle + 1;
    else return true;
  }
  return false;
}

export function matchChange(
  index: ChangedLineIndex,
  path: string | null,
  line: number | null,
): ChangeMatch {
  if (path === null) return 'unmapped';
  const ranges = index.get(path);
  if (!ranges) return 'unchanged_file';
  return line !== null && lineInRanges(ranges, line) ? 'changed_line' : 'changed_file';
}

/** Compresses ascending line numbers into inclusive ranges. */
export function toRanges(lines: readonly number[]): readonly LineRange[] {
  const ranges: LineRange[] = [];
  for (const line of lines) {
    const last = ranges.at(-1);
    if (last && line === last.end + 1) ranges[ranges.length - 1] = { start: last.start, end: line };
    else ranges.push({ start: line, end: line });
  }
  return Object.freeze(ranges.map((range) => Object.freeze(range)));
}

/** A positive decimal integer attribute, without signs, exponents or leading zeros. */
export function positiveInteger(value: string | undefined, reason: Reason): number {
  if (value === undefined || !/^[1-9][0-9]{0,8}$/u.test(value))
    throw new NormalizationError(reason);
  return Number(value);
}
