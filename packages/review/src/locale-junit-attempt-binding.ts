import { z } from 'zod';
import { assessLocaleRerunEvidence } from './locale-rerun-evidence.js';

const sha = z.string().regex(/^[a-f0-9]{40}$/u);
const id = z.string().min(1).max(200).regex(/\S/u);
const scopeSchema = z.strictObject({
  installationId: z.number().int().positive().safe(),
  repositoryId: z.number().int().positive().safe(),
  headSha: sha,
});
const toolSchema = z.enum(['playwright-pseudolocalization', 'playwright-rtl-tests']);
const localeSchema = z.string().trim().min(1).max(100);
const directionSchema = z.enum(['ltr', 'rtl']);

// Narrow structural input compatible with NormalizedTestCase without importing @ctr/evidence.
// Report titles, class names, messages, paths and line numbers are ignored during matching.
const normalizedCaseSchema = z.object({
  status: z.enum(['passed', 'failed', 'error', 'skipped']),
});

const reportSchema = scopeSchema.extend({
  reportId: id,
  tool: toolSchema,
  locale: localeSchema,
  direction: directionSchema,
  testCases: z.array(normalizedCaseSchema).max(2000),
});

const caseLinkSchema = scopeSchema.extend({
  reportId: id,
  caseIndex: z.number().int().nonnegative().safe(),
  caseId: id,
  tool: toolSchema,
  locale: localeSchema,
  direction: directionSchema,
  attemptId: id,
  reproductionConfirmed: z.boolean().default(false),
});

const associationSchema = scopeSchema.extend({
  caseId: id,
  tool: toolSchema,
  locale: localeSchema,
  direction: directionSchema,
  findingId: id,
  // JUnit alone must never confer runtime verification.
  source: z.literal('test'),
  evidenceRef: id,
});

const attemptSchema = scopeSchema.extend({
  caseId: id,
  tool: toolSchema,
  locale: localeSchema,
  direction: directionSchema,
  attemptId: id,
  attemptNumber: z.number().int().min(1).max(100),
  attemptCount: z.number().int().min(1).max(100),
  finalAttemptId: id,
});

const inputSchema = z.strictObject({
  scope: scopeSchema,
  finding: z.strictObject({
    id,
    headSha: sha,
    evidenceLevel: z.enum(['model_inferred', 'static_tool', 'test_reproduced', 'runtime_verified']),
  }),
  complete: z.boolean(),
  reports: z.array(reportSchema).max(200),
  caseLinks: z.array(caseLinkSchema).max(2000),
  associations: z.array(associationSchema).max(1000),
  attempts: z.array(attemptSchema).max(2000),
});

type Scope = z.infer<typeof scopeSchema>;
type Report = z.infer<typeof reportSchema>;
type CaseLink = z.infer<typeof caseLinkSchema>;
type Attempt = z.infer<typeof attemptSchema>;

function matchesScope(expected: Scope, actual: Scope): boolean {
  return (
    actual.installationId === expected.installationId &&
    actual.repositoryId === expected.repositoryId &&
    actual.headSha === expected.headSha
  );
}

function reportCaseKey(reportId: string, caseIndex: number): string {
  return JSON.stringify([reportId, caseIndex]);
}

function attemptKey(
  value: Pick<Attempt, 'caseId' | 'tool' | 'locale' | 'direction' | 'attemptId'>,
): string {
  return JSON.stringify([value.caseId, value.tool, value.locale, value.direction, value.attemptId]);
}

function translateOutcome(
  status: 'passed' | 'failed' | 'error' | 'skipped',
  reproductionConfirmed: boolean,
): 'reproduced' | 'passed' | 'inconclusive' {
  if (status === 'passed') return 'passed';
  if (status === 'failed' && reproductionConfirmed) return 'reproduced';
  return 'inconclusive';
}

/**
 * Private offline adapter that binds normalized Playwright JUnit test cases to
 * the existing LocaleGuard rerun assessment using explicit case-index links.
 * Callers must authenticate report provenance and scope, independently confirm
 * failed reproductions, and provide an accurate completeness flag.
 */
export function assessLocaleJunitEvidence(input: unknown) {
  const parsed = inputSchema.parse(input);
  const { scope, finding, complete, reports, caseLinks, associations, attempts } = parsed;

  if (finding.headSha !== scope.headSha) {
    throw new TypeError('Locale JUnit binding scope mismatch');
  }
  for (const item of [...reports, ...caseLinks, ...associations, ...attempts]) {
    if (!matchesScope(scope, item)) {
      throw new TypeError('Locale JUnit binding scope mismatch');
    }
  }

  let totalCases = 0;
  const reportsById = new Map<string, Report>();
  for (const report of reports) {
    if (reportsById.has(report.reportId)) {
      throw new TypeError('Duplicate locale JUnit report identity');
    }
    totalCases += report.testCases.length;
    if (totalCases > 2000) {
      throw new TypeError('Too many normalized locale JUnit cases');
    }
    reportsById.set(report.reportId, report);
  }

  const knownAttempts = new Set(attempts.map((attempt) => attemptKey(attempt)));
  const seenReportCases = new Set<string>();
  const seenAttemptLinks = new Set<string>();

  const observations = caseLinks.map((link: CaseLink) => {
    const report = reportsById.get(link.reportId);
    if (!report) {
      throw new TypeError('Unknown locale JUnit report');
    }
    if (link.caseIndex >= report.testCases.length) {
      throw new TypeError('Locale JUnit case index out of bounds');
    }
    if (
      link.tool !== report.tool ||
      link.locale !== report.locale ||
      link.direction !== report.direction
    ) {
      throw new TypeError('Locale JUnit report target mismatch');
    }

    const rKey = reportCaseKey(link.reportId, link.caseIndex);
    if (seenReportCases.has(rKey)) {
      throw new TypeError('Conflicting locale JUnit case link');
    }
    seenReportCases.add(rKey);

    const aKey = attemptKey(link);
    if (!knownAttempts.has(aKey)) {
      throw new TypeError('Unknown locale JUnit attempt');
    }
    if (seenAttemptLinks.has(aKey)) {
      throw new TypeError('Conflicting locale JUnit attempt link');
    }
    seenAttemptLinks.add(aKey);

    const testCase = report.testCases[link.caseIndex]!;
    return {
      ...scope,
      caseId: link.caseId,
      tool: link.tool,
      locale: link.locale,
      direction: link.direction,
      attemptId: link.attemptId,
      outcome: translateOutcome(testCase.status, link.reproductionConfirmed),
    };
  });

  return assessLocaleRerunEvidence({
    scope,
    finding,
    complete,
    associations,
    attempts,
    observations,
  });
}
