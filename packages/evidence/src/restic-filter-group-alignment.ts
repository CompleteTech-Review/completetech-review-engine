/**
 * Offline comparison of explicit restic filters with caller-normalized group membership.
 * It does not inspect snapshots, run restic, prune data, or infer filter semantics.
 */
export const RESTIC_FILTER_GROUP_ALIGNMENT_VERSION = '1.0.0';

const ITEM_LIMIT = 1000;
const TEXT_LIMIT = 256;

export type ResticFilterSemantics = 'any-exact' | 'all-exact' | 'unknown';

export interface ResticFilterClause {
  readonly values: readonly string[];
  readonly semantics: ResticFilterSemantics;
}

export interface ResticSnapshotFilters {
  readonly host?: ResticFilterClause;
  readonly path?: ResticFilterClause;
  readonly tags?: ResticFilterClause;
}

export interface ResticFilterGroupPolicy {
  readonly repository: string;
  readonly policyId: string;
  readonly revision: string;
  readonly groupId: string;
  readonly retentionCount: number;
  readonly filters: ResticSnapshotFilters;
  readonly source: { readonly file: string; readonly line: number };
}

export interface ResticFilterGroupMember {
  readonly repository: string;
  readonly policyId: string;
  readonly revision: string;
  readonly groupId: string;
  readonly snapshotId: string;
  readonly host: string;
  readonly path: string;
  readonly tags: readonly string[];
}

export interface ResticFilterGroupAlignmentInput {
  readonly inventoryComplete: boolean;
  /** Whether caller-normalized membership for the supplied group inventory resolved. */
  readonly membershipResolved: boolean;
  readonly policies: readonly ResticFilterGroupPolicy[];
  readonly members: readonly ResticFilterGroupMember[];
}

export type ResticFilterGroupAlignmentStatus =
  | 'aligned'
  | 'partial'
  | 'filtered-empty'
  | 'empty-inventory'
  | 'unresolved-membership'
  | 'unknown';

export interface ResticFilterGroupAssessment {
  readonly repository: string;
  readonly policyId: string;
  readonly revision: string;
  readonly groupId: string;
  readonly status: ResticFilterGroupAlignmentStatus;
  readonly retentionCount: number;
  readonly groupMemberCount: number | null;
  readonly eligibleCount: number | null;
  readonly eligibleSnapshotIds: readonly string[] | null;
  readonly source: { readonly file: string; readonly line: number };
  readonly uncertaintyReasons: readonly (
    'incomplete-inventory' | 'unknown-filter-semantics' | 'unresolved-membership'
  )[];
  readonly evidenceLevel: 'model_inferred';
}

export interface ResticFilterGroupFinding {
  readonly kind: 'partial' | 'filtered-empty' | 'unknown';
  readonly repository: string;
  readonly policyId: string;
  readonly revision: string;
  readonly groupId: string;
  readonly retentionCount: number;
  readonly groupMemberCount: number | null;
  readonly eligibleCount: number | null;
  readonly summary: string;
  readonly evidenceLevel: 'model_inferred';
}

export interface ResticFilterGroupAlignmentReport {
  readonly checkerVersion: typeof RESTIC_FILTER_GROUP_ALIGNMENT_VERSION;
  readonly agentId: 'recovery-guard';
  readonly evidenceLevel: 'model_inferred';
  readonly assessments: readonly ResticFilterGroupAssessment[];
  readonly findings: readonly ResticFilterGroupFinding[];
  readonly limitations: readonly string[];
}

const LIMITATIONS = Object.freeze([
  'Inputs are bounded caller-normalized policies and group memberships; this model does not access a repository or enumerate snapshots.',
  'Only explicitly supplied exact any-of or all-of matching semantics are evaluated; unknown semantics produce unknown assessments.',
  'The repository, policy revision, group identity, and snapshot metadata are trusted caller inputs; source provenance is not authenticated.',
  'Retention count is compared with eligible member count only as a configuration alignment signal; no restic retention defaults or deletion behavior are inferred.',
  'No backup is accessed, no restic command or prune operation is run, and outputs remain model_inferred.',
]);

function fail(): never {
  throw new Error('invalid normalized input');
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function isDenseArray(value: unknown): value is readonly unknown[] {
  if (!Array.isArray(value)) return false;
  for (let index = 0; index < value.length; index += 1) if (!(index in value)) return false;
  return true;
}

function isIdentifier(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(value);
}

function isText(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= TEXT_LIMIT;
}

function isSource(value: unknown): value is { readonly file: string; readonly line: number } {
  return (
    isRecord(value) &&
    typeof value.file === 'string' &&
    /^[A-Za-z0-9_./-]{1,256}$/.test(value.file) &&
    Number.isSafeInteger(value.line) &&
    (value.line as number) >= 1
  );
}

function normalizeClause(value: unknown): ResticFilterClause {
  if (!isRecord(value) || !isDenseArray(value.values) || value.values.length > ITEM_LIMIT) fail();
  if (
    value.semantics !== 'any-exact' &&
    value.semantics !== 'all-exact' &&
    value.semantics !== 'unknown'
  )
    fail();
  const values: string[] = [];
  for (const item of value.values) {
    if (!isText(item)) fail();
    values.push(item);
  }
  return { values: [...new Set(values)].sort(compareText), semantics: value.semantics };
}

function normalizeFilters(value: unknown): ResticSnapshotFilters {
  if (!isRecord(value)) fail();
  const result: {
    host?: ResticFilterClause;
    path?: ResticFilterClause;
    tags?: ResticFilterClause;
  } = {};
  for (const key of ['host', 'path', 'tags'] as const) {
    if (value[key] !== undefined) result[key] = normalizeClause(value[key]);
  }
  if (Object.keys(value).some((key) => !['host', 'path', 'tags'].includes(key))) fail();
  return result;
}

function clauseMatches(
  clause: ResticFilterClause | undefined,
  actual: string | readonly string[],
): boolean {
  if (clause === undefined) return true;
  const values = Array.isArray(actual) ? actual : [actual];
  if (clause.semantics === 'unknown') return false;
  return clause.semantics === 'any-exact'
    ? clause.values.some((value) => values.includes(value))
    : clause.values.every((value) => values.includes(value));
}

function policyKey(policy: ResticFilterGroupPolicy): string {
  return JSON.stringify([policy.repository, policy.policyId, policy.revision]);
}

/** Compares filter eligibility within each exact repository, policy revision, and group scope. */
export function reviewResticFilterGroupAlignment(
  input: ResticFilterGroupAlignmentInput,
): ResticFilterGroupAlignmentReport {
  if (
    !isRecord(input) ||
    typeof input.inventoryComplete !== 'boolean' ||
    typeof input.membershipResolved !== 'boolean' ||
    !isDenseArray(input.policies) ||
    !isDenseArray(input.members) ||
    input.policies.length > ITEM_LIMIT ||
    input.members.length > ITEM_LIMIT
  )
    fail();

  const policies: ResticFilterGroupPolicy[] = [];
  const seenPolicies = new Set<string>();
  for (const item of input.policies) {
    if (
      !isRecord(item) ||
      !isIdentifier(item.repository) ||
      !isIdentifier(item.policyId) ||
      !isIdentifier(item.revision) ||
      !isIdentifier(item.groupId) ||
      !Number.isSafeInteger(item.retentionCount) ||
      (item.retentionCount as number) < 1 ||
      !isSource(item.source)
    )
      fail();
    const normalized: ResticFilterGroupPolicy = {
      repository: item.repository,
      policyId: item.policyId,
      revision: item.revision,
      groupId: item.groupId,
      retentionCount: item.retentionCount as number,
      filters: normalizeFilters(item.filters),
      source: { file: item.source.file, line: item.source.line },
    };
    const key = policyKey(normalized);
    if (seenPolicies.has(key)) fail();
    seenPolicies.add(key);
    policies.push(normalized);
  }

  const members: ResticFilterGroupMember[] = [];
  const seenMembers = new Set<string>();
  for (const item of input.members) {
    if (
      !isRecord(item) ||
      !isIdentifier(item.repository) ||
      !isIdentifier(item.policyId) ||
      !isIdentifier(item.revision) ||
      !isIdentifier(item.groupId) ||
      !isIdentifier(item.snapshotId) ||
      !isText(item.host) ||
      !isText(item.path) ||
      !isDenseArray(item.tags) ||
      item.tags.length > ITEM_LIMIT ||
      item.tags.some((tag) => !isText(tag))
    )
      fail();
    const normalized: ResticFilterGroupMember = {
      repository: item.repository,
      policyId: item.policyId,
      revision: item.revision,
      groupId: item.groupId,
      snapshotId: item.snapshotId,
      host: item.host,
      path: item.path,
      tags: [...new Set(item.tags as string[])].sort(compareText),
    };
    const key = JSON.stringify([
      normalized.repository,
      normalized.policyId,
      normalized.revision,
      normalized.groupId,
      normalized.snapshotId,
    ]);
    if (seenMembers.has(key)) fail();
    seenMembers.add(key);
    members.push(normalized);
  }

  const assessments = policies
    .map((policy): ResticFilterGroupAssessment => {
      const scoped = members.filter(
        (member) =>
          member.repository === policy.repository &&
          member.policyId === policy.policyId &&
          member.revision === policy.revision &&
          member.groupId === policy.groupId,
      );
      const hasUnknown = Object.values(policy.filters).some(
        (clause) => clause?.semantics === 'unknown',
      );
      const eligible = hasUnknown
        ? []
        : scoped.filter(
            (member) =>
              clauseMatches(policy.filters.host, member.host) &&
              clauseMatches(policy.filters.path, member.path) &&
              clauseMatches(policy.filters.tags, member.tags),
          );
      const reasons: ResticFilterGroupAssessment['uncertaintyReasons'][number][] = [];
      if (!input.inventoryComplete) reasons.push('incomplete-inventory');
      if (hasUnknown) reasons.push('unknown-filter-semantics');
      if (!input.membershipResolved) reasons.push('unresolved-membership');
      let status: ResticFilterGroupAlignmentStatus;
      if (!input.membershipResolved) status = 'unresolved-membership';
      else if (hasUnknown || !input.inventoryComplete) status = 'unknown';
      else if (scoped.length === 0) status = 'empty-inventory';
      else if (eligible.length === 0) status = 'filtered-empty';
      else if (eligible.length < policy.retentionCount) status = 'partial';
      else status = 'aligned';
      return {
        repository: policy.repository,
        policyId: policy.policyId,
        revision: policy.revision,
        groupId: policy.groupId,
        status,
        retentionCount: policy.retentionCount,
        groupMemberCount: input.membershipResolved ? scoped.length : null,
        eligibleCount: hasUnknown || !input.membershipResolved ? null : eligible.length,
        eligibleSnapshotIds:
          hasUnknown || !input.membershipResolved
            ? null
            : eligible.map((member) => member.snapshotId).sort(compareText),
        source: policy.source,
        uncertaintyReasons: reasons,
        evidenceLevel: 'model_inferred',
      };
    })
    .sort(
      (a, b) =>
        compareText(a.repository, b.repository) ||
        compareText(a.policyId, b.policyId) ||
        compareText(a.revision, b.revision),
    );

  const findings: ResticFilterGroupFinding[] = assessments
    .filter(
      (assessment) =>
        assessment.status === 'partial' ||
        assessment.status === 'filtered-empty' ||
        assessment.status === 'unknown',
    )
    .map((assessment) => ({
      kind: assessment.status as 'partial' | 'filtered-empty' | 'unknown',
      repository: assessment.repository,
      policyId: assessment.policyId,
      revision: assessment.revision,
      groupId: assessment.groupId,
      retentionCount: assessment.retentionCount,
      groupMemberCount: assessment.groupMemberCount,
      eligibleCount: assessment.eligibleCount,
      summary:
        assessment.status === 'filtered-empty'
          ? `Restic policy ${assessment.policyId} at revision ${assessment.revision} has no eligible members in group ${assessment.groupId} after its explicit filters.`
          : assessment.status === 'partial'
            ? `Restic policy ${assessment.policyId} at revision ${assessment.revision} has ${assessment.eligibleCount} eligible group members for retention count ${assessment.retentionCount}.`
            : `Restic policy ${assessment.policyId} at revision ${assessment.revision} cannot be aligned (${assessment.uncertaintyReasons.join(', ')}).`,
      evidenceLevel: 'model_inferred',
    }));

  return {
    checkerVersion: RESTIC_FILTER_GROUP_ALIGNMENT_VERSION,
    agentId: 'recovery-guard',
    evidenceLevel: 'model_inferred',
    assessments,
    findings,
    limitations: LIMITATIONS,
  };
}
