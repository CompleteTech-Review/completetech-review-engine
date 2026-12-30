import { TextDecoder } from 'node:util';
import { indexChangedLines, repositoryRelativePath, type LineRange } from './changed-lines.js';

export const CHECKOV_CONFIG_EVIDENCE_VERSION = '1.0.0';
const MAX_BYTES = 4 * 1024 * 1024;
const MAX_FILES = 5000;
const MAX_CHECKS = 20_000;
const MAX_RANGES = 200_000;
const compare = (left: string, right: string) => (left < right ? -1 : left > right ? 1 : 0);

export interface CheckovInventoryFile {
  readonly path: string;
  readonly changedRanges: readonly LineRange[];
}

interface CheckovExecution {
  readonly toolName: string;
  readonly toolVersion: string;
  readonly tier: 0 | 1 | 2;
  readonly pinned: boolean;
  readonly revision: string;
}

type CoverageGapCode =
  | 'report-parse-error'
  | 'invalid-check-records'
  | 'skipped-checks'
  | 'parser-errors'
  | 'incomplete-report'
  | 'unpinned-execution';

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function validText(value: unknown, max = 512): value is string {
  if (typeof value !== 'string') return false;
  return (
    value.length > 0 &&
    value.length <= max &&
    value.trim() === value &&
    [...value].every((character) => {
      const point = character.codePointAt(0)!;
      return point >= 0x20 && point !== 0x7f;
    })
  );
}

function parse(input: Uint8Array): Record<string, unknown> {
  if (!(input instanceof Uint8Array) || input.byteLength > MAX_BYTES)
    throw new Error('invalid report bytes');
  let source: string;
  try {
    source = new TextDecoder('utf-8', { fatal: true }).decode(input);
  } catch {
    throw new Error('invalid report encoding');
  }
  let depth = 0;
  let quoted = false;
  let escaped = false;
  for (const character of source) {
    if (quoted) {
      if (escaped) escaped = false;
      else if (character === '\\') escaped = true;
      else if (character === '"') quoted = false;
    } else if (character === '"') quoted = true;
    else if (character === '{' || character === '[') {
      if (++depth > 24) throw new Error('report nesting limit');
    } else if (character === '}' || character === ']') depth--;
  }
  try {
    const parsed = record(JSON.parse(source) as unknown);
    if (!parsed) throw new Error('invalid report');
    return parsed;
  } catch {
    throw new Error('invalid report');
  }
}

/** Projects only normalized failed Checkov checks onto the caller's changed-line inventory. */
export function projectCheckovConfigEvidence(input: {
  readonly report: Uint8Array;
  readonly execution: CheckovExecution;
  readonly expectedRevision: string;
  readonly inventory: readonly CheckovInventoryFile[];
}) {
  if (
    !input ||
    !(input.report instanceof Uint8Array) ||
    !input.execution ||
    input.execution.toolName !== 'checkov' ||
    !validText(input.execution.toolVersion, 128) ||
    ![0, 1, 2].includes(input.execution.tier) ||
    typeof input.execution.pinned !== 'boolean' ||
    !validText(input.execution.revision, 256) ||
    !validText(input.expectedRevision, 256) ||
    !Array.isArray(input.inventory) ||
    input.inventory.length > MAX_FILES
  )
    throw new Error('invalid Checkov evidence input');
  if (input.execution.revision !== input.expectedRevision) throw new Error('revision mismatch');

  const seenPaths = new Set<string>();
  let rangeCount = 0;
  const changedFiles = input.inventory.map((file) => {
    if (!file || typeof file.path !== 'string' || seenPaths.has(file.path))
      throw new Error('invalid Checkov inventory');
    seenPaths.add(file.path);
    if (!Array.isArray(file.changedRanges)) throw new Error('invalid Checkov inventory');
    rangeCount += file.changedRanges.length;
    if (rangeCount > MAX_RANGES) throw new Error('invalid Checkov inventory');
    return { path: file.path, lines: file.changedRanges };
  });
  const changed = indexChangedLines(changedFiles);

  const executionGaps: { code: CoverageGapCode; count?: number }[] = input.execution.pinned
    ? []
    : [{ code: 'unpinned-execution' }];
  const gaps: { code: CoverageGapCode; count?: number }[] = [...executionGaps];
  let document: Record<string, unknown>;
  try {
    document = parse(input.report);
  } catch {
    return {
      normalizerVersion: CHECKOV_CONFIG_EVIDENCE_VERSION,
      tool: { name: input.execution.toolName, version: input.execution.toolVersion },
      evidenceLevel: 'static_tool' as const,
      observations: [],
      coverageGaps: [...gaps, { code: 'report-parse-error' as const }].sort((a, b) =>
        compare(a.code, b.code),
      ),
    };
  }

  if (document.revision !== input.expectedRevision) throw new Error('revision mismatch');
  if (
    typeof document.complete !== 'boolean' ||
    !Array.isArray(document.checks) ||
    document.checks.length > MAX_CHECKS
  )
    return {
      normalizerVersion: CHECKOV_CONFIG_EVIDENCE_VERSION,
      tool: { name: input.execution.toolName, version: input.execution.toolVersion },
      evidenceLevel: 'static_tool' as const,
      observations: [],
      coverageGaps: [...gaps, { code: 'report-parse-error' as const }].sort((a, b) =>
        compare(a.code, b.code),
      ),
    };

  if (document.complete === false) gaps.push({ code: 'incomplete-report' });
  if (Array.isArray(document.parserErrors) && document.parserErrors.length > 0)
    gaps.push({ code: 'parser-errors', count: Math.min(document.parserErrors.length, MAX_CHECKS) });
  if (!Array.isArray(document.parserErrors) && document.parserErrors !== undefined)
    gaps.push({ code: 'parser-errors', count: 1 });
  const skipped = new Set<string>();
  const invalid = new Set<number>();
  const observations = new Map<
    string,
    {
      ruleId: string;
      resource: string;
      path: string;
      startLine: number;
      endLine: number;
      correlation: 'changed' | 'unchanged' | 'uncorrelated';
      evidenceLevel: 'static_tool';
    }
  >();
  for (let index = 0; index < document.checks.length; index++) {
    const check = record(document.checks[index]);
    if (
      !check ||
      !validText(check.checkId) ||
      !validText(check.resource) ||
      !validText(check.path, 4096) ||
      !safeRepositoryPath(check.path) ||
      !Number.isSafeInteger(check.startLine) ||
      !Number.isSafeInteger(check.endLine) ||
      (check.startLine as number) < 1 ||
      (check.endLine as number) < (check.startLine as number) ||
      !['FAILED', 'PASSED', 'SKIPPED'].includes(check.status as string)
    ) {
      invalid.add(index);
      continue;
    }
    if (check.status === 'SKIPPED') {
      skipped.add(JSON.stringify([check.checkId, check.resource, check.path]));
      continue;
    }
    if (check.status !== 'FAILED' || !input.execution.pinned) continue;
    const ranges = changed.get(check.path);
    const startLine = check.startLine as number;
    const endLine = check.endLine as number;
    const observation = {
      ruleId: check.checkId,
      resource: check.resource,
      path: check.path,
      startLine,
      endLine,
      correlation:
        ranges === undefined
          ? ('uncorrelated' as const)
          : ranges.some((range) => range.start <= endLine && range.end >= startLine)
            ? ('changed' as const)
            : ('unchanged' as const),
      evidenceLevel: 'static_tool' as const,
    };
    observations.set(
      JSON.stringify([
        observation.ruleId,
        observation.resource,
        observation.path,
        observation.startLine,
        observation.endLine,
      ]),
      observation,
    );
  }
  if (invalid.size > 0) gaps.push({ code: 'invalid-check-records', count: invalid.size });
  if (skipped.size > 0) gaps.push({ code: 'skipped-checks', count: skipped.size });

  const sorted = [...observations.values()].sort(
    (a, b) =>
      compare(a.path, b.path) ||
      a.startLine - b.startLine ||
      a.endLine - b.endLine ||
      compare(a.ruleId, b.ruleId) ||
      compare(a.resource, b.resource),
  );
  gaps.sort((a, b) => compare(a.code, b.code));
  return {
    normalizerVersion: CHECKOV_CONFIG_EVIDENCE_VERSION,
    tool: { name: input.execution.toolName, version: input.execution.toolVersion },
    evidenceLevel: 'static_tool' as const,
    observations: sorted,
    coverageGaps: gaps,
  };
}

function safeRepositoryPath(path: string): boolean {
  try {
    return repositoryRelativePath(path, 'invalid_changed_lines') === path;
  } catch {
    return false;
  }
}
