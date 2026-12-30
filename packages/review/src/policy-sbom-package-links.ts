import { z } from 'zod';
import { assessPolicyAuditSnapshot } from './policy-audit-evidence.js';

const sha = z.string().regex(/^[a-f0-9]{40}$/);
const scopeSchema = z.strictObject({
  installationId: z.number().int().positive().safe(),
  repositoryId: z.number().int().positive().safe(),
  headSha: sha,
});
const text = z
  .string()
  .min(1)
  .max(1024)
  .refine((value) => value.trim().length > 0);
const packageSchema = z.strictObject({
  name: text,
  version: text,
  status: z.enum(['normalized', 'unknown', 'unsupported', 'conflict', 'missing']),
});
const reportSchema = z.strictObject({
  ...scopeSchema.shape,
  reportRef: z
    .string()
    .min(1)
    .max(200)
    .refine((value) => value.trim().length > 0),
  packages: z.array(packageSchema).max(2000),
});
const linkSchema = z
  .strictObject({
    ...scopeSchema.shape,
    findingId: text,
    packageName: text,
    packageVersion: text,
    reportRef: z
      .string()
      .min(1)
      .max(200)
      .refine((value) => value.trim().length > 0),
    outcome: z.enum(['reproduced', 'passed', 'inconclusive']),
    source: z.enum(['test', 'runtime']),
    evidenceLevel: z.enum(['test_reproduced', 'runtime_verified']),
  })
  .refine(
    (link) =>
      link.evidenceLevel === (link.source === 'test' ? 'test_reproduced' : 'runtime_verified'),
  );
const inputSchema = z.strictObject({
  scope: scopeSchema,
  findings: z
    .array(
      z.strictObject({
        id: text,
        headSha: sha,
        evidenceLevel: z.enum(['model_inferred', 'static_tool']),
      }),
    )
    .max(1000),
  reports: z.array(reportSchema).max(1000),
  links: z.array(linkSchema).max(2000),
  complete: z.boolean(),
});

function packageKey(name: string, version: string): string {
  return `${name.length}:${name}${version}`;
}

function reportKey(reportRef: string, name: string, version: string): string {
  return `${reportRef.length}:${reportRef}${packageKey(name, version)}`;
}

/** Internal adapter: correlate normalized package inventory and verified outcomes. */
export function assessPolicySbomPackageLinks(input: unknown) {
  const parsed = inputSchema.parse(input);
  const { scope, findings, reports, links, complete } = parsed;
  const inScope = (item: typeof scope) =>
    item.installationId === scope.installationId &&
    item.repositoryId === scope.repositoryId &&
    item.headSha === scope.headSha;
  if (findings.some((finding) => finding.headSha !== scope.headSha))
    throw new Error('PolicyAudit package evidence scope mismatch');
  if (reports.some((report) => !inScope(report)) || links.some((link) => !inScope(link)))
    throw new Error('PolicyAudit package evidence scope mismatch');
  if (new Set(findings.map((finding) => finding.id)).size !== findings.length)
    throw new Error('Duplicate PolicyAudit finding');

  const availablePackages = new Set<string>();
  for (const report of reports) {
    for (const pkg of report.packages) {
      // Only a discovered, concrete package row establishes presence. A missing
      // or conflicting normalized result remains unavailable for outcome matching.
      if (pkg.status !== 'missing')
        availablePackages.add(reportKey(report.reportRef, pkg.name, pkg.version));
    }
  }
  const evidence = links.flatMap((link) => {
    const key = reportKey(link.reportRef, link.packageName, link.packageVersion);
    if (!availablePackages.has(key)) return [];
    return [
      {
        ...scope,
        findingId: link.findingId,
        kind: 'ci-sbom-report' as const,
        tier: 1 as const,
        outcome: link.outcome,
        source: link.source,
        evidenceLevel: link.evidenceLevel,
        evidenceRef: link.reportRef,
      },
    ];
  });
  return assessPolicyAuditSnapshot({
    scope,
    findings,
    evidence,
    complete,
    additionalCiEvidenceAvailable: availablePackages.size > 0,
  });
}
