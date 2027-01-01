import { JUNIT_MAX_TEST_CASES } from './junit.js';
import {
  evaluateSpecTraceCi,
  type SpecTraceCiFinding,
  type SpecTraceCiReport,
  type SpecTraceCiScope,
} from './spectrace-ci.js';

export interface SpecTraceArtifactInventoryEntry {
  readonly artifactId: string;
  readonly scope: SpecTraceCiScope;
}

export interface SpecTraceArtifactReportCopy {
  readonly artifactId: string;
  readonly report: SpecTraceCiReport['report'];
}

export interface SpecTraceArtifactCaseLink {
  readonly artifactId: string;
  readonly testIndex: number;
  readonly invariantId: string;
}

const MAX_REPORT_DEPTH = 8;
const MAX_REPORT_OBJECT_KEYS = 64;
const SCOPE_KEYS = ['tenantId', 'installationId', 'repositoryId', 'headSha'] as const;

const validArtifactId = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.trim().length > 0 &&
  value.length <= 256 &&
  ![...value].some((character) => {
    const code = character.codePointAt(0)!;
    return code < 32 || code === 127;
  });

const validScope = (scope: SpecTraceCiScope): boolean =>
  !!scope &&
  validArtifactId(scope.tenantId) &&
  Number.isSafeInteger(scope.installationId) &&
  scope.installationId > 0 &&
  Number.isSafeInteger(scope.repositoryId) &&
  scope.repositoryId > 0 &&
  typeof scope.headSha === 'string' &&
  /^[0-9a-f]{40}$/u.test(scope.headSha);

const isPlainObject = (value: unknown): value is Record<string, unknown> => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
};

function canonicalizeReportValue(value: unknown, depth: number, active: WeakSet<object>): string {
  if (depth > MAX_REPORT_DEPTH) throw new Error('Invalid SpecTrace artifact report');
  if (value === null || typeof value === 'string' || typeof value === 'boolean')
    return JSON.stringify(value);
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error('Invalid SpecTrace artifact report');
    return JSON.stringify(Object.is(value, -0) ? 0 : value);
  }
  if (Array.isArray(value)) {
    if (value.length > JUNIT_MAX_TEST_CASES || active.has(value))
      throw new Error('Invalid SpecTrace artifact report');
    active.add(value);
    try {
      const items: string[] = [];
      for (const item of value) items.push(canonicalizeReportValue(item, depth + 1, active));
      return `[${items.join(',')}]`;
    } finally {
      active.delete(value);
    }
  }
  if (isPlainObject(value)) {
    if (active.has(value)) throw new Error('Invalid SpecTrace artifact report');
    const keys = Object.keys(value);
    if (keys.length > MAX_REPORT_OBJECT_KEYS) throw new Error('Invalid SpecTrace artifact report');
    keys.sort();
    active.add(value);
    try {
      const entries: string[] = [];
      for (const key of keys)
        entries.push(
          `${JSON.stringify(key)}:${canonicalizeReportValue(value[key], depth + 1, active)}`,
        );
      return `{${entries.join(',')}}`;
    } finally {
      active.delete(value);
    }
  }
  throw new Error('Invalid SpecTrace artifact report');
}

function canonicalizeReport(report: SpecTraceCiReport['report']): string {
  if (!isPlainObject(report)) throw new Error('Invalid SpecTrace artifact report');
  return canonicalizeReportValue(report, 0, new WeakSet<object>());
}

/**
 * Resolves separately verified artifact-ID and case-index links against one
 * authorized inventory snapshot, then delegates once to the existing evaluator.
 */
export function evaluateSpecTraceCiWithArtifacts<T extends SpecTraceCiFinding>(input: {
  readonly scope: SpecTraceCiScope;
  readonly findings: readonly T[];
  readonly inventory: readonly SpecTraceArtifactInventoryEntry[];
  readonly reportCopies: readonly SpecTraceArtifactReportCopy[];
  readonly links: readonly SpecTraceArtifactCaseLink[];
  readonly complete: boolean;
}) {
  if (
    !input ||
    !Array.isArray(input.inventory) ||
    input.inventory.length > 100 ||
    !Array.isArray(input.reportCopies) ||
    input.reportCopies.length > 200 ||
    !Array.isArray(input.links) ||
    input.links.length > 20000
  )
    throw new Error('Invalid SpecTrace artifact input');
  if (!validScope(input.scope)) throw new Error('Invalid SpecTrace CI input');

  const reportsByArtifact = new Map<string, SpecTraceArtifactInventoryEntry>();
  for (const entry of input.inventory) {
    if (!entry || !validArtifactId(entry.artifactId) || reportsByArtifact.has(entry.artifactId))
      throw new Error('Invalid SpecTrace artifact inventory');
    if (!validScope(entry.scope) || SCOPE_KEYS.some((key) => entry.scope[key] !== input.scope[key]))
      throw new Error('SpecTrace CI scope mismatch');
    reportsByArtifact.set(entry.artifactId, entry);
  }

  const canonicalReports = new Map<
    string,
    { readonly copy: SpecTraceArtifactReportCopy; readonly key: string }
  >();
  for (const copy of input.reportCopies) {
    if (!copy || !validArtifactId(copy.artifactId) || !reportsByArtifact.has(copy.artifactId))
      throw new Error('Invalid SpecTrace artifact report');
    const key = canonicalizeReport(copy.report);
    const canonical = canonicalReports.get(copy.artifactId);
    if (canonical && canonical.key !== key)
      throw new Error('Conflicting SpecTrace artifact report copies');
    if (!canonical) canonicalReports.set(copy.artifactId, { copy, key });
  }

  const seenCases = new Set<string>();
  const linksByArtifact = new Map<
    string,
    { readonly testIndex: number; readonly invariantId: string }[]
  >();
  for (const link of input.links) {
    if (
      !link ||
      !validArtifactId(link.artifactId) ||
      !canonicalReports.has(link.artifactId) ||
      !Number.isSafeInteger(link.testIndex) ||
      link.testIndex < 0 ||
      typeof link.invariantId !== 'string' ||
      !link.invariantId.trim()
    )
      throw new Error('Invalid SpecTrace artifact link');
    const caseKey = `${link.artifactId}\u0000${link.testIndex}`;
    if (seenCases.has(caseKey)) throw new Error('Invalid SpecTrace artifact link');
    seenCases.add(caseKey);
    const artifactLinks = linksByArtifact.get(link.artifactId) ?? [];
    artifactLinks.push({ testIndex: link.testIndex, invariantId: link.invariantId });
    linksByArtifact.set(link.artifactId, artifactLinks);
  }

  return evaluateSpecTraceCi({
    scope: input.scope,
    findings: input.findings,
    complete: input.complete,
    reports: [...canonicalReports.entries()].map(([artifactId, { copy }]) => ({
      scope: reportsByArtifact.get(artifactId)!.scope,
      report: copy.report,
      links: linksByArtifact.get(artifactId) ?? [],
    })),
  });
}
