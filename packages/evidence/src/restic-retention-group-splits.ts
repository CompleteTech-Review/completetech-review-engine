/**
 * Offline RecoveryGuard review of restic grouping changes that split a formerly
 * protected snapshot group across multiple new groups.
 *
 * Uses explicit stable source membership, normalized grouping inventories, and
 * resolved retention declarations. Coverage is never inferred from group names
 * or calendar duration comparisons, no restic command is invoked, and all
 * outputs remain `model_inferred`.
 */
export const RESTIC_RETENTION_GROUP_SPLITS_VERSION = '1.0.0';

export const RESTIC_RETENTION_GROUP_SPLITS_LIMITS = Object.freeze({
  maxGroupsPerInventory: 1_000,
  maxMembersPerInventory: 10_000,
  maxDeclarationsPerInventory: 1_000,
  maxIdentifierLength: 128,
  maxFilePathLength: 256,
});

export type ResticGroupFilterScope = 'resolved' | 'uncertain';

export type ResticGroupRetentionCoverage = 'protected' | 'unprotected' | 'unknown';

export interface ResticGroupSplitSourceLocation {
  readonly file: string;
  readonly line: number;
}

export interface ResticSnapshotGroup {
  readonly repository: string;
  readonly hostId: string;
  readonly groupId: string;
  readonly sourceIds: readonly string[];
  readonly source: ResticGroupSplitSourceLocation;
}

export interface ResticGroupRetentionDeclaration {
  readonly repository: string;
  readonly hostId: string;
  readonly groupId: string;
  readonly policyId: string;
  readonly filterScope: ResticGroupFilterScope;
  readonly coverage: ResticGroupRetentionCoverage;
  readonly source: ResticGroupSplitSourceLocation;
}

export interface ResticGroupSplitInventory {
  readonly inventoryComplete: boolean;
  readonly groups: readonly ResticSnapshotGroup[];
  readonly declarations: readonly ResticGroupRetentionDeclaration[];
}

export interface ResticRetentionGroupSplitsInput {
  readonly base: ResticGroupSplitInventory;
  readonly head: ResticGroupSplitInventory;
}

export type ResticGroupSplitUncertaintyReason =
  | 'incomplete-base-inventory'
  | 'incomplete-head-inventory'
  | 'missing-base-retention-declaration'
  | 'missing-head-retention-declaration'
  | 'missing-head-membership'
  | 'uncertain-base-filter-scope'
  | 'uncertain-head-filter-scope'
  | 'unknown-base-retention-coverage'
  | 'unknown-head-retention-coverage'
  | 'conflicting-base-retention-declarations'
  | 'conflicting-head-retention-declarations';

export type ResticGroupSplitStatus =
  'unchanged' | 'covered-split' | 'uncovered-split' | 'unknown' | 'not-protected';

export interface ResticAffectedGroupMember {
  readonly repository: string;
  readonly hostId: string;
  readonly sourceId: string;
  readonly baseGroupId: string;
  readonly headGroupId: string | null;
  readonly status: 'uncovered' | 'unknown';
  readonly uncertaintyReasons: readonly ResticGroupSplitUncertaintyReason[];
  readonly basePolicySources: readonly ResticGroupSplitSourceLocation[];
  readonly headPolicySources: readonly ResticGroupSplitSourceLocation[];
  readonly evidenceLevel: 'model_inferred';
}

export interface ResticGroupSplitAssessment {
  readonly repository: string;
  readonly hostId: string;
  readonly baseGroupId: string;
  readonly status: ResticGroupSplitStatus;
  readonly split: boolean;
  readonly childGroupIds: readonly string[];
  readonly protectedSourceIds: readonly string[];
  readonly uncoveredSourceIds: readonly string[];
  readonly unknownSourceIds: readonly string[];
  readonly missingSourceIds: readonly string[];
  readonly uncertaintyReasons: readonly ResticGroupSplitUncertaintyReason[];
  readonly basePolicySources: readonly ResticGroupSplitSourceLocation[];
  readonly headPolicySources: readonly ResticGroupSplitSourceLocation[];
  readonly evidenceLevel: 'model_inferred';
}

export interface ResticGroupSplitFinding {
  readonly kind: 'uncovered-split' | 'unknown';
  readonly repository: string;
  readonly hostId: string;
  readonly baseGroupId: string;
  readonly childGroupIds: readonly string[];
  readonly protectedSourceIds: readonly string[];
  readonly affectedSourceIds: readonly string[];
  readonly missingSourceIds: readonly string[];
  readonly uncertaintyReasons: readonly ResticGroupSplitUncertaintyReason[];
  readonly basePolicySources: readonly ResticGroupSplitSourceLocation[];
  readonly headPolicySources: readonly ResticGroupSplitSourceLocation[];
  readonly summary: string;
  readonly evidenceLevel: 'model_inferred';
}

export interface ResticRetentionGroupSplitsReport {
  readonly checkerVersion: typeof RESTIC_RETENTION_GROUP_SPLITS_VERSION;
  readonly agentId: 'recovery-guard';
  readonly evidenceLevel: 'model_inferred';
  readonly groupAssessments: readonly ResticGroupSplitAssessment[];
  readonly affectedMembers: readonly ResticAffectedGroupMember[];
  readonly findings: readonly ResticGroupSplitFinding[];
  readonly limitations: readonly string[];
}

const LIMITATIONS: readonly string[] = Object.freeze([
  'Inputs are bounded caller-normalized grouping inventories, stable source memberships, and resolved retention declarations; source provenance is not authenticated.',
  'Retention coverage is matched strictly by exact (repository, hostId, groupId) scope; coverage is never inferred from group names, prefixes, or calendar duration comparisons.',
  'A child group retaining protection does not protect former members assigned to another child group or missing from the head inventory.',
  'Uncertain filter scopes, incomplete inventories, unknown coverage, missing membership, and conflicting declarations remain unknown rather than resolved by heuristic.',
  'No restic or backup tool is invoked, no snapshot or repository is accessed, and no claim is made about backup execution, integrity, or restore success.',
  'All outputs are model_inferred configuration observations only.',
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
  for (let i = 0; i < value.length; i++) {
    if (!(i in value)) return false;
  }
  return true;
}

function isIdentifier(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:@+-]{0,127}$/.test(value);
}

function isFilterScope(value: unknown): value is ResticGroupFilterScope {
  return value === 'resolved' || value === 'uncertain';
}

function isCoverage(value: unknown): value is ResticGroupRetentionCoverage {
  return value === 'protected' || value === 'unprotected' || value === 'unknown';
}

function isSourceLocation(value: unknown): value is ResticGroupSplitSourceLocation {
  if (
    !isRecord(value) ||
    typeof value.file !== 'string' ||
    !/^[A-Za-z0-9_./-]{1,256}$/.test(value.file) ||
    value.file.startsWith('/') ||
    value.file.split('/').includes('..') ||
    !Number.isSafeInteger(value.line) ||
    (value.line as number) < 1
  ) {
    return false;
  }
  return true;
}

function cloneSource(source: ResticGroupSplitSourceLocation): ResticGroupSplitSourceLocation {
  return { file: source.file, line: source.line };
}

function sortUniqueSources(
  sources: readonly ResticGroupSplitSourceLocation[],
): ResticGroupSplitSourceLocation[] {
  const seen = new Set<string>();
  const result: ResticGroupSplitSourceLocation[] = [];
  for (const source of sources) {
    const key = JSON.stringify([source.file, source.line]);
    if (!seen.has(key)) {
      seen.add(key);
      result.push(cloneSource(source));
    }
  }
  result.sort((a, b) => compareText(a.file, b.file) || a.line - b.line);
  return result;
}

function groupKey(repository: string, hostId: string, groupId: string): string {
  return JSON.stringify([repository, hostId, groupId]);
}

function memberKey(repository: string, hostId: string, sourceId: string): string {
  return JSON.stringify([repository, hostId, sourceId]);
}

interface NormalizedGroup {
  readonly repository: string;
  readonly hostId: string;
  readonly groupId: string;
  readonly sourceIds: readonly string[];
  readonly source: ResticGroupSplitSourceLocation;
}

interface NormalizedDeclaration {
  readonly repository: string;
  readonly hostId: string;
  readonly groupId: string;
  readonly policyId: string;
  readonly filterScope: ResticGroupFilterScope;
  readonly coverage: ResticGroupRetentionCoverage;
  readonly source: ResticGroupSplitSourceLocation;
}

interface NormalizedInventory {
  readonly inventoryComplete: boolean;
  readonly groups: Map<string, NormalizedGroup>;
  readonly memberToGroup: Map<string, NormalizedGroup>;
  readonly declarations: Map<string, NormalizedDeclaration[]>;
}

function normalizeInventory(value: unknown): NormalizedInventory {
  if (!isRecord(value) || typeof value.inventoryComplete !== 'boolean') fail();
  if (!isDenseArray(value.groups) || !isDenseArray(value.declarations)) fail();
  if (
    value.groups.length > RESTIC_RETENTION_GROUP_SPLITS_LIMITS.maxGroupsPerInventory ||
    value.declarations.length > RESTIC_RETENTION_GROUP_SPLITS_LIMITS.maxDeclarationsPerInventory
  ) {
    fail();
  }

  const groups = new Map<string, NormalizedGroup>();
  const memberToGroup = new Map<string, NormalizedGroup>();
  let totalMembers = 0;

  for (const item of value.groups) {
    if (
      !isRecord(item) ||
      !isIdentifier(item.repository) ||
      !isIdentifier(item.hostId) ||
      !isIdentifier(item.groupId) ||
      !isDenseArray(item.sourceIds) ||
      !isSourceLocation(item.source)
    ) {
      fail();
    }
    const gKey = groupKey(item.repository, item.hostId, item.groupId);
    if (groups.has(gKey)) fail();

    const sourceIds: string[] = [];
    for (const rawSourceId of item.sourceIds) {
      if (!isIdentifier(rawSourceId)) fail();
      totalMembers += 1;
      if (totalMembers > RESTIC_RETENTION_GROUP_SPLITS_LIMITS.maxMembersPerInventory) fail();
      const mKey = memberKey(item.repository, item.hostId, rawSourceId);
      if (memberToGroup.has(mKey)) fail();
      sourceIds.push(rawSourceId);
      memberToGroup.set(mKey, undefined as unknown as NormalizedGroup);
    }
    sourceIds.sort(compareText);

    const normalized: NormalizedGroup = {
      repository: item.repository,
      hostId: item.hostId,
      groupId: item.groupId,
      sourceIds,
      source: cloneSource(item.source),
    };
    groups.set(gKey, normalized);
    for (const sourceId of sourceIds) {
      memberToGroup.set(memberKey(item.repository, item.hostId, sourceId), normalized);
    }
  }

  const declarations = new Map<string, NormalizedDeclaration[]>();
  for (const item of value.declarations) {
    if (
      !isRecord(item) ||
      !isIdentifier(item.repository) ||
      !isIdentifier(item.hostId) ||
      !isIdentifier(item.groupId) ||
      !isIdentifier(item.policyId) ||
      !isFilterScope(item.filterScope) ||
      !isCoverage(item.coverage) ||
      !isSourceLocation(item.source)
    ) {
      fail();
    }
    const normalized: NormalizedDeclaration = {
      repository: item.repository,
      hostId: item.hostId,
      groupId: item.groupId,
      policyId: item.policyId,
      filterScope: item.filterScope,
      coverage: item.coverage,
      source: cloneSource(item.source),
    };
    const dKey = groupKey(item.repository, item.hostId, item.groupId);
    const bucket = declarations.get(dKey);
    if (bucket) bucket.push(normalized);
    else declarations.set(dKey, [normalized]);
  }

  return {
    inventoryComplete: value.inventoryComplete,
    groups,
    memberToGroup,
    declarations,
  };
}

interface ResolvedCoverage {
  readonly status: 'protected' | 'unprotected' | 'unknown';
  readonly reasons: ResticGroupSplitUncertaintyReason[];
  readonly sources: ResticGroupSplitSourceLocation[];
}

function resolveGroupCoverage(
  inventory: NormalizedInventory,
  repository: string,
  hostId: string,
  groupId: string,
  side: 'base' | 'head',
): ResolvedCoverage {
  const key = groupKey(repository, hostId, groupId);
  const entries = inventory.declarations.get(key) ?? [];
  const sources = sortUniqueSources(entries.map((entry) => entry.source));
  const reasons = new Set<ResticGroupSplitUncertaintyReason>();

  if (!inventory.inventoryComplete) {
    reasons.add(side === 'base' ? 'incomplete-base-inventory' : 'incomplete-head-inventory');
  }

  if (entries.length === 0) {
    if (inventory.inventoryComplete) {
      return {
        status: 'unprotected',
        reasons: [
          side === 'base'
            ? 'missing-base-retention-declaration'
            : 'missing-head-retention-declaration',
        ],
        sources,
      };
    }
    reasons.add(
      side === 'base' ? 'missing-base-retention-declaration' : 'missing-head-retention-declaration',
    );
    return { status: 'unknown', reasons: [...reasons].sort(compareText), sources };
  }

  if (entries.some((entry) => entry.filterScope === 'uncertain')) {
    reasons.add(side === 'base' ? 'uncertain-base-filter-scope' : 'uncertain-head-filter-scope');
  }
  if (entries.some((entry) => entry.coverage === 'unknown')) {
    reasons.add(
      side === 'base' ? 'unknown-base-retention-coverage' : 'unknown-head-retention-coverage',
    );
  }

  const definitive = new Set<'protected' | 'unprotected'>();
  for (const entry of entries) {
    if (entry.coverage === 'protected' || entry.coverage === 'unprotected') {
      definitive.add(entry.coverage);
    }
  }
  if (definitive.size > 1) {
    reasons.add(
      side === 'base'
        ? 'conflicting-base-retention-declarations'
        : 'conflicting-head-retention-declarations',
    );
  }

  const sortedReasons = [...reasons].sort(compareText);
  if (sortedReasons.length > 0 || definitive.size !== 1) {
    return { status: 'unknown', reasons: sortedReasons, sources };
  }

  const resolvedStatus = [...definitive][0]!;
  return { status: resolvedStatus, reasons: [], sources };
}

function buildFindingSummary(assessment: ResticGroupSplitAssessment): string {
  const scope = `repository ${assessment.repository}, host ${assessment.hostId}, group ${assessment.baseGroupId}`;
  if (assessment.status === 'uncovered-split') {
    const childList =
      assessment.childGroupIds.length > 0 ? assessment.childGroupIds.join(', ') : 'none';
    return `Formerly protected group for ${scope} leaves ${assessment.uncoveredSourceIds.length} member(s) without applicable retention coverage across child group(s) [${childList}].`;
  }
  const reasons = assessment.uncertaintyReasons.join(', ');
  return `Retention coverage for former group in ${scope} is unknown (${reasons}).`;
}

/**
 * Compares base and head restic snapshot groups using explicit stable source
 * membership and exact `(repository, hostId, groupId)` retention declarations.
 */
export function reviewResticRetentionGroupSplits(
  input: ResticRetentionGroupSplitsInput,
): ResticRetentionGroupSplitsReport {
  if (!isRecord(input)) fail();
  const base = normalizeInventory(input.base);
  const head = normalizeInventory(input.head);

  const baseGroups = [...base.groups.values()].sort(
    (a, b) =>
      compareText(a.repository, b.repository) ||
      compareText(a.hostId, b.hostId) ||
      compareText(a.groupId, b.groupId),
  );

  const groupAssessments: ResticGroupSplitAssessment[] = [];
  const affectedMembers: ResticAffectedGroupMember[] = [];
  const findings: ResticGroupSplitFinding[] = [];

  for (const baseGroup of baseGroups) {
    const baseCoverage = resolveGroupCoverage(
      base,
      baseGroup.repository,
      baseGroup.hostId,
      baseGroup.groupId,
      'base',
    );
    const basePolicySources = sortUniqueSources([baseGroup.source, ...baseCoverage.sources]);

    const childGroupIdSet = new Set<string>();
    const protectedSourceIds: string[] = [];
    const uncoveredSourceIds: string[] = [];
    const unknownSourceIds: string[] = [];
    const missingSourceIds: string[] = [];
    const groupReasons = new Set<ResticGroupSplitUncertaintyReason>(baseCoverage.reasons);
    const rawHeadSources: ResticGroupSplitSourceLocation[] = [];

    for (const sourceId of baseGroup.sourceIds) {
      const headGroup = head.memberToGroup.get(
        memberKey(baseGroup.repository, baseGroup.hostId, sourceId),
      );

      if (!headGroup) {
        missingSourceIds.push(sourceId);
        const memberReasons = new Set<ResticGroupSplitUncertaintyReason>(baseCoverage.reasons);
        memberReasons.add('missing-head-membership');
        if (!head.inventoryComplete) memberReasons.add('incomplete-head-inventory');
        for (const reason of memberReasons) groupReasons.add(reason);

        if (baseCoverage.status !== 'unprotected') {
          unknownSourceIds.push(sourceId);
          affectedMembers.push({
            repository: baseGroup.repository,
            hostId: baseGroup.hostId,
            sourceId,
            baseGroupId: baseGroup.groupId,
            headGroupId: null,
            status: 'unknown',
            uncertaintyReasons: [...memberReasons].sort(compareText),
            basePolicySources,
            headPolicySources: [],
            evidenceLevel: 'model_inferred',
          });
        }
        continue;
      }

      childGroupIdSet.add(headGroup.groupId);
      const headCoverage = resolveGroupCoverage(
        head,
        headGroup.repository,
        headGroup.hostId,
        headGroup.groupId,
        'head',
      );
      const memberHeadSources = sortUniqueSources([headGroup.source, ...headCoverage.sources]);
      rawHeadSources.push(headGroup.source, ...headCoverage.sources);

      if (baseCoverage.status === 'unprotected') {
        continue;
      }

      if (baseCoverage.status === 'unknown') {
        const memberReasons = new Set<ResticGroupSplitUncertaintyReason>([
          ...baseCoverage.reasons,
          ...headCoverage.reasons,
        ]);
        for (const reason of memberReasons) groupReasons.add(reason);
        unknownSourceIds.push(sourceId);
        affectedMembers.push({
          repository: baseGroup.repository,
          hostId: baseGroup.hostId,
          sourceId,
          baseGroupId: baseGroup.groupId,
          headGroupId: headGroup.groupId,
          status: 'unknown',
          uncertaintyReasons: [...memberReasons].sort(compareText),
          basePolicySources,
          headPolicySources: memberHeadSources,
          evidenceLevel: 'model_inferred',
        });
        continue;
      }

      if (headCoverage.status === 'protected') {
        protectedSourceIds.push(sourceId);
      } else if (headCoverage.status === 'unprotected') {
        uncoveredSourceIds.push(sourceId);
        affectedMembers.push({
          repository: baseGroup.repository,
          hostId: baseGroup.hostId,
          sourceId,
          baseGroupId: baseGroup.groupId,
          headGroupId: headGroup.groupId,
          status: 'uncovered',
          uncertaintyReasons: [...headCoverage.reasons].sort(compareText),
          basePolicySources,
          headPolicySources: memberHeadSources,
          evidenceLevel: 'model_inferred',
        });
      } else {
        for (const reason of headCoverage.reasons) groupReasons.add(reason);
        unknownSourceIds.push(sourceId);
        affectedMembers.push({
          repository: baseGroup.repository,
          hostId: baseGroup.hostId,
          sourceId,
          baseGroupId: baseGroup.groupId,
          headGroupId: headGroup.groupId,
          status: 'unknown',
          uncertaintyReasons: [...headCoverage.reasons].sort(compareText),
          basePolicySources,
          headPolicySources: memberHeadSources,
          evidenceLevel: 'model_inferred',
        });
      }
    }

    const childGroupIds = [...childGroupIdSet].sort(compareText);
    const headPolicySources = sortUniqueSources(rawHeadSources);
    const split =
      childGroupIds.length > 1 || (childGroupIds.length > 0 && missingSourceIds.length > 0);

    let status: ResticGroupSplitStatus;
    let assessmentReasons: ResticGroupSplitUncertaintyReason[];

    if (baseCoverage.status === 'unprotected') {
      status = 'not-protected';
      assessmentReasons = [...baseCoverage.reasons].sort(compareText);
    } else if (uncoveredSourceIds.length > 0) {
      status = 'uncovered-split';
      assessmentReasons = [...groupReasons].sort(compareText);
    } else if (baseCoverage.status === 'unknown' || unknownSourceIds.length > 0) {
      status = 'unknown';
      assessmentReasons = [...groupReasons].sort(compareText);
    } else if (
      missingSourceIds.length === 0 &&
      (childGroupIds.length === 0 ||
        (childGroupIds.length === 1 && childGroupIds[0] === baseGroup.groupId))
    ) {
      status = 'unchanged';
      assessmentReasons = [];
    } else {
      status = 'covered-split';
      assessmentReasons = [];
    }

    const assessment: ResticGroupSplitAssessment = {
      repository: baseGroup.repository,
      hostId: baseGroup.hostId,
      baseGroupId: baseGroup.groupId,
      status,
      split,
      childGroupIds,
      protectedSourceIds,
      uncoveredSourceIds,
      unknownSourceIds,
      missingSourceIds,
      uncertaintyReasons: assessmentReasons,
      basePolicySources,
      headPolicySources,
      evidenceLevel: 'model_inferred',
    };
    groupAssessments.push(assessment);

    if (assessment.status === 'uncovered-split' || assessment.status === 'unknown') {
      const affectedSourceIds = [...new Set([...uncoveredSourceIds, ...unknownSourceIds])].sort(
        compareText,
      );
      findings.push({
        kind: assessment.status,
        repository: assessment.repository,
        hostId: assessment.hostId,
        baseGroupId: assessment.baseGroupId,
        childGroupIds: [...assessment.childGroupIds],
        protectedSourceIds: [...assessment.protectedSourceIds],
        affectedSourceIds,
        missingSourceIds: [...assessment.missingSourceIds],
        uncertaintyReasons: [...assessment.uncertaintyReasons],
        basePolicySources: assessment.basePolicySources.map(cloneSource),
        headPolicySources: assessment.headPolicySources.map(cloneSource),
        summary: buildFindingSummary(assessment),
        evidenceLevel: 'model_inferred',
      });
    }
  }

  affectedMembers.sort(
    (a, b) =>
      compareText(a.repository, b.repository) ||
      compareText(a.hostId, b.hostId) ||
      compareText(a.baseGroupId, b.baseGroupId) ||
      compareText(a.sourceId, b.sourceId),
  );

  return {
    checkerVersion: RESTIC_RETENTION_GROUP_SPLITS_VERSION,
    agentId: 'recovery-guard',
    evidenceLevel: 'model_inferred',
    groupAssessments,
    affectedMembers,
    findings,
    limitations: [...LIMITATIONS],
  };
}
