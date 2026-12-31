import {
  projectRadonComplexity,
  type RadonComplexityInput,
  type RadonFileReport,
} from './radon-complexity-evidence.js';

const FILE_LIMIT = 5000;
const ENTRY_LIMIT = 100_000;
const MAX_DEPTH = 32;
const TEXT_LIMIT = 512;

/** The admitted decoded subset: nested entries have explicit coordinates and scores. */
export interface RadonNestedEntry {
  readonly kind: 'function' | 'class' | 'method' | 'closure';
  readonly name: string;
  readonly line: number;
  readonly column: number;
  readonly endLine: number;
  readonly endColumn: number;
  readonly complexity: number;
  readonly entries?: readonly RadonNestedEntry[];
}

export type RadonNestedFile =
  | {
      readonly path: string;
      readonly status: 'measured';
      readonly entries: readonly RadonNestedEntry[];
    }
  | { readonly path: string; readonly status: 'parsing_error'; readonly error: string };

export interface RadonNestedReportInput extends Omit<RadonComplexityInput, 'reports'> {
  readonly files: readonly RadonNestedFile[];
}

/** Admits bounded decoded Radon data, then delegates threshold and line projection. */
export function admitRadonNestedReport(input: RadonNestedReportInput) {
  const invalid = (): never => {
    throw new Error('invalid nested Radon report');
  };
  if (
    !input ||
    typeof input !== 'object' ||
    !Array.isArray(input.files) ||
    input.files.length > FILE_LIMIT ||
    !Array.isArray(input.reviewedFiles)
  )
    return invalid();

  let count = 0;
  const reports: RadonFileReport[] = [];
  for (const file of input.files) {
    if (!file || typeof file !== 'object' || typeof file.path !== 'string') return invalid();
    if (file.status === 'parsing_error') {
      reports.push({ path: file.path, status: 'parsing_error', error: file.error });
      continue;
    }
    if (file.status !== 'measured' || !Array.isArray(file.entries)) return invalid();
    const found = new Map<
      string,
      {
        signature: string;
        observation: {
          name: string;
          line: number;
          column: number;
          endLine: number;
          endColumn: number;
          complexity: number;
        };
      }
    >();
    const visit = (
      entries: readonly RadonNestedEntry[],
      parents: readonly string[],
      depth: number,
    ): void => {
      if (depth > MAX_DEPTH) return invalid();
      for (const entry of entries) {
        count += 1;
        if (count > ENTRY_LIMIT || !entry || typeof entry !== 'object' || Array.isArray(entry))
          return invalid();
        if (
          !['function', 'class', 'method', 'closure'].includes(entry.kind) ||
          typeof entry.name !== 'string' ||
          entry.name.length < 1 ||
          entry.name.length > TEXT_LIMIT ||
          entry.name.trim() !== entry.name ||
          !Number.isSafeInteger(entry.line) ||
          entry.line < 1 ||
          !Number.isSafeInteger(entry.column) ||
          entry.column < 0 ||
          !Number.isSafeInteger(entry.endLine) ||
          entry.endLine < entry.line ||
          !Number.isSafeInteger(entry.endColumn) ||
          entry.endColumn < 0 ||
          (entry.endLine === entry.line && entry.endColumn < entry.column) ||
          !Number.isSafeInteger(entry.complexity) ||
          entry.complexity < 0 ||
          entry.complexity > 1_000_000 ||
          (entry.entries !== undefined && !Array.isArray(entry.entries))
        )
          return invalid();
        const qualified = [...parents, entry.name].join('.');
        if (entry.kind !== 'class') {
          const observation = {
            name: qualified,
            line: entry.line,
            column: entry.column,
            endLine: entry.endLine,
            endColumn: entry.endColumn,
            complexity: entry.complexity,
          };
          const identity = [
            qualified,
            entry.line,
            entry.column,
            entry.endLine,
            entry.endColumn,
          ].join('\0');
          const signature = String(entry.complexity);
          const previous = found.get(identity);
          if (previous && previous.signature !== signature) return invalid();
          if (!previous) found.set(identity, { signature, observation });
        }
        if (entry.entries)
          visit(
            entry.entries,
            entry.kind === 'class' ? [entry.name] : [...parents, entry.name],
            depth + 1,
          );
      }
    };
    visit(file.entries, [], 1);
    reports.push({
      path: file.path,
      status: 'measured',
      observations: [...found.values()].map(({ observation }) => observation),
    });
  }
  if (input.files.length !== input.reviewedFiles.length) return invalid();
  return projectRadonComplexity({
    radonVersion: input.radonVersion,
    reviewedFiles: input.reviewedFiles,
    changedFiles: input.changedFiles,
    threshold: input.threshold,
    reports,
  });
}
