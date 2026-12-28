import type { ChangedFile } from './changed-lines.js';
import {
  normalizeToolJson,
  TOOL_JSON_MAX_RESULTS,
  type JsonEvidenceOrigin,
  type NormalizedJsonResult,
  type NormalizedToolJson,
} from './json-normalizer.js';
import { NormalizationError, unsafeCharacters, type TrustedToolProvenance } from './sarif.js';

export interface FrameworkLintOptions {
  /** Caller-controlled configuration, independent of report content. */
  readonly ruleIds: readonly string[];
  /** Attested by the execution boundary, never by the report author. */
  readonly origin: JsonEvidenceOrigin;
  readonly repositoryRoot?: string;
}

export interface FrameworkLintEvidence extends Omit<NormalizedToolJson, 'results'> {
  readonly diagnostics: readonly NormalizedJsonResult[];
  readonly parseErrors: readonly NormalizedJsonResult[];
}

/** Project an ESLint report without authenticating its origin or making a finding decision. */
export function projectFrameworkLintEvidence(
  input: Uint8Array,
  provenance: TrustedToolProvenance,
  changedFiles: readonly ChangedFile[],
  options: FrameworkLintOptions,
): FrameworkLintEvidence {
  if (!provenance || provenance.tier !== 0) throw new NormalizationError('invalid_provenance');
  if (!options || !Array.isArray(options.ruleIds)) throw new NormalizationError('invalid_input');
  const ids = options.ruleIds;
  const count = ids.length;
  if (count > TOOL_JSON_MAX_RESULTS) throw new NormalizationError('size_limit');
  if (count === 0) throw new NormalizationError('invalid_input');
  const selected = new Set<string>();
  for (let i = 0; i < count; i++) {
    if (!Object.hasOwn(ids, i)) throw new NormalizationError('invalid_input');
    const id = ids[i];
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
  const normalized = normalizeToolJson(input, provenance, changedFiles, {
    format: 'eslint-json',
    origin: options.origin,
    ...(options.repositoryRoot === undefined ? {} : { repositoryRoot: options.repositoryRoot }),
  });
  const { results, ...metadata } = normalized;
  return Object.freeze({
    ...metadata,
    diagnostics: Object.freeze(
      results.filter(
        ({ status, ruleId }) =>
          status === 'diagnostic' && typeof ruleId === 'string' && selected.has(ruleId),
      ),
    ),
    parseErrors: Object.freeze(results.filter((result) => result.status === 'error')),
  });
}
