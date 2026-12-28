import { TextDecoder } from 'node:util';
import {
  checkedRepositoryRoot,
  indexChangedLines,
  matchChange,
  repositoryRelativePath,
  type ChangedFile,
  type ChangeMatch,
} from './changed-lines.js';
import { assertProvenance, NormalizationError, type TrustedToolProvenance } from './sarif.js';

export const TOOL_JSON_MAX_BYTES = 4 * 1024 * 1024;
export const TOOL_JSON_MAX_DEPTH = 24;
export const TOOL_JSON_MAX_ITEMS = 100_000;
export const TOOL_JSON_MAX_RESULTS = 2000;
/** Raw producer text bound (UTF-16 code units) for fields truncated before output. */
export const TOOL_JSON_MAX_RAW_TEXT = 64 * 1024;
const MAX_OUTPUT_TEXT = 2000;
const MAX_TEST_NAME = 1024;
export type ToolJsonFormat = 'eslint-json' | 'vitest-json';
export type JsonEvidenceOrigin = 'caller_claimed' | 'model_inferred' | 'executed';

export interface ToolJsonOptions {
  readonly format: ToolJsonFormat;
  /** Trusted caller attestation; NEVER copy this from a report or model output. */
  readonly origin: JsonEvidenceOrigin;
  readonly repositoryRoot?: string;
}

export interface NormalizedJsonResult {
  /** ESLint reports null for messages without a rule. Vitest omits this field. */
  readonly ruleId?: string | null;
  readonly name: string;
  readonly message: string | null;
  readonly status: 'diagnostic' | 'passed' | 'failed' | 'skipped' | 'todo' | 'error';
  readonly severity: 'high' | 'medium' | 'info';
  readonly path: string;
  readonly startLine: number | null;
  readonly endLine: number | null;
  readonly change: ChangeMatch;
}

export interface NormalizedToolJson {
  readonly format: ToolJsonFormat;
  readonly origin: JsonEvidenceOrigin;
  readonly source: 'model' | 'static_tool' | 'test';
  readonly evidenceLevel: 'model_inferred' | 'static_tool' | 'test_reproduced';
  readonly tier: 0 | 1 | 2;
  readonly tool: { readonly name: string; readonly version: string };
  /** Producer claim only; null for ESLint, which has no report-wide success field. */
  readonly reportedSuccess: boolean | null;
  readonly results: readonly NormalizedJsonResult[];
}

function invalid(): never {
  throw new NormalizationError('invalid_json');
}

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid();
  return value as Record<string, unknown>;
}

function array(value: unknown, max = TOOL_JSON_MAX_RESULTS): unknown[] {
  if (!Array.isArray(value)) invalid();
  if (value.length > max) throw new NormalizationError('size_limit');
  return value;
}

function text(value: unknown, max = MAX_OUTPUT_TEXT, empty = false): string {
  if (typeof value !== 'string' || value.length > max || (!empty && !value.trim())) invalid();
  return value;
}

/** Truncate to at most `max` UTF-16 code units without splitting a surrogate pair. */
function clip(value: string, max = MAX_OUTPUT_TEXT): string {
  if (value.length <= max) return value;
  const code = value.charCodeAt(max - 1);
  return value.slice(0, code >= 0xd800 && code <= 0xdbff ? max - 1 : max);
}

function integer(value: unknown, minimum = 0): number {
  if (!Number.isSafeInteger(value) || (value as number) < minimum) invalid();
  return value as number;
}

/** Bound the entire graph and reject duplicate decoded keys, including ignored metadata. */
function parse(input: Uint8Array): unknown {
  if (!(input instanceof Uint8Array)) throw new NormalizationError('invalid_input');
  if (input.byteLength > TOOL_JSON_MAX_BYTES) throw new NormalizationError('size_limit');
  try {
    const source = new TextDecoder('utf-8', { fatal: true }).decode(input);
    const stack: Array<{ keys: Set<string> | null; key: boolean }> = [];
    let items = 0;
    for (let i = 0; i < source.length; i++) {
      const char = source[i];
      const top = stack.at(-1);
      if (char === '"') {
        const start = i++;
        for (; i < source.length && source[i] !== '"'; i++) {
          if (source[i] === '\\') i++;
        }
        if (top?.keys && top.key) {
          const key: unknown = JSON.parse(source.slice(start, i + 1));
          if (typeof key !== 'string' || top.keys.has(key)) invalid();
          top.keys.add(key);
          top.key = false;
        }
      } else if (char === '{' || char === '[') {
        stack.push({ keys: char === '{' ? new Set() : null, key: char === '{' });
        if (stack.length > TOOL_JSON_MAX_DEPTH) throw new NormalizationError('depth_limit');
      } else if (char === '}' || char === ']') stack.pop();
      else if (char === ',' && top) top.key = top.keys !== null;
      // Containers and separators bound keys, array entries and primitive values.
      if (char === '{' || char === '[' || char === ',' || char === ':') {
        if (++items > TOOL_JSON_MAX_ITEMS) throw new NormalizationError('size_limit');
      }
    }
    return JSON.parse(source) as unknown;
  } catch (error) {
    if (error instanceof NormalizationError) throw error;
    throw new NormalizationError('invalid_input');
  }
}

/** Shared active/suppressed ESLint message schema. */
function eslintMessage(value: unknown): Record<string, unknown> {
  const message = record(value);
  if (message.severity !== 1 && message.severity !== 2) invalid();
  if (message.fatal !== undefined && typeof message.fatal !== 'boolean') invalid();
  if (message.fatal === true && message.severity !== 2) invalid();
  if (message.ruleId !== null) text(message.ruleId, 512);
  text(message.message);
  location(message, true);
  return message;
}

/** A location is either absent or complete; columns never stand in for source lines. */
function location(
  value: Record<string, unknown>,
  exclusiveEnd = false,
): [number | null, number | null] {
  const start = value.line === undefined ? null : integer(value.line, 1);
  const end = value.endLine === undefined ? start : integer(value.endLine, 1);
  const column = value.column === undefined ? null : integer(value.column, 1);
  const endColumn = value.endColumn === undefined ? null : integer(value.endColumn, 1);
  if (
    (start === null && (end !== null || column !== null || endColumn !== null)) ||
    (end !== null && start !== null && end < start) ||
    (endColumn !== null && column === null) ||
    (end === start && column !== null && endColumn !== null && endColumn < column)
  )
    invalid();
  // ESLint columns are one-based and its end is exclusive. A later-line
  // column 1 covers no character on that line; keep same-line point locations.
  return [
    start,
    exclusiveEnd && start !== null && end !== null && end > start && endColumn === 1
      ? end - 1
      : end,
  ];
}

/**
 * Pure bounded adapters. Executed provenance is attested by the trusted caller;
 * neither successful parsing nor any field in the report establishes execution.
 */
export function normalizeToolJson(
  input: Uint8Array,
  provenance: TrustedToolProvenance,
  changedFiles: readonly ChangedFile[],
  options: ToolJsonOptions,
): NormalizedToolJson {
  assertProvenance(provenance);
  if (!options || !['eslint-json', 'vitest-json'].includes(options.format))
    throw new NormalizationError('unsupported_format');
  if (!['caller_claimed', 'model_inferred', 'executed'].includes(options.origin))
    throw new NormalizationError('invalid_provenance');
  const toolName = options.format === 'eslint-json' ? 'eslint' : 'vitest';
  if (provenance.toolName !== toolName) throw new NormalizationError('invalid_provenance');
  const root = checkedRepositoryRoot(options.repositoryRoot, 'invalid_json');
  const changes = indexChangedLines(changedFiles);
  const document = parse(input);
  const results: NormalizedJsonResult[] = [];
  const paths = new Set<string>();
  const pathFor = (value: unknown) => {
    const path = repositoryRelativePath(text(value, 4096), 'invalid_json', root);
    if (paths.has(path)) invalid();
    paths.add(path);
    return path;
  };
  const add = (result: Omit<NormalizedJsonResult, 'change'>) => {
    if (results.length >= TOOL_JSON_MAX_RESULTS) throw new NormalizationError('size_limit');
    // Match any changed line in the reported inclusive span, without expanding it.
    const changed =
      result.startLine !== null &&
      changes
        .get(result.path)
        ?.some((range) => range.start <= result.endLine! && range.end >= result.startLine!);
    results.push(
      Object.freeze({
        ...result,
        change: changed ? 'changed_line' : matchChange(changes, result.path, result.startLine),
      }),
    );
  };
  let reportedSuccess: boolean | null = null;
  if (options.format === 'eslint-json') {
    for (const value of array(document)) {
      const file = record(value);
      const path = pathFor(file.filePath);
      let errors = 0;
      let warnings = 0;
      let fatals = 0;
      // Suppressed diagnostics are validated, then kept inert: they never become
      // results and never satisfy the active error/warning counters.
      if (file.suppressedMessages !== undefined) {
        for (const item of array(file.suppressedMessages)) {
          const message = eslintMessage(item);
          // ESLint cannot suppress fatal parse errors.
          if (message.fatal === true) invalid();
          const suppressions = array(message.suppressions, 100);
          if (!suppressions.length) invalid();
          for (const suppression of suppressions) {
            const { kind, justification } = record(suppression);
            text(kind, 512);
            text(justification, MAX_OUTPUT_TEXT, true);
          }
        }
      }
      for (const item of array(file.messages)) {
        const message = eslintMessage(item);
        if (message.severity === 2) errors++;
        else warnings++;
        if (message.fatal === true) fatals++;
        const [startLine, endLine] = location(message, true);
        const ruleId = message.ruleId === null ? null : text(message.ruleId, 512);
        add({
          ruleId,
          name: ruleId ?? 'eslint',
          message: text(message.message),
          status: message.fatal === true ? 'error' : 'diagnostic',
          severity: message.severity === 2 ? 'high' : 'medium',
          path,
          startLine,
          endLine,
        });
      }
      if (integer(file.errorCount) !== errors || integer(file.warningCount) !== warnings) invalid();
      if (file.fatalErrorCount !== undefined && integer(file.fatalErrorCount) !== fatals) invalid();
    }
  } else {
    const report = record(document);
    if (typeof report.success !== 'boolean') invalid();
    reportedSuccess = report.success;
    const counts = { passed: 0, failed: 0, skipped: 0, todo: 0 };
    let failedFiles = 0;
    for (const value of array(report.testResults)) {
      const file = record(value);
      const path = pathFor(file.name);
      if (file.status !== 'passed' && file.status !== 'failed') invalid();
      const fileMessage = text(file.message, TOOL_JSON_MAX_RAW_TEXT, true);
      const assertions = array(file.assertionResults);
      let failed = false;
      for (const item of assertions) {
        const assertion = record(item);
        const status = assertion.status === 'pending' ? 'skipped' : assertion.status;
        if (status !== 'passed' && status !== 'failed' && status !== 'skipped' && status !== 'todo')
          invalid();
        counts[status]++;
        failed ||= status === 'failed';
        const messages = array(assertion.failureMessages, 100).map((value) =>
          clip(text(value, TOOL_JSON_MAX_RAW_TEXT, true)),
        );
        const failureMessage = messages.join('\n');
        if (status !== 'failed' && status !== 'passed' && messages.length) invalid();
        const [startLine, endLine] =
          assertion.location === undefined || assertion.location === null
            ? [null, null]
            : location(record(assertion.location));
        // A supplied Vitest location always carries a source line.
        if (assertion.location !== undefined && assertion.location !== null && startLine === null)
          invalid();
        // Vitest emits an empty fullName for unnamed tests; label it, never reject.
        const name = clip(text(assertion.fullName, TOOL_JSON_MAX_RAW_TEXT, true), MAX_TEST_NAME);
        add({
          name: name.trim() ? name : 'vitest test',
          // Passed retries can retain historical errors. Validate their bounds
          // above, but do not expose them as an active failure diagnostic.
          message: status === 'failed' && failureMessage.trim() ? clip(failureMessage) : null,
          status,
          severity: status === 'failed' ? 'high' : 'info',
          path,
          startLine,
          endLine,
        });
      }
      if (file.status === 'passed' && (failed || fileMessage.trim())) invalid();
      if (file.status === 'failed') {
        failedFiles++;
        // Nested hook errors are absent from flat JSON. Preserve the failed
        // file even when neither an assertion nor the file message explains it.
        if (fileMessage.trim() || !failed) {
          add({
            name: 'vitest suite',
            message: fileMessage.trim() ? clip(fileMessage) : null,
            status: 'error',
            severity: 'high',
            path,
            startLine: null,
            endLine: null,
          });
        }
      }
    }
    const counters = [
      ['numPassedTests', counts.passed],
      ['numFailedTests', counts.failed],
      ['numPendingTests', counts.skipped],
      ['numTodoTests', counts.todo],
      ['numTotalTests', counts.passed + counts.failed + counts.skipped + counts.todo],
    ] as const;
    for (const [key, count] of counters) if (integer(report[key]) !== count) invalid();
    // Suite totals include nested suites absent from the flat report. Check their
    // internal accounting, without pretending to reconstruct the missing tree.
    const suiteTotal = integer(report.numTotalTestSuites);
    const suiteFailed = integer(report.numFailedTestSuites);
    const suitePassed = integer(report.numPassedTestSuites);
    const suitePending = integer(report.numPendingTestSuites);
    if (suiteTotal !== suiteFailed + suitePassed + suitePending) invalid();
    if (reportedSuccess && suiteFailed > 0) invalid();
    if (reportedSuccess && failedFiles) invalid();
  }
  const executed = options.origin === 'executed';
  return Object.freeze({
    format: options.format,
    origin: options.origin,
    source: executed ? (options.format === 'eslint-json' ? 'static_tool' : 'test') : 'model',
    evidenceLevel: executed
      ? options.format === 'eslint-json'
        ? 'static_tool'
        : 'test_reproduced'
      : 'model_inferred',
    tier: provenance.tier,
    tool: Object.freeze({ name: provenance.toolName, version: provenance.toolVersion }),
    reportedSuccess,
    results: Object.freeze(results),
  });
}
