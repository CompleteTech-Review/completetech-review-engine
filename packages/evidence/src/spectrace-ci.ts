import type { NormalizedJunit } from './junit.js';

/** The caller authenticates this scope and the origin of every report and link. */
export interface SpecTraceCiScope {
  readonly tenantId: string;
  readonly installationId: number;
  readonly repositoryId: number;
  readonly headSha: string;
}
export interface SpecTraceCiFinding {
  readonly invariantId: string;
  readonly headSha: string;
  readonly evidenceLevel: 'model_inferred' | 'static_tool' | 'test_reproduced' | 'runtime_verified';
}
export type SpecTraceCiResultFinding<T extends SpecTraceCiFinding> = Omit<T, 'evidenceLevel'> & {
  readonly evidenceLevel: T['evidenceLevel'] | 'test_reproduced';
};
export interface SpecTraceCiReport {
  readonly scope: SpecTraceCiScope;
  readonly report: NormalizedJunit;
  /** Trusted, explicit mapping; a test name or source location is not a finding match. */
  readonly links: readonly { readonly testIndex: number; readonly invariantId: string }[];
}

const validId = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.trim().length > 0 &&
  value.length <= 256 &&
  ![...value].some((character) => {
    const code = character.codePointAt(0)!;
    return code < 32 || code === 127;
  });
function validScope(scope: SpecTraceCiScope): boolean {
  return (
    !!scope &&
    validId(scope.tenantId) &&
    Number.isSafeInteger(scope.installationId) &&
    scope.installationId > 0 &&
    Number.isSafeInteger(scope.repositoryId) &&
    scope.repositoryId > 0 &&
    typeof scope.headSha === 'string' &&
    /^[0-9a-f]{40}$/u.test(scope.headSha)
  );
}

/**
 * Evaluates an already authorized, normalized snapshot. This function does not
 * authenticate uploads, verify execution or infer which invariant a test covers.
 */
export function evaluateSpecTraceCi<T extends SpecTraceCiFinding>(input: {
  readonly scope: SpecTraceCiScope;
  readonly findings: readonly T[];
  readonly reports: readonly SpecTraceCiReport[];
  /** True only for a complete, current snapshot of all relevant CI sources. */
  readonly complete: boolean;
}): {
  readonly findings: readonly SpecTraceCiResultFinding<T>[];
  readonly card: string;
  readonly summary: string;
} {
  if (
    !input ||
    !validScope(input.scope) ||
    typeof input.complete !== 'boolean' ||
    !Array.isArray(input.findings) ||
    input.findings.length > 20000 ||
    !Array.isArray(input.reports) ||
    input.reports.length > 100
  )
    throw new Error('Invalid SpecTrace CI input');
  const matched = new Set<string>();
  let eligible = 0;
  const seenByReport = new Map<NormalizedJunit, Set<number>>();
  for (const item of input.reports) {
    if (
      !item ||
      !validScope(item.scope) ||
      (['tenantId', 'installationId', 'repositoryId', 'headSha'] as const).some(
        (key) => item.scope[key] !== input.scope[key],
      )
    )
      throw new Error('SpecTrace CI scope mismatch');
    const report = item.report;
    if (
      !report ||
      report.format !== 'junit-xml' ||
      report.source !== 'test' ||
      report.evidenceLevel !== 'test_reproduced' ||
      ![0, 1, 2].includes(report.tier) ||
      !Array.isArray(report.testCases) ||
      report.testCases.length > 20000 ||
      !Array.isArray(item.links) ||
      item.links.length > 20000
    )
      throw new Error('Invalid SpecTrace CI report');
    const seen = seenByReport.get(report) ?? new Set<number>();
    seenByReport.set(report, seen);
    for (const link of item.links) {
      if (
        !link ||
        !Number.isSafeInteger(link.testIndex) ||
        link.testIndex < 0 ||
        link.testIndex >= report.testCases.length ||
        !validId(link.invariantId) ||
        seen.has(link.testIndex)
      )
        throw new Error('Invalid SpecTrace CI link');
      seen.add(link.testIndex);
      if (report.tier > 0 && report.testCases[link.testIndex]?.status === 'failed')
        matched.add(link.invariantId);
    }
    if (report.tier > 0) eligible++;
  }
  const levels = ['model_inferred', 'static_tool', 'test_reproduced', 'runtime_verified'];
  const findings = input.findings.map((finding) => {
    if (!finding || !validId(finding.invariantId) || !levels.includes(finding.evidenceLevel))
      throw new Error('Invalid SpecTrace finding');
    if (finding.headSha !== input.scope.headSha) throw new Error('SpecTrace finding head mismatch');
    return matched.has(finding.invariantId) && levels.indexOf(finding.evidenceLevel) < 2
      ? { ...finding, evidenceLevel: 'test_reproduced' as const }
      : { ...finding };
  });
  const message = !input.complete
    ? 'CI evidence snapshot is incomplete.'
    : eligible
      ? 'CI evidence available.'
      : 'No CI evidence available.';
  return { findings, card: message, summary: message };
}
