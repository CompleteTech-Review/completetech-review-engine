import type { ChangedFile, ChangeMatch } from './changed-lines.js';
import { normalizeToolJson, type NormalizedJsonResult } from './json-normalizer.js';
import { NormalizationError, unsafeCharacters, type TrustedToolProvenance } from './sarif.js';

export const ESLINT_UNUSED_DISABLE_EVIDENCE_VERSION = '1.0.0';

const MAX_RULE_ID_LENGTH = 512;

export type EslintDisableDirectiveKind =
  'eslint-disable' | 'eslint-disable-line' | 'eslint-disable-next-line';

export type EslintUnusedDisableOutsideReason =
  'unchanged_line' | 'unchanged_file' | 'unmapped_location';

export interface EslintUnusedDisableEvidenceInput {
  /** Caller-verified ESLint JSON report bytes. Never executed or loaded as code. */
  readonly report: Uint8Array;
  /** Trusted provenance attested by the caller boundary. */
  readonly provenance: TrustedToolProvenance;
  /** Head-side changed files and inclusive changed line ranges. */
  readonly changedFiles: readonly ChangedFile[];
  /** Optional trusted checkout root used to normalize absolute report paths. */
  readonly repositoryRoot?: string;
}

export interface EslintUnusedDisableDiagnostic {
  readonly kind: 'unused_disable_directive';
  readonly directive: EslintDisableDirectiveKind;
  readonly ruleIds: readonly string[];
  readonly message: string;
  readonly severity: 'high' | 'medium';
  readonly path: string;
  readonly startLine: number;
  readonly endLine: number;
  readonly change: 'changed_line';
  readonly evidenceLevel: 'static_tool';
  readonly source: 'static_tool';
  readonly tier: 0 | 1 | 2;
  readonly tool: { readonly name: 'eslint'; readonly version: string };
}

export interface EslintUnusedDisableOutsidePatch {
  readonly kind: 'unused_disable_directive';
  readonly directive: EslintDisableDirectiveKind;
  readonly ruleIds: readonly string[];
  readonly message: string;
  readonly severity: 'high' | 'medium';
  readonly path: string;
  readonly startLine: number | null;
  readonly endLine: number | null;
  readonly change: ChangeMatch;
  readonly reason: EslintUnusedDisableOutsideReason;
  readonly evidenceLevel: 'static_tool';
  readonly source: 'static_tool';
  readonly tier: 0 | 1 | 2;
  readonly tool: { readonly name: 'eslint'; readonly version: string };
}

export interface EslintUnusedDisableEvidence {
  readonly validatorVersion: typeof ESLINT_UNUSED_DISABLE_EVIDENCE_VERSION;
  readonly format: 'eslint-json';
  readonly source: 'static_tool';
  readonly evidenceLevel: 'static_tool';
  readonly tier: 0 | 1 | 2;
  readonly tool: { readonly name: 'eslint'; readonly version: string };
  readonly unusedDisableDirectives: readonly EslintUnusedDisableDiagnostic[];
  readonly outsidePatch: readonly EslintUnusedDisableOutsidePatch[];
  readonly ruleViolations: readonly NormalizedJsonResult[];
  readonly parseErrors: readonly NormalizedJsonResult[];
  readonly unclassified: readonly NormalizedJsonResult[];
  readonly summary: {
    readonly unusedDisableDirectives: number;
    readonly outsidePatch: number;
    readonly ruleViolations: number;
    readonly parseErrors: number;
    readonly unclassified: number;
    readonly duplicatesRemoved: number;
  };
}

interface ParsedUnusedDirective {
  readonly directive: EslintDisableDirectiveKind;
  readonly ruleIds: readonly string[];
}

const UNUSED_DIRECTIVE_PATTERN =
  /^Unused (eslint-disable(?:-next-line|-line)?) directive \(no problems were reported(?: from (.+))?\)\.$/;

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function validRuleId(value: string): boolean {
  return (
    value.length > 0 &&
    value.length <= MAX_RULE_ID_LENGTH &&
    value.trim() === value &&
    !unsafeCharacters(value)
  );
}

/**
 * Parses single-quoted ESLint rule names in comma/or lists, e.g.:
 * - `'no-console'`
 * - `'no-console' or 'no-alert'`
 * - `'a', 'b' or 'c'`
 * - `'a', 'b', or 'c'`
 */
function parseRuleList(raw: string): readonly string[] | null {
  const tokens: string[] = [];
  let cursor = 0;
  while (cursor < raw.length) {
    if (raw[cursor] !== "'") return null;
    const endQuote = raw.indexOf("'", cursor + 1);
    if (endQuote === -1) return null;
    const name = raw.slice(cursor + 1, endQuote);
    if (!validRuleId(name)) return null;
    tokens.push(name);
    cursor = endQuote + 1;
    if (cursor === raw.length) break;
    if (raw.startsWith(', or ', cursor)) {
      cursor += 5;
      if (cursor >= raw.length) return null;
      // Only allowed immediately before the final rule name.
      const nextEnd = raw.indexOf("'", cursor + 1);
      if (raw[cursor] !== "'" || nextEnd !== raw.length - 1) return null;
    } else if (raw.startsWith(' or ', cursor)) {
      cursor += 4;
      if (cursor >= raw.length) return null;
      const nextEnd = raw.indexOf("'", cursor + 1);
      if (raw[cursor] !== "'" || nextEnd !== raw.length - 1) return null;
    } else if (raw.startsWith(', ', cursor)) {
      cursor += 2;
      if (cursor >= raw.length) return null;
    } else {
      return null;
    }
  }
  if (tokens.length === 0) return null;
  const unique = [...new Set(tokens)].sort(compareText);
  return Object.freeze(unique);
}

function parseUnusedDirective(message: string | null): ParsedUnusedDirective | null {
  if (message === null) return null;
  const match = UNUSED_DIRECTIVE_PATTERN.exec(message);
  if (!match) return null;
  const directive = match[1] as EslintDisableDirectiveKind;
  const rawRules = match[2];
  if (rawRules === undefined) return { directive, ruleIds: Object.freeze([]) };
  const ruleIds = parseRuleList(rawRules);
  if (ruleIds === null) return null;
  return { directive, ruleIds };
}

function compareByLocation(
  left: {
    readonly path: string;
    readonly startLine: number | null;
    readonly endLine: number | null;
  },
  right: {
    readonly path: string;
    readonly startLine: number | null;
    readonly endLine: number | null;
  },
): number {
  return (
    compareText(left.path, right.path) ||
    (left.startLine ?? 0) - (right.startLine ?? 0) ||
    (left.endLine ?? 0) - (right.endLine ?? 0)
  );
}

function outsideReason(result: NormalizedJsonResult): EslintUnusedDisableOutsideReason {
  if (result.startLine === null || result.endLine === null) return 'unmapped_location';
  if (result.change === 'unchanged_file') return 'unchanged_file';
  if (result.change === 'changed_file') return 'unchanged_line';
  return 'unmapped_location';
}

/**
 * Offline normalizer for caller-verified ESLint JSON unused disable directives.
 * Classifies explicit unused disable directive diagnostics separately from rule
 * violations, fatal parser errors, and arbitrary null-rule messages. Does not
 * execute JavaScript, apply suggested fixes, or load repository configuration.
 */
export function normalizeEslintUnusedDisableEvidence(
  input: EslintUnusedDisableEvidenceInput,
): EslintUnusedDisableEvidence {
  if (!input || typeof input !== 'object') throw new NormalizationError('invalid_input');

  const normalized = normalizeToolJson(input.report, input.provenance, input.changedFiles, {
    format: 'eslint-json',
    origin: 'executed',
    ...(input.repositoryRoot === undefined ? {} : { repositoryRoot: input.repositoryRoot }),
  });

  const tool = Object.freeze({ name: 'eslint' as const, version: normalized.tool.version });
  const unusedDisableDirectives: EslintUnusedDisableDiagnostic[] = [];
  const outsidePatch: EslintUnusedDisableOutsidePatch[] = [];
  const ruleViolations: NormalizedJsonResult[] = [];
  const parseErrors: NormalizedJsonResult[] = [];
  const unclassified: NormalizedJsonResult[] = [];

  const seenActive = new Set<string>();
  const seenOutside = new Set<string>();
  let duplicatesRemoved = 0;

  for (const result of normalized.results) {
    if (result.status === 'error') {
      parseErrors.push(result);
      continue;
    }
    if (result.ruleId !== null && result.ruleId !== undefined) {
      ruleViolations.push(result);
      continue;
    }
    const parsed = parseUnusedDirective(result.message);
    if (!parsed) {
      unclassified.push(result);
      continue;
    }

    const severity: 'high' | 'medium' = result.severity === 'high' ? 'high' : 'medium';
    const dedupeKey = JSON.stringify([
      result.path,
      result.startLine,
      result.endLine,
      parsed.directive,
      parsed.ruleIds,
      severity,
    ]);

    if (result.change === 'changed_line' && result.startLine !== null && result.endLine !== null) {
      if (seenActive.has(dedupeKey)) {
        duplicatesRemoved++;
        continue;
      }
      seenActive.add(dedupeKey);
      unusedDisableDirectives.push(
        Object.freeze({
          kind: 'unused_disable_directive',
          directive: parsed.directive,
          ruleIds: parsed.ruleIds,
          message: result.message!,
          severity,
          path: result.path,
          startLine: result.startLine,
          endLine: result.endLine,
          change: 'changed_line',
          evidenceLevel: 'static_tool',
          source: 'static_tool',
          tier: normalized.tier,
          tool,
        }),
      );
    } else {
      if (seenOutside.has(dedupeKey)) {
        duplicatesRemoved++;
        continue;
      }
      seenOutside.add(dedupeKey);
      outsidePatch.push(
        Object.freeze({
          kind: 'unused_disable_directive',
          directive: parsed.directive,
          ruleIds: parsed.ruleIds,
          message: result.message!,
          severity,
          path: result.path,
          startLine: result.startLine,
          endLine: result.endLine,
          change: result.change,
          reason: outsideReason(result),
          evidenceLevel: 'static_tool',
          source: 'static_tool',
          tier: normalized.tier,
          tool,
        }),
      );
    }
  }

  unusedDisableDirectives.sort(
    (left, right) =>
      compareByLocation(left, right) ||
      compareText(left.directive, right.directive) ||
      compareText(left.ruleIds.join(','), right.ruleIds.join(',')) ||
      compareText(left.severity, right.severity),
  );
  outsidePatch.sort(
    (left, right) =>
      compareByLocation(left, right) ||
      compareText(left.directive, right.directive) ||
      compareText(left.ruleIds.join(','), right.ruleIds.join(',')) ||
      compareText(left.severity, right.severity),
  );
  ruleViolations.sort(
    (left, right) =>
      compareByLocation(left, right) || compareText(left.ruleId ?? '', right.ruleId ?? ''),
  );
  parseErrors.sort(compareByLocation);
  unclassified.sort(compareByLocation);

  return Object.freeze({
    validatorVersion: ESLINT_UNUSED_DISABLE_EVIDENCE_VERSION,
    format: 'eslint-json',
    source: 'static_tool',
    evidenceLevel: 'static_tool',
    tier: normalized.tier,
    tool,
    unusedDisableDirectives: Object.freeze(unusedDisableDirectives),
    outsidePatch: Object.freeze(outsidePatch),
    ruleViolations: Object.freeze(ruleViolations),
    parseErrors: Object.freeze(parseErrors),
    unclassified: Object.freeze(unclassified),
    summary: Object.freeze({
      unusedDisableDirectives: unusedDisableDirectives.length,
      outsidePatch: outsidePatch.length,
      ruleViolations: ruleViolations.length,
      parseErrors: parseErrors.length,
      unclassified: unclassified.length,
      duplicatesRemoved,
    }),
  });
}
