import { TextDecoder } from 'node:util';

export const SARIF_MAX_BYTES = 4 * 1024 * 1024;
export const SARIF_MAX_DEPTH = 24;
export const SARIF_MAX_RESULTS = 2000;

/** Supplied by the trusted tool-execution boundary, never by upload claims. */
export interface TrustedToolProvenance {
  readonly toolName: string;
  readonly toolVersion: string;
  readonly tier: 0 | 1 | 2;
}

export interface NormalizedSarifResult {
  readonly ruleId: string;
  readonly message: string;
  readonly severity: 'high' | 'medium' | 'low' | 'info';
  readonly path: string;
  readonly startLine: number;
  readonly endLine: number;
}

export interface NormalizedSarif {
  readonly format: 'sarif-2.1.0';
  readonly source: 'static_tool';
  readonly evidenceLevel: 'static_tool';
  readonly tier: 0 | 1 | 2;
  readonly tool: { readonly name: string; readonly version: string };
  readonly results: readonly NormalizedSarifResult[];
}

export class NormalizationError extends Error {
  constructor(
    readonly reason:
      | 'invalid_input'
      | 'size_limit'
      | 'depth_limit'
      | 'invalid_provenance'
      | 'unsupported_format'
      | 'invalid_sarif'
      | 'invalid_junit'
      | 'invalid_coverage'
      | 'invalid_json'
      | 'invalid_changed_lines',
  ) {
    super(`Evidence normalization ${reason}`);
    this.name = 'NormalizationError';
  }
}

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new NormalizationError('invalid_sarif');
  return value as Record<string, unknown>;
}

function text(value: unknown, maximum: number): string {
  if (typeof value !== 'string' || value.trim().length === 0 || value.length > maximum)
    throw new NormalizationError('invalid_sarif');
  return value;
}

/** True for control characters and lone surrogates, which never belong in names or paths. */
export function unsafeCharacters(value: string): boolean {
  for (const character of value) {
    const point = character.codePointAt(0)!;
    if (point < 0x20 || point === 0x7f || (point >= 0xd800 && point <= 0xdfff)) return true;
  }
  return false;
}

/** Check nesting before allocating the parsed graph; JSON.parse checks grammar. */
function boundedJson(input: Uint8Array): unknown {
  if (!(input instanceof Uint8Array)) throw new NormalizationError('invalid_input');
  if (input.byteLength > SARIF_MAX_BYTES) throw new NormalizationError('size_limit');
  let source: string;
  try {
    source = new TextDecoder('utf-8', { fatal: true }).decode(input);
  } catch {
    throw new NormalizationError('invalid_input');
  }
  let quoted = false;
  let escaped = false;
  let depth = 0;
  for (const character of source) {
    if (quoted) {
      if (escaped) escaped = false;
      else if (character === '\\') escaped = true;
      else if (character === '"') quoted = false;
    } else if (character === '"') quoted = true;
    else if (character === '{' || character === '[') {
      if (++depth > SARIF_MAX_DEPTH) throw new NormalizationError('depth_limit');
    } else if (character === '}' || character === ']') depth--;
  }
  try {
    return JSON.parse(source) as unknown;
  } catch {
    throw new NormalizationError('invalid_input');
  }
}

function repositoryPath(value: unknown): string {
  const uri = text(value, 4096);
  let path: string;
  try {
    path = decodeURIComponent(uri);
  } catch {
    throw new NormalizationError('invalid_sarif');
  }
  // A relative URI is a repository path here, never an external fetch target.
  if (
    path.startsWith('/') ||
    /[\\:%?#]/u.test(path) ||
    unsafeCharacters(path) ||
    path.split('/').some((part) => part === '' || part === '.' || part === '..')
  )
    throw new NormalizationError('invalid_sarif');
  return path;
}

function severity(value: unknown): NormalizedSarifResult['severity'] {
  switch (value) {
    case 'error':
      return 'high';
    case 'warning':
      return 'medium';
    case 'note':
      return 'low';
    case 'none':
      return 'info';
    default:
      throw new NormalizationError('invalid_sarif');
  }
}

function positiveLine(value: unknown): number {
  if (!Number.isSafeInteger(value) || (value as number) < 1)
    throw new NormalizationError('invalid_sarif');
  return value as number;
}

/** Validates the trusted provenance every normalizer copies into its record. */
export function assertProvenance(provenance: TrustedToolProvenance): void {
  if (
    !provenance ||
    ![0, 1, 2].includes(provenance.tier) ||
    typeof provenance.toolName !== 'string' ||
    typeof provenance.toolVersion !== 'string' ||
    provenance.toolName.length > 128 ||
    provenance.toolVersion.length > 128 ||
    unsafeCharacters(provenance.toolName) ||
    unsafeCharacters(provenance.toolVersion) ||
    !provenance.toolName.trim() ||
    !provenance.toolVersion.trim()
  )
    throw new NormalizationError('invalid_provenance');
}

/**
 * Accepts location-bearing fail results with literal messages and explicit levels.
 * It deliberately rejects other SARIF representations instead of losing semantics.
 * Normalization does not establish that a tool ran; the caller verifies provenance.
 */
export function normalizeSarif(
  input: Uint8Array,
  provenance: TrustedToolProvenance,
): NormalizedSarif {
  assertProvenance(provenance);
  const document = record(boundedJson(input));
  if (document.version !== '2.1.0') throw new NormalizationError('unsupported_format');
  if (!Array.isArray(document.runs) || document.runs.length < 1 || document.runs.length > 10)
    throw new NormalizationError('invalid_sarif');
  const results: NormalizedSarifResult[] = [];
  for (const value of document.runs) {
    const run = record(value);
    const driver = record(record(run.tool).driver);
    if (driver.name !== provenance.toolName || driver.version !== provenance.toolVersion)
      throw new NormalizationError('invalid_provenance');
    if (!Array.isArray(run.results) || results.length + run.results.length > SARIF_MAX_RESULTS)
      throw new NormalizationError('invalid_sarif');
    for (const value of run.results) {
      const result = record(value);
      if (
        (result.kind !== undefined && result.kind !== 'fail') ||
        (result.suppressions !== undefined &&
          (!Array.isArray(result.suppressions) || result.suppressions.length > 0)) ||
        !Array.isArray(result.locations) ||
        result.locations.length !== 1
      )
        throw new NormalizationError('invalid_sarif');
      const location = record(record(result.locations[0]).physicalLocation);
      const artifact = record(location.artifactLocation);
      // Resolving arbitrary base IDs or artifact indices needs a separate contract.
      if (artifact.uriBaseId !== undefined || artifact.index !== undefined)
        throw new NormalizationError('invalid_sarif');
      const region = record(location.region);
      const startLine = positiveLine(region.startLine);
      const endLine = positiveLine(region.endLine === undefined ? startLine : region.endLine);
      if (endLine < startLine) throw new NormalizationError('invalid_sarif');
      results.push(
        Object.freeze({
          ruleId: text(result.ruleId, 512),
          message: text(record(result.message).text, 20_000),
          severity: severity(result.level),
          path: repositoryPath(artifact.uri),
          startLine,
          endLine,
        }),
      );
    }
  }
  return Object.freeze({
    format: 'sarif-2.1.0',
    source: 'static_tool',
    evidenceLevel: 'static_tool',
    tier: provenance.tier,
    tool: Object.freeze({ name: provenance.toolName, version: provenance.toolVersion }),
    results: Object.freeze(results),
  });
}
