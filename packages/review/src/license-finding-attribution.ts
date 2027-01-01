import { assessPolicyAuditSnapshot } from './policy-audit-evidence.js';

const SHA = /^[a-f0-9]{40}$/;
const IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9_.:@/-]{0,127}$/;
const MAX_RECORDS = 1000;

type Scope = { installationId: number; repositoryId: number; headSha: string };
type LicensePackage = { name: string; version: string; status: string };
type ReportBinding = Scope & {
  evidenceRef: string;
  filePath: string;
  controlId: string;
  kind: 'ci-sbom-report' | 'ci-license-report';
  tier: 1 | 2;
  outcome: 'reproduced' | 'passed' | 'inconclusive';
  source: 'test' | 'runtime';
  evidenceLevel: 'test_reproduced' | 'runtime_verified';
};
type FindingBinding = Scope & {
  findingId: string;
  evidenceRef: string;
  filePath: string;
  controlId: string;
};

function invalid(): never {
  throw new Error('invalid license attribution input');
}
function record(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}
function scopeKey(value: Scope): string {
  return JSON.stringify([value.installationId, value.repositoryId, value.headSha]);
}
function validScope(value: Record<string, unknown>): value is Record<string, unknown> & Scope {
  return (
    Number.isSafeInteger(value.installationId) &&
    (value.installationId as number) > 0 &&
    Number.isSafeInteger(value.repositoryId) &&
    (value.repositoryId as number) > 0 &&
    typeof value.headSha === 'string' &&
    SHA.test(value.headSha)
  );
}
function validText(value: unknown, max = 512): value is string {
  return (
    typeof value === 'string' && value.length > 0 && value.length <= max && value.trim().length > 0
  );
}
function validIdentifier(value: unknown): value is string {
  return typeof value === 'string' && IDENTIFIER.test(value);
}
function array(value: unknown, max = MAX_RECORDS): asserts value is unknown[] {
  if (!Array.isArray(value) || value.length > max) invalid();
  for (let i = 0; i < value.length; i++) if (!Object.hasOwn(value, i)) invalid();
}

/**
 * Attribute normalized package license observations to findings only through
 * independently supplied report and finding bindings. This is an offline seam;
 * callers must authenticate those bindings and establish report provenance.
 */
export function assessLicenseFindingAttribution(input: unknown) {
  if (!record(input) || !record(input.scope) || !validScope(input.scope)) invalid();
  const scope = {
    installationId: input.scope.installationId,
    repositoryId: input.scope.repositoryId,
    headSha: input.scope.headSha,
  };
  if (
    !record(input.normalized) ||
    !record(input.normalized.provenance) ||
    !['executed', 'caller_claimed', 'model_inferred'].includes(
      String(input.normalized.provenance.origin),
    ) ||
    !Array.isArray(input.normalized.packages)
  )
    invalid();
  array(input.normalized.packages, 2000);
  const packageObservations: LicensePackage[] = input.normalized.packages.map((item) => {
    if (
      !record(item) ||
      !validText(item.name, 1024) ||
      !validText(item.version, 1024) ||
      !['normalized', 'unknown', 'unsupported'].includes(String(item.status))
    )
      invalid();
    return { name: item.name, version: item.version, status: item.status as string };
  });
  array(input.reportBindings);
  array(input.findingBindings);
  array(input.findings);
  const reports: ReportBinding[] = input.reportBindings.map((item) => {
    if (
      !record(item) ||
      !validScope(item) ||
      scopeKey(item as Scope) !== scopeKey(scope) ||
      !validText(item.evidenceRef, 200) ||
      !validText(item.filePath) ||
      item.filePath.startsWith('/') ||
      item.filePath.split('/').includes('..') ||
      !validIdentifier(item.controlId) ||
      !['ci-sbom-report', 'ci-license-report'].includes(String(item.kind)) ||
      ![1, 2].includes(Number(item.tier)) ||
      !['reproduced', 'passed', 'inconclusive'].includes(String(item.outcome)) ||
      !['test', 'runtime'].includes(String(item.source)) ||
      !['test_reproduced', 'runtime_verified'].includes(String(item.evidenceLevel))
    )
      invalid();
    if (
      (item.source === 'test' && item.evidenceLevel !== 'test_reproduced') ||
      (item.source === 'runtime' && item.evidenceLevel !== 'runtime_verified')
    )
      invalid();
    return item as ReportBinding;
  });
  const bindings: FindingBinding[] = input.findingBindings.map((item) => {
    if (
      !record(item) ||
      !validScope(item) ||
      scopeKey(item as Scope) !== scopeKey(scope) ||
      !validText(item.findingId, 200) ||
      !validText(item.evidenceRef, 200) ||
      !validText(item.filePath) ||
      item.filePath.startsWith('/') ||
      item.filePath.split('/').includes('..') ||
      !validIdentifier(item.controlId)
    )
      invalid();
    return item as FindingBinding;
  });
  const findings = input.findings.map((item) => {
    if (
      !record(item) ||
      !validText(item.id, 200) ||
      typeof item.headSha !== 'string' ||
      !['model_inferred', 'static_tool'].includes(String(item.evidenceLevel))
    )
      invalid();
    return { id: item.id, headSha: item.headSha, evidenceLevel: item.evidenceLevel };
  });

  // A reused reference with contradictory report or finding binding is ambiguous;
  // no row sharing that reference may support a finding.
  const reportRefs = new Map<string, Set<string>>();
  for (const report of reports) {
    const key = JSON.stringify([report.evidenceRef, report.filePath, report.controlId]);
    const values = reportRefs.get(report.evidenceRef) ?? new Set<string>();
    values.add(key);
    reportRefs.set(report.evidenceRef, values);
  }
  const bindingRefs = new Map<string, Set<string>>();
  for (const binding of bindings) {
    const values = bindingRefs.get(binding.evidenceRef) ?? new Set<string>();
    values.add(JSON.stringify([binding.filePath, binding.controlId, binding.findingId]));
    bindingRefs.set(binding.evidenceRef, values);
  }
  const evidence = reports.flatMap((report) => {
    if (
      report.headSha !== scope.headSha ||
      reportRefs.get(report.evidenceRef)!.size !== 1 ||
      bindingRefs.get(report.evidenceRef)?.size !== 1
    )
      return [];
    const binding = bindings.find(
      (candidate) =>
        candidate.evidenceRef === report.evidenceRef &&
        candidate.filePath === report.filePath &&
        candidate.controlId === report.controlId,
    );
    if (!binding || !findings.some((finding) => finding.id === binding.findingId)) return [];
    return [
      {
        ...scope,
        findingId: binding.findingId,
        kind: report.kind,
        tier: report.tier,
        outcome: report.outcome,
        source: report.source,
        evidenceLevel: report.evidenceLevel,
        evidenceRef: report.evidenceRef,
      },
    ];
  });
  const assessed = assessPolicyAuditSnapshot({
    scope,
    findings,
    evidence,
    complete: input.complete,
    additionalCiEvidenceAvailable: input.additionalCiEvidenceAvailable,
  });
  return { ...assessed, packageObservations };
}
