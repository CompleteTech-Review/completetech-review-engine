import {
  checkedRepositoryRoot,
  indexChangedLines,
  matchChange,
  positiveInteger,
  repositoryRelativePath,
  type ChangeMatch,
  type ChangedFile,
} from './changed-lines.js';
import { assertProvenance, NormalizationError, type TrustedToolProvenance } from './sarif.js';
import { childElements, parseBoundedXml, type XmlElement } from './xml.js';

export const JUNIT_MAX_BYTES = 8 * 1024 * 1024;
export const JUNIT_MAX_DEPTH = 32;
export const JUNIT_MAX_ELEMENTS = 200_000;
export const JUNIT_MAX_TEST_CASES = 20_000;

export type TestStatus = 'passed' | 'failed' | 'error' | 'skipped';

export interface NormalizedTestCase {
  readonly name: string;
  readonly classname: string | null;
  readonly status: TestStatus;
  readonly path: string | null;
  readonly line: number | null;
  /** The failure, error or skip message, bounded; null for passing tests. */
  readonly message: string | null;
  readonly change: ChangeMatch;
}

export interface NormalizedJunit {
  readonly format: 'junit-xml';
  readonly source: 'test';
  readonly evidenceLevel: 'test_reproduced';
  readonly tier: 0 | 1 | 2;
  readonly tool: { readonly name: string; readonly version: string };
  readonly summary: Readonly<Record<TestStatus | 'tests' | 'failingOnChangedLines', number>>;
  readonly testCases: readonly NormalizedTestCase[];
}

export interface JunitOptions {
  /** Trusted absolute checkout root, stripped from absolute `file` attributes. */
  readonly repositoryRoot?: string;
}

const MESSAGE_MAX = 2000;

const CONTAINERS = new Set(['testsuites', 'testsuite', 'testcase']);
const OUTCOMES = new Set(['error', 'failure', 'skipped']);
const METADATA = new Set(['properties', 'system-out', 'system-err']);
type Counts = Record<TestStatus | 'tests', number>;
const COUNTERS = [
  ['tests', 'tests'],
  ['failures', 'failed'],
  ['errors', 'error'],
  ['skipped', 'skipped'],
] as const;

/** Validate known result nodes in context, including inside ignored metadata. */
function validateStructure(element: XmlElement, parent?: string): void {
  const valid =
    element.name === 'testsuites'
      ? parent === undefined
      : element.name === 'testsuite'
        ? parent === undefined || parent === 'testsuites' || parent === 'testsuite'
        : element.name === 'testcase'
          ? parent === 'testsuite'
          : OUTCOMES.has(element.name)
            ? parent === 'testcase'
            : parent === undefined || !CONTAINERS.has(parent) || METADATA.has(element.name);
  if (!valid) throw new NormalizationError('invalid_junit');
  for (const child of element.children) validateStructure(child, element.name);
}

/** Supplied counters account for the container's entire descendant-suite subtree. */
function validateCounters(element: XmlElement, counts: Counts): void {
  for (const [attribute, key] of COUNTERS) {
    const value = element.attributes.get(attribute);
    if (
      value !== undefined &&
      (!/^(?:0|[1-9][0-9]{0,8})$/u.test(value) || Number(value) !== counts[key])
    )
      throw new NormalizationError('invalid_junit');
  }
}

function name(value: string | undefined, maximum: number): string {
  if (value === undefined || !value.trim() || value.length > maximum)
    throw new NormalizationError('invalid_junit');
  return value;
}

function outcome(testCase: XmlElement): { status: TestStatus; message: string | null } {
  const ranked: ReadonlyArray<[string, TestStatus]> = [
    ['error', 'error'],
    ['failure', 'failed'],
    ['skipped', 'skipped'],
  ];
  for (const [element, status] of ranked) {
    const found = childElements(testCase, element)[0];
    if (found) {
      const message = (found.attributes.get('message') ?? found.text).trim();
      return { status, message: message ? message.slice(0, MESSAGE_MAX) : null };
    }
  }
  return { status: 'passed', message: null };
}

/**
 * Normalizes a JUnit XML report (a `testsuites` root or a single `testsuite`) and
 * maps every test case onto the pull request's changed lines through its `file` and
 * `line` attributes. A test case without a file stays `unmapped`; locations are never
 * inferred from class names. Normalization does not prove the tests ran: the caller
 * supplies trusted execution provenance.
 */
export function normalizeJunit(
  input: Uint8Array,
  provenance: TrustedToolProvenance,
  changedFiles: readonly ChangedFile[],
  options: JunitOptions = {},
): NormalizedJunit {
  assertProvenance(provenance);
  const root = checkedRepositoryRoot(options.repositoryRoot, 'invalid_junit');
  const changes = indexChangedLines(changedFiles);
  const document = parseBoundedXml(input, {
    maxBytes: JUNIT_MAX_BYTES,
    maxDepth: JUNIT_MAX_DEPTH,
    maxElements: JUNIT_MAX_ELEMENTS,
  });
  if (document.name !== 'testsuites' && document.name !== 'testsuite')
    throw new NormalizationError('unsupported_format');

  validateStructure(document);
  const testCases: NormalizedTestCase[] = [];
  const visit = (suite: XmlElement, inheritedFile: string | undefined): Counts => {
    const counts: Counts = { tests: 0, passed: 0, failed: 0, error: 0, skipped: 0 };
    const suiteFile =
      suite.name === 'testsuite' ? (suite.attributes.get('file') ?? inheritedFile) : undefined;
    for (const child of suite.children) {
      if (child.name === 'testsuite') {
        const nested = visit(child, suiteFile);
        for (const key of ['tests', 'passed', 'failed', 'error', 'skipped'] as const)
          counts[key] += nested[key];
      } else if (child.name === 'testcase') {
        if (testCases.length >= JUNIT_MAX_TEST_CASES) throw new NormalizationError('size_limit');
        const file = child.attributes.get('file') ?? suiteFile;
        const path =
          file === undefined ? null : repositoryRelativePath(file, 'invalid_junit', root);
        const rawLine = child.attributes.get('line');
        const line = rawLine === undefined ? null : positiveInteger(rawLine, 'invalid_junit');
        const classname = child.attributes.get('classname');
        const { status, message } = outcome(child);
        counts.tests += 1;
        counts[status] += 1;
        testCases.push(
          Object.freeze({
            name: name(child.attributes.get('name'), 1024),
            classname: classname === undefined ? null : name(classname, 1024),
            status,
            path,
            line: path === null ? null : line,
            message,
            change: matchChange(changes, path, line),
          }),
        );
      }
    }
    validateCounters(suite, counts);
    return counts;
  };
  const counts = visit(document, undefined);
  if (testCases.length === 0) throw new NormalizationError('invalid_junit');

  return Object.freeze({
    format: 'junit-xml',
    source: 'test',
    evidenceLevel: 'test_reproduced',
    tier: provenance.tier,
    tool: Object.freeze({ name: provenance.toolName, version: provenance.toolVersion }),
    summary: Object.freeze({
      ...counts,
      failingOnChangedLines: testCases.filter(
        (test) =>
          (test.status === 'failed' || test.status === 'error') && test.change === 'changed_line',
      ).length,
    }),
    testCases: Object.freeze(testCases),
  });
}
