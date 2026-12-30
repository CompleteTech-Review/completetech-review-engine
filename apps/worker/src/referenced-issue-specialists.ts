import { evaluateRoutingFloor, type RoutingFloorInput } from '@ctr/core';

export type ReviewBinding = Readonly<{
  repositoryId: string;
  pullNumber: number;
  headSha: string;
}>;

export type IssueAssociations = Readonly<{
  binding: ReviewBinding;
  referencedIssueNumbers: readonly number[];
  closingIssueNumbers: readonly number[];
  itemByIssue: ReadonlyMap<number, string>;
}>;

export type SpecialistsFieldRead = Readonly<{
  projectId: string;
  complete: boolean;
  observedAt: string;
  fieldId: string;
  items: readonly Readonly<{ itemId: string; optionIds: readonly string[] }>[];
}>;

export type SpecialistsFieldReadPort = Readonly<{
  readSpecialistsField(
    params: Readonly<{
      projectId: string;
      fieldId: string;
      itemIds: readonly string[];
    }>,
  ): Promise<SpecialistsFieldRead>;
}>;

export type TrustedSpecialistOption = Readonly<{ specialistId: string; optionId: string }>;

export type ReferencedIssueRoutingInput = Readonly<{
  projectId: string;
  fieldId: string;
  binding: ReviewBinding;
  associations: IssueAssociations;
  mapping: readonly TrustedSpecialistOption[];
  reader: SpecialistsFieldReadPort;
  maxReadAgeMs: number;
  now?: number;
  floor: Omit<RoutingFloorInput, 'reviewScope' | 'linkedIssueObservation'>;
}>;

function validString(value: unknown): value is string {
  return (
    typeof value === 'string' && value.length > 0 && value.length <= 256 && value.trim() === value
  );
}

function validBinding(binding: ReviewBinding): boolean {
  return (
    !!binding &&
    /^[1-9][0-9]*$/.test(binding.repositoryId) &&
    Number.isInteger(binding.pullNumber) &&
    binding.pullNumber > 0 &&
    /^[0-9a-f]{40}$/.test(binding.headSha)
  );
}

function sameBinding(left: ReviewBinding, right: ReviewBinding): boolean {
  return (
    left.repositoryId === right.repositoryId &&
    left.pullNumber === right.pullNumber &&
    left.headSha === right.headSha
  );
}

/** Read complete local Project observations for explicitly supplied issue associations and evaluate the existing routing floor. */
export async function evaluateReferencedIssueSpecialists(input: ReferencedIssueRoutingInput) {
  if (
    !input ||
    !validString(input.projectId) ||
    !validString(input.fieldId) ||
    !validBinding(input.binding)
  )
    throw new Error('invalid trusted review or Project binding');
  if (
    !input.associations ||
    !validBinding(input.associations.binding) ||
    !sameBinding(input.binding, input.associations.binding)
  )
    throw new Error('issue associations do not match the trusted review binding');
  if (!Number.isSafeInteger(input.maxReadAgeMs) || input.maxReadAgeMs < 0)
    throw new Error('invalid Specialists read age bound');

  const projectId = input.projectId;
  const fieldId = input.fieldId;
  const binding = { ...input.binding };
  const maxReadAgeMs = input.maxReadAgeMs;
  const explicitNow = input.now;

  const issues = new Set<number>();
  for (const group of [
    input.associations.referencedIssueNumbers,
    input.associations.closingIssueNumbers,
  ]) {
    if (!Array.isArray(group) || group.length > 1000) throw new Error('invalid issue associations');
    for (const number of group) {
      if (!Number.isInteger(number) || number < 1)
        throw new Error('invalid associated issue number');
      issues.add(number);
    }
  }

  const issueItems: Array<{ issueNumber: number; itemId: string }> = [];
  const itemIdSet = new Set<string>();
  for (const issueNumber of issues) {
    const itemId = input.associations.itemByIssue.get(issueNumber);
    if (!validString(itemId) || itemIdSet.has(itemId))
      throw new Error('missing or ambiguous Project item association');
    itemIdSet.add(itemId);
    issueItems.push({ issueNumber, itemId });
  }
  const itemIds = issueItems.map(({ itemId }) => itemId);

  const mapping = new Map<string, string>();
  const specialistIds = new Set<string>();
  for (const entry of input.mapping) {
    if (
      !entry ||
      !validString(entry.optionId) ||
      !validString(entry.specialistId) ||
      mapping.has(entry.optionId) ||
      specialistIds.has(entry.specialistId)
    )
      throw new Error('invalid or ambiguous trusted Specialists option mapping');
    mapping.set(entry.optionId, entry.specialistId);
    specialistIds.add(entry.specialistId);
  }

  const observation = await input.reader.readSpecialistsField({
    projectId,
    fieldId,
    itemIds,
  });
  if (
    !observation ||
    observation.projectId !== projectId ||
    observation.fieldId !== fieldId ||
    observation.complete !== true
  )
    throw new Error('incomplete or mismatched Specialists field observation');
  const observedAt = Date.parse(observation.observedAt);
  const now = explicitNow ?? Date.now();
  if (
    !Number.isFinite(observedAt) ||
    !Number.isFinite(now) ||
    observedAt > now ||
    now - observedAt > maxReadAgeMs
  )
    throw new Error('stale Specialists field observation');
  if (!Array.isArray(observation.items) || observation.items.length !== itemIdSet.size)
    throw new Error('incomplete Specialists item observations');

  const observedByItem = new Map<string, readonly string[]>();
  for (const item of observation.items) {
    if (
      !item ||
      !itemIdSet.has(item.itemId) ||
      observedByItem.has(item.itemId) ||
      !Array.isArray(item.optionIds)
    )
      throw new Error('unexpected or duplicate Specialists item observation');
    const seen = new Set<string>();
    for (const optionId of item.optionIds) {
      if (!validString(optionId) || seen.has(optionId))
        throw new Error('invalid Specialists option observation');
      seen.add(optionId);
    }
    observedByItem.set(item.itemId, item.optionIds);
  }
  if (observedByItem.size !== itemIdSet.size)
    throw new Error('incomplete Specialists item observations');

  const issueObservations = issueItems.map(({ issueNumber, itemId }) => {
    const optionIds = observedByItem.get(itemId)!;
    const resolved = optionIds.map((optionId) => {
      const specialistId = mapping.get(optionId);
      if (!specialistId) throw new Error(`unknown Specialists option ID: ${optionId}`);
      return specialistId;
    });
    return { issueNumber, specialistIds: [...new Set(resolved)].sort() };
  });

  return evaluateRoutingFloor({
    ...input.floor,
    reviewScope: binding,
    linkedIssueObservation: { scope: binding, issues: issueObservations },
  });
}
