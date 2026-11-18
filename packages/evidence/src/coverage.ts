import { TextDecoder } from 'node:util';
import {
  checkedRepositoryRoot,
  indexChangedLines,
  positiveInteger,
  repositoryRelativePath,
  toRanges,
  type ChangedFile,
  type LineRange,
} from './changed-lines.js';
import { assertProvenance, NormalizationError, type TrustedToolProvenance } from './sarif.js';
import { childElements, parseBoundedXml, type XmlElement } from './xml.js';

export const COVERAGE_MAX_BYTES = 16 * 1024 * 1024;
export const COVERAGE_MAX_FILES = 20_000;
export const COVERAGE_MAX_LINE_RECORDS = 1_000_000;
const COBERTURA_MAX_DEPTH = 16;

export type CoverageFormat = 'lcov' | 'cobertura-xml';

/** Coverage of one changed file's changed lines. */
export interface ChangedFileCoverage {
  readonly path: string;
  /** False when the report has no record for the file at all. */
  readonly reported: boolean;
  readonly covered: readonly LineRange[];
  readonly uncovered: readonly LineRange[];
  /** Changed lines the report does not instrument (comments, blank lines, or no record). */
  readonly notInstrumented: readonly LineRange[];
}

export interface NormalizedCoverage {
  readonly format: CoverageFormat;
  readonly source: 'test';
  readonly evidenceLevel: 'test_reproduced';
  readonly tier: 0 | 1 | 2;
  readonly tool: { readonly name: string; readonly version: string };
  readonly summary: {
    readonly reportedFiles: number;
    readonly changedLines: number;
    readonly changedLinesCovered: number;
    readonly changedLinesUncovered: number;
    readonly changedLinesNotInstrumented: number;
  };
  readonly files: readonly ChangedFileCoverage[];
}

export interface CoverageOptions {
  /** Chosen by the trusted caller; the report's contents never select the parser. */
  readonly format: CoverageFormat;
  /** Trusted absolute checkout root, stripped from absolute report paths. */
  readonly repositoryRoot?: string;
}

/** Per-file line hit counts, summed across duplicate records. */
type Hits = Map<string, Map<number, number>>;

class HitTable {
  readonly files: Hits = new Map();
  private records = 0;

  add(path: string, line: number, hits: number): void {
    let lines = this.files.get(path);
    if (!lines) {
      if (this.files.size >= COVERAGE_MAX_FILES) throw new NormalizationError('size_limit');
      lines = new Map();
      this.files.set(path, lines);
    }
    if (++this.records > COVERAGE_MAX_LINE_RECORDS) throw new NormalizationError('size_limit');
    lines.set(line, Math.min(Number.MAX_SAFE_INTEGER, (lines.get(line) ?? 0) + hits));
  }

  touch(path: string): void {
    if (!this.files.has(path)) {
      if (this.files.size >= COVERAGE_MAX_FILES) throw new NormalizationError('size_limit');
      this.files.set(path, new Map());
    }
  }
}

function hitCount(value: string | undefined): number {
  if (value === undefined || !/^(?:0|[1-9][0-9]{0,14})$/u.test(value))
    throw new NormalizationError('invalid_coverage');
  return Number(value);
}

const LCOV_KEYS = new Set([
  'TN',
  'SF',
  'DA',
  'LF',
  'LH',
  'FN',
  'FNDA',
  'FNF',
  'FNH',
  'FNL',
  'FNA',
  'BRDA',
  'BRF',
  'BRH',
  'VER',
]);

/** Parses line coverage from LCOV tracefiles, preserving the literal SF path. */
function parseLcov(input: Uint8Array, root: string | undefined): HitTable {
  let source: string;
  try {
    source = new TextDecoder('utf-8', { fatal: true }).decode(input);
  } catch {
    throw new NormalizationError('invalid_input');
  }
  const table = new HitTable();
  const versions = new Map<string, string>();
  const checksums = new Map<string, Map<number, string>>();
  let current: {
    path: string;
    lines: Map<number, number>;
    found?: number;
    hit?: number;
    sawVersion?: boolean;
  } | null = null;
  for (const line of source.split(/\r?\n/u)) {
    if (!line.trim() || line.startsWith('#')) continue;
    if (line === 'end_of_record') {
      if (!current) throw new NormalizationError('invalid_coverage');
      // LF/LH, when present, must agree with the DA lines, which catches truncation.
      const hit = [...current.lines.values()].filter((hits) => hits > 0).length;
      if (
        (current.found !== undefined && current.found !== current.lines.size) ||
        (current.hit !== undefined && current.hit !== hit)
      )
        throw new NormalizationError('invalid_coverage');
      table.touch(current.path);
      for (const [number, hits] of current.lines) table.add(current.path, number, hits);
      current = null;
      continue;
    }
    const separator = line.indexOf(':');
    const key = separator < 0 ? line : line.slice(0, separator);
    const value = line.slice(separator + 1);
    if (separator < 0 || !LCOV_KEYS.has(key)) throw new NormalizationError('invalid_coverage');
    if (key === 'TN') {
      if (current) throw new NormalizationError('invalid_coverage');
    } else if (key === 'SF') {
      if (current || /^[0-9]+,/u.test(value)) throw new NormalizationError('invalid_coverage');
      current = { path: repositoryRelativePath(value, 'invalid_coverage', root), lines: new Map() };
    } else if (!current) throw new NormalizationError('invalid_coverage');
    else if (key === 'VER') {
      const previous = versions.get(current.path);
      if (current.sawVersion || !value || (previous !== undefined && previous !== value))
        throw new NormalizationError('invalid_coverage');
      current.sawVersion = true;
      versions.set(current.path, value);
    } else if (key === 'DA') {
      const [number, hits, checksum, ...extra] = value.split(',');
      if (extra.length > 0) throw new NormalizationError('invalid_coverage');
      const lineNumber = positiveInteger(number, 'invalid_coverage');
      if (checksum) {
        let fileChecksums = checksums.get(current.path);
        if (!fileChecksums) {
          fileChecksums = new Map();
          checksums.set(current.path, fileChecksums);
        }
        const previous = fileChecksums.get(lineNumber);
        if (previous !== undefined && previous !== checksum)
          throw new NormalizationError('invalid_coverage');
        fileChecksums.set(lineNumber, checksum);
      }
      current.lines.set(lineNumber, (current.lines.get(lineNumber) ?? 0) + hitCount(hits));
      if (current.lines.size > COVERAGE_MAX_LINE_RECORDS)
        throw new NormalizationError('size_limit');
    } else if (key === 'LF' || key === 'LH') {
      const summary = key === 'LF' ? 'found' : 'hit';
      if (current[summary] !== undefined) throw new NormalizationError('invalid_coverage');
      current[summary] = hitCount(value);
    }
  }
  if (current || table.files.size === 0) throw new NormalizationError('invalid_coverage');
  return table;
}

/** Supported Cobertura tree; unknown elements cannot hide line evidence. */
const COBERTURA_CHILDREN: Readonly<Record<string, readonly string[]>> = {
  coverage: ['sources', 'packages'],
  sources: ['source'],
  source: [],
  packages: ['package'],
  package: ['classes'],
  classes: ['class'],
  class: ['methods', 'lines'],
  methods: ['method'],
  method: ['lines'],
  lines: ['line'],
  line: ['conditions'],
  conditions: ['condition'],
  condition: [],
};
const COBERTURA_SINGLETONS = new Set([
  'sources',
  'packages',
  'classes',
  'methods',
  'lines',
  'conditions',
]);

function validateCoberturaStructure(element: XmlElement): void {
  const allowed = COBERTURA_CHILDREN[element.name];
  if (!allowed || (element.name !== 'source' && element.hasNonWhitespaceText))
    throw new NormalizationError('invalid_coverage');
  const seen = new Set<string>();
  for (const child of element.children) {
    if (
      !allowed.includes(child.name) ||
      (COBERTURA_SINGLETONS.has(child.name) && seen.has(child.name))
    )
      throw new NormalizationError('invalid_coverage');
    seen.add(child.name);
    validateCoberturaStructure(child);
  }
  // Method records do not contribute hits, but must still be valid line records.
  if (element.name === 'line') {
    positiveInteger(element.attributes.get('number'), 'invalid_coverage');
    hitCount(element.attributes.get('hits'));
  }
}

function lineTotals(files: Hits): { valid: number; covered: number } {
  let valid = 0;
  let covered = 0;
  for (const lines of files.values())
    for (const hits of lines.values()) {
      valid++;
      if (hits > 0) covered++;
    }
  return { valid, covered };
}

/** Verify exact counters and bounded decimal rates against deduplicated evidence. */
function validateCoberturaTotals(element: XmlElement, files: Hits): void {
  const { valid, covered } = lineTotals(files);
  if (element.name === 'coverage') {
    for (const [attribute, expected] of [
      ['lines-valid', valid],
      ['lines-covered', covered],
    ] as const) {
      const value = element.attributes.get(attribute);
      if (value !== undefined && hitCount(value) !== expected)
        throw new NormalizationError('invalid_coverage');
    }
  }
  const rate = element.attributes.get('line-rate');
  if (rate === undefined) return;
  // Accept 0..1 with up to 15 fractional digits, not exponents or whitespace.
  if (!/^(?:0(?:\.[0-9]{1,15})?|1(?:\.0{1,15})?)$/u.test(rate))
    throw new NormalizationError('invalid_coverage');
  const scale = 10n ** BigInt(rate.split('.')[1]?.length ?? 0);
  const declared = BigInt(rate.replace('.', ''));
  // Endpoint rates are exact assertions, including the empty-report rate of zero.
  if (declared === 0n || declared === scale || valid === 0) {
    if (
      (declared === 0n && covered === 0) ||
      (declared === scale && valid > 0 && covered === valid)
    )
      return;
    throw new NormalizationError('invalid_coverage');
  }
  // Less than one last-place decimal unit permits rounding and truncation.
  // Integer arithmetic avoids floating-point tolerance accidentally accepting a
  // discrepancy of exactly one unit (e.g. 0.4 versus 1/2).
  const difference = declared * BigInt(valid) - BigInt(covered) * scale;
  if ((difference < 0n ? -difference : difference) >= BigInt(valid))
    throw new NormalizationError('invalid_coverage');
}

/**
 * Parses the bounded Cobertura class/lines/line subset. Source paths are inert;
 * valid method records repeat class line numbers and never contribute hits.
 */
function parseCobertura(input: Uint8Array, root: string | undefined): HitTable {
  const document = parseBoundedXml(input, {
    maxBytes: COVERAGE_MAX_BYTES,
    maxDepth: COBERTURA_MAX_DEPTH,
    maxElements: COVERAGE_MAX_LINE_RECORDS + COVERAGE_MAX_FILES * 4,
  });
  if (document.name !== 'coverage') throw new NormalizationError('unsupported_format');
  validateCoberturaStructure(document);
  const table = new HitTable();
  for (const packages of childElements(document, 'packages'))
    for (const pkg of childElements(packages, 'package')) {
      const packageTable = new HitTable();
      for (const classes of childElements(pkg, 'classes'))
        for (const entry of childElements(classes, 'class')) {
          const filename = entry.attributes.get('filename');
          if (filename === undefined) throw new NormalizationError('invalid_coverage');
          const path = repositoryRelativePath(filename, 'invalid_coverage', root);
          const classTable = new HitTable();
          table.touch(path);
          for (const lines of childElements(entry, 'lines'))
            for (const line of childElements(lines, 'line')) {
              const number = positiveInteger(line.attributes.get('number'), 'invalid_coverage');
              const hits = hitCount(line.attributes.get('hits'));
              table.add(path, number, hits);
              packageTable.add(path, number, hits);
              classTable.add(path, number, hits);
            }
          for (const methods of childElements(entry, 'methods'))
            for (const method of childElements(methods, 'method'))
              for (const lines of childElements(method, 'lines'))
                for (const line of childElements(lines, 'line')) {
                  const number = positiveInteger(line.attributes.get('number'), 'invalid_coverage');
                  if (!classTable.files.get(path)?.has(number))
                    throw new NormalizationError('invalid_coverage');
                }
          validateCoberturaTotals(entry, classTable.files);
        }
      validateCoberturaTotals(pkg, packageTable.files);
    }
  if (table.files.size === 0) throw new NormalizationError('invalid_coverage');
  validateCoberturaTotals(document, table.files);
  return table;
}

/**
 * Normalizes an lcov or Cobertura report and classifies each of the pull request's
 * changed lines as covered, uncovered or not instrumented. Lines outside the change
 * are summarized by file count only. The caller supplies trusted execution provenance.
 */
export function normalizeCoverage(
  input: Uint8Array,
  provenance: TrustedToolProvenance,
  changedFiles: readonly ChangedFile[],
  options: CoverageOptions,
): NormalizedCoverage {
  assertProvenance(provenance);
  if (!options || (options.format !== 'lcov' && options.format !== 'cobertura-xml'))
    throw new NormalizationError('unsupported_format');
  const root = checkedRepositoryRoot(options.repositoryRoot, 'invalid_coverage');
  const changes = indexChangedLines(changedFiles);
  if (!(input instanceof Uint8Array)) throw new NormalizationError('invalid_input');
  if (input.byteLength > COVERAGE_MAX_BYTES) throw new NormalizationError('size_limit');
  const table = options.format === 'lcov' ? parseLcov(input, root) : parseCobertura(input, root);

  const files: ChangedFileCoverage[] = [];
  const totals = { changed: 0, covered: 0, uncovered: 0, notInstrumented: 0 };
  for (const [path, ranges] of [...changes].sort(([left], [right]) =>
    left < right ? -1 : left > right ? 1 : 0,
  )) {
    const hits = table.files.get(path);
    const covered: number[] = [];
    const uncovered: number[] = [];
    const notInstrumented: number[] = [];
    for (const range of ranges)
      for (let line = range.start; line <= range.end; line++) {
        const count = hits?.get(line);
        if (count === undefined) notInstrumented.push(line);
        else if (count > 0) covered.push(line);
        else uncovered.push(line);
      }
    totals.changed += covered.length + uncovered.length + notInstrumented.length;
    totals.covered += covered.length;
    totals.uncovered += uncovered.length;
    totals.notInstrumented += notInstrumented.length;
    files.push(
      Object.freeze({
        path,
        reported: hits !== undefined,
        covered: toRanges(covered),
        uncovered: toRanges(uncovered),
        notInstrumented: toRanges(notInstrumented),
      }),
    );
  }
  return Object.freeze({
    format: options.format,
    source: 'test',
    evidenceLevel: 'test_reproduced',
    tier: provenance.tier,
    tool: Object.freeze({ name: provenance.toolName, version: provenance.toolVersion }),
    summary: Object.freeze({
      reportedFiles: table.files.size,
      changedLines: totals.changed,
      changedLinesCovered: totals.covered,
      changedLinesUncovered: totals.uncovered,
      changedLinesNotInstrumented: totals.notInstrumented,
    }),
    files: Object.freeze(files),
  });
}
