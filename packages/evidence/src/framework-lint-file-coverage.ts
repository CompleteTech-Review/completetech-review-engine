import { TextDecoder } from 'node:util';
import { repositoryRelativePath, type ChangedFile } from './changed-lines.js';
import {
  normalizeToolJson,
  TOOL_JSON_MAX_BYTES,
  type JsonEvidenceOrigin,
} from './json-normalizer.js';
import { NormalizationError, unsafeCharacters, type TrustedToolProvenance } from './sarif.js';

export interface FrameworkLintFileCoverageOptions {
  readonly origin: JsonEvidenceOrigin;
  readonly repositoryRoot?: string;
  /** Exact IDs from the trusted, execution-matched framework rule inventory. */
  readonly ruleIds: readonly string[];
}

export interface FrameworkLintFileCoverageRow {
  readonly path: string;
  readonly status: 'clean' | 'diagnostics' | 'ignored' | 'unparseable' | 'missing';
  readonly selectedDiagnosticCount: number;
}

export interface FrameworkLintFileCoverage {
  readonly source: 'model' | 'static_tool';
  readonly evidenceLevel: 'model_inferred' | 'static_tool';
  readonly origin: JsonEvidenceOrigin;
  readonly files: readonly FrameworkLintFileCoverageRow[];
}

/** Compare changed paths with validated ESLint JSON file rows, retaining empty rows. */
export function projectFrameworkLintFileCoverage(
  input: Uint8Array,
  provenance: TrustedToolProvenance,
  changedFiles: readonly ChangedFile[],
  options: FrameworkLintFileCoverageOptions,
): FrameworkLintFileCoverage {
  if (!options || !Array.isArray(options.ruleIds)) throw new NormalizationError('invalid_input');
  const selected = new Set<string>();
  if (options.ruleIds.length === 0 || options.ruleIds.length > 2000)
    throw new NormalizationError('invalid_input');
  for (let index = 0; index < options.ruleIds.length; index++) {
    if (!Object.hasOwn(options.ruleIds, index)) throw new NormalizationError('invalid_input');
    const id = options.ruleIds[index];
    if (
      typeof id !== 'string' ||
      !id.trim() ||
      id !== id.trim() ||
      id.length > 512 ||
      unsafeCharacters(id) ||
      selected.has(id)
    )
      throw new NormalizationError('invalid_input');
    selected.add(id);
  }

  normalizeToolJson(input, provenance, changedFiles, {
    format: 'eslint-json',
    origin: options.origin,
    ...(options.repositoryRoot === undefined ? {} : { repositoryRoot: options.repositoryRoot }),
  });
  if (input.byteLength > TOOL_JSON_MAX_BYTES) throw new NormalizationError('size_limit');
  let report: unknown;
  try {
    report = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(input)) as unknown;
  } catch {
    throw new NormalizationError('invalid_input');
  }
  if (!Array.isArray(report)) throw new NormalizationError('invalid_json');

  const root = options.repositoryRoot;
  const rows = new Map<string, { messages: Record<string, unknown>[] }>();
  for (const raw of report) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw))
      throw new NormalizationError('invalid_json');
    const file = raw as Record<string, unknown>;
    const path = repositoryRelativePath(file.filePath as string, 'invalid_json', root);
    rows.set(path, { messages: file.messages as Record<string, unknown>[] });
  }

  const files = changedFiles.map((change) => {
    const path = repositoryRelativePath(change.path, 'invalid_changed_lines');
    const row = rows.get(path);
    if (!row)
      return Object.freeze({ path, status: 'missing' as const, selectedDiagnosticCount: 0 });
    const messages = row.messages;
    const fatal = messages.some((message) => message.fatal === true);
    const ignored =
      messages.length > 0 &&
      messages.every(
        (message) =>
          message.ruleId === null &&
          message.severity === 1 &&
          typeof message.message === 'string' &&
          message.message.startsWith('File ignored because'),
      );
    const count = messages.filter(
      (message) =>
        message.fatal !== true &&
        typeof message.ruleId === 'string' &&
        selected.has(message.ruleId),
    ).length;
    const status = fatal
      ? 'unparseable'
      : ignored
        ? 'ignored'
        : messages.length === 0
          ? 'clean'
          : 'diagnostics';
    return Object.freeze({ path, status, selectedDiagnosticCount: count });
  });
  return Object.freeze({
    source: options.origin === 'executed' ? 'static_tool' : 'model',
    evidenceLevel: options.origin === 'executed' ? 'static_tool' : 'model_inferred',
    origin: options.origin,
    files: Object.freeze(files),
  });
}
