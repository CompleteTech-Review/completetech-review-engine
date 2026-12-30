import type { ChangedFile } from './changed-lines.js';
import { normalizeToolJson, type NormalizedJsonResult } from './json-normalizer.js';
import { selectToolConfigSource, type ToolConfigSelectionInput } from './tool-config-source.js';
import { NormalizationError, type TrustedToolProvenance } from './sarif.js';

export interface EslintLineCorrespondence {
  readonly path: string;
  readonly beforeLine: number;
  readonly afterLine: number;
}

export interface EslintCleanCodeDeltaInput {
  /** Each selection is made from trusted snapshot identity and references. */
  readonly beforeConfiguration: ToolConfigSelectionInput;
  readonly afterConfiguration: ToolConfigSelectionInput;
  readonly before: {
    readonly report: Uint8Array;
    readonly provenance: TrustedToolProvenance;
    /** Trusted checkout root for absolute paths in this report. */
    readonly repositoryRoot?: string;
  };
  readonly after: {
    readonly report: Uint8Array;
    readonly provenance: TrustedToolProvenance;
    /** Trusted checkout root for absolute paths in this report. */
    readonly repositoryRoot?: string;
  };
  /** Head-side files whose diagnostics are in scope for this comparison. */
  readonly changedFiles: readonly ChangedFile[];
  /** Root used to make absolute ESLint report paths repository relative. */
  readonly repositoryRoot?: string;
  /** Explicit old-to-new line mapping; the module never guesses shifted lines. */
  readonly lineCorrespondence: readonly EslintLineCorrespondence[];
}

export type EslintCleanCodeDelta =
  | {
      readonly status: 'compared';
      readonly configuration: {
        readonly source: 'platform' | 'repository';
        readonly configurationRef: string;
      };
      readonly newlyObserved: readonly NormalizedJsonResult[];
      readonly existing: readonly NormalizedJsonResult[];
      readonly uncertain: readonly {
        readonly side: 'before' | 'after';
        readonly reason: string;
        readonly result?: NormalizedJsonResult;
      }[];
    }
  | { readonly status: 'unavailable'; readonly reason: string };

/** Compare caller-supplied ESLint JSON without executing tools or reading configuration. */
export function compareEslintCleanCodeDelta(
  input: EslintCleanCodeDeltaInput,
): EslintCleanCodeDelta {
  if (!input || !Array.isArray(input.changedFiles) || !Array.isArray(input.lineCorrespondence))
    throw new NormalizationError('invalid_input');
  const beforeConfiguration = selectToolConfigSource(input.beforeConfiguration);
  const afterConfiguration = selectToolConfigSource(input.afterConfiguration);
  if (beforeConfiguration.status === 'unavailable')
    return Object.freeze({ status: 'unavailable', reason: beforeConfiguration.reason });
  if (afterConfiguration.status === 'unavailable')
    return Object.freeze({ status: 'unavailable', reason: afterConfiguration.reason });
  if (
    beforeConfiguration.source !== afterConfiguration.source ||
    beforeConfiguration.configurationRef !== afterConfiguration.configurationRef
  )
    return Object.freeze({ status: 'unavailable', reason: 'configuration_mismatch' });
  if (
    input.before?.provenance?.toolName !== 'eslint' ||
    input.after?.provenance?.toolName !== 'eslint' ||
    input.before.provenance.toolVersion !== input.after.provenance.toolVersion
  )
    return Object.freeze({ status: 'unavailable', reason: 'tool_version_mismatch' });

  const correspondence = new Map<string, number>();
  const mappedAfterLines = new Set<string>();
  for (const item of input.lineCorrespondence) {
    if (
      !item ||
      typeof item.path !== 'string' ||
      !Number.isSafeInteger(item.beforeLine) ||
      item.beforeLine < 1 ||
      !Number.isSafeInteger(item.afterLine) ||
      item.afterLine < 1
    )
      throw new NormalizationError('invalid_input');
    const key = `${item.path}\0${item.beforeLine}`;
    if (correspondence.has(key)) throw new NormalizationError('invalid_input');
    correspondence.set(key, item.afterLine);
    mappedAfterLines.add(`${item.path}\0${item.afterLine}`);
  }
  const changedPaths = new Set(input.changedFiles.map(({ path }) => path));
  const normalize = (side: 'before' | 'after') => {
    try {
      const report = input[side];
      return {
        results: normalizeToolJson(
          report.report,
          report.provenance,
          side === 'after' ? input.changedFiles : [],
          {
            format: 'eslint-json',
            origin: 'caller_claimed',
            ...((report.repositoryRoot ?? input.repositoryRoot) === undefined
              ? {}
              : { repositoryRoot: report.repositoryRoot ?? input.repositoryRoot }),
          },
        ).results,
        error: null,
      };
    } catch (error) {
      return {
        results: [] as readonly NormalizedJsonResult[],
        error: error instanceof NormalizationError ? error.reason : 'invalid_input',
      };
    }
  };
  const before = normalize('before');
  const after = normalize('after');
  if (before.error)
    return Object.freeze({ status: 'unavailable', reason: `report_${before.error}` });
  if (after.error) return Object.freeze({ status: 'unavailable', reason: `report_${after.error}` });
  const uncertain: Array<{
    side: 'before' | 'after';
    reason: string;
    result?: NormalizedJsonResult;
  }> = [];
  const scopedBefore = before.results.filter((result) => changedPaths.has(result.path));
  const scopedAfter = after.results.filter((result) => changedPaths.has(result.path));
  const beforeParseErrorPaths = new Set(
    scopedBefore.filter((result) => result.status === 'error').map((result) => result.path),
  );
  const existing: NormalizedJsonResult[] = [];
  const newlyObserved: NormalizedJsonResult[] = [];
  const consumed = new Set<number>();
  for (const current of scopedAfter) {
    if (beforeParseErrorPaths.has(current.path)) {
      uncertain.push({ side: 'after', reason: 'before_parse_error', result: current });
      continue;
    }
    if (current.status === 'error' || current.startLine === null || current.ruleId === null) {
      uncertain.push({
        side: 'after',
        reason: current.status === 'error' ? 'parse_error' : 'unmapped_location',
        result: current,
      });
      continue;
    }
    const priorLine = scopedBefore.findIndex(
      (previous, index) =>
        previous.status === 'diagnostic' &&
        previous.path === current.path &&
        previous.ruleId === current.ruleId &&
        previous.startLine !== null &&
        correspondence.get(`${current.path}\0${previous.startLine}`) === current.startLine &&
        !consumed.has(index),
    );
    if (priorLine >= 0) {
      consumed.add(priorLine);
      existing.push(current);
    } else if (mappedAfterLines.has(`${current.path}\0${current.startLine}`)) {
      newlyObserved.push(current);
    } else uncertain.push({ side: 'after', reason: 'unmapped_line', result: current });
  }
  scopedBefore.forEach((previous) => {
    if (previous.status === 'error')
      uncertain.push({ side: 'before', reason: 'parse_error', result: previous });
    else if (previous.startLine === null || previous.ruleId === null)
      uncertain.push({ side: 'before', reason: 'unmapped_location', result: previous });
    else if (
      changedPaths.has(previous.path) &&
      !correspondence.has(`${previous.path}\0${previous.startLine}`)
    )
      uncertain.push({ side: 'before', reason: 'unmapped_line', result: previous });
  });
  return Object.freeze({
    status: 'compared',
    configuration: Object.freeze({
      source: beforeConfiguration.source,
      configurationRef: beforeConfiguration.configurationRef,
    }),
    newlyObserved: Object.freeze(newlyObserved),
    existing: Object.freeze(existing),
    uncertain: Object.freeze(uncertain.map((item) => Object.freeze(item))),
  });
}
