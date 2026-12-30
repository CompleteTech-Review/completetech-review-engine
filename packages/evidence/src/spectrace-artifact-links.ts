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

const validArtifactId = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.trim().length > 0 &&
  value.length <= 256 &&
  ![...value].some((character) => {
    const code = character.codePointAt(0)!;
    return code < 32 || code === 127;
  });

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

  const reportsByArtifact = new Map<string, SpecTraceArtifactInventoryEntry>();
  for (const entry of input.inventory) {
    if (!entry || !validArtifactId(entry.artifactId) || reportsByArtifact.has(entry.artifactId))
      throw new Error('Invalid SpecTrace artifact inventory');
    reportsByArtifact.set(entry.artifactId, entry);
  }

  const canonicalReports = new Map<string, SpecTraceArtifactReportCopy>();
  for (const copy of input.reportCopies) {
    if (!copy || !validArtifactId(copy.artifactId) || !reportsByArtifact.has(copy.artifactId))
      throw new Error('Invalid SpecTrace artifact report');
    const canonical = canonicalReports.get(copy.artifactId);
    if (canonical && JSON.stringify(canonical.report) !== JSON.stringify(copy.report))
      throw new Error('Conflicting SpecTrace artifact report copies');
    if (!canonical) canonicalReports.set(copy.artifactId, copy);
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
    reports: [...canonicalReports.entries()].map(([artifactId, copy]) => ({
      scope: reportsByArtifact.get(artifactId)!.scope,
      report: copy.report,
      links: linksByArtifact.get(artifactId) ?? [],
    })),
  });
}
