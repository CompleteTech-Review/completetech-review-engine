import { COVERAGE_MAX_BYTES, type CoverageFormat } from './coverage.js';
import {
  TOOL_JSON_MAX_BYTES,
  type JsonEvidenceOrigin,
  type ToolJsonFormat,
} from './json-normalizer.js';
import { JUNIT_MAX_BYTES } from './junit.js';
import { SARIF_MAX_BYTES } from './sarif.js';
import { EvidenceRuntimeError, type EvidenceRuntime } from './runtime.js';
import type { ChangedFile } from './changed-lines.js';

type RuntimeInput = Parameters<EvidenceRuntime['ingest']>[0];
type Selection =
  | { kind: 'sarif'; limit: number }
  | { kind: 'junit'; limit: number; changesPath: string }
  | { kind: 'coverage'; limit: number; changesPath: string; format: CoverageFormat }
  | {
      kind: 'tool-json';
      limit: number;
      changesPath: string;
      format: ToolJsonFormat;
      origin: JsonEvidenceOrigin;
    };

/** Format and provenance are selected by the operator, never inferred from report contents. */
export function selectIngest(args: readonly string[]): Selection {
  if (args.length === 0) return { kind: 'sarif', limit: SARIF_MAX_BYTES };
  const [format, changesPath, origin] = args;
  if (!changesPath) throw new EvidenceRuntimeError('invalid');
  if (format === 'junit' && args.length === 2)
    return { kind: 'junit', limit: JUNIT_MAX_BYTES, changesPath };
  if ((format === 'lcov' || format === 'cobertura-xml') && args.length === 2)
    return { kind: 'coverage', limit: COVERAGE_MAX_BYTES, changesPath, format };
  if (
    (format === 'eslint-json' || format === 'vitest-json') &&
    args.length === 3 &&
    (origin === 'caller_claimed' || origin === 'model_inferred' || origin === 'executed')
  )
    return { kind: 'tool-json', limit: TOOL_JSON_MAX_BYTES, changesPath, format, origin };
  throw new EvidenceRuntimeError('invalid');
}

export function selectedReport(
  selection: Exclude<Selection, { kind: 'sarif' }>,
  bytes: Uint8Array,
  changedFiles: readonly ChangedFile[],
): NonNullable<RuntimeInput['report']> {
  if (selection.kind === 'junit') return { kind: 'junit', bytes, changedFiles };
  if (selection.kind === 'coverage')
    return { kind: 'coverage', bytes, changedFiles, options: { format: selection.format } };
  return {
    kind: 'tool-json',
    bytes,
    changedFiles,
    options: { format: selection.format, origin: selection.origin },
  };
}
