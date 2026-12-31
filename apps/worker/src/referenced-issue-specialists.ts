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
    Number.isSafeInteger(Number(binding.repositoryId)) &&
    Number.isSafeInteger(binding.pullNumber) &&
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

export type ReferencedIssueRoutingInputs = Omit<ReferencedIssueRoutingInput, 'reader'>;

export type PreparedReferencedIssueRoutingInput = Readonly<{
  projectId: string;
  fieldId: string;
  binding: ReviewBinding;
  associations: IssueAssociations;
  mapping: readonly TrustedSpecialistOption[];
  maxReadAgeMs: number;
  now?: number;
  floor: Omit<RoutingFloorInput, 'reviewScope' | 'linkedIssueObservation'>;
  issueItems: readonly Readonly<{ issueNumber: number; itemId: string }>[];
  itemIds: readonly string[];
}>;

/** Validate and own all input state shared by the direct and paginated readers. */
export function prepareReferencedIssueSpecialistsInput(
  input: ReferencedIssueRoutingInputs,
): PreparedReferencedIssueRoutingInput {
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

  const binding = { ...input.binding };
  const projectId = input.projectId;
  const fieldId = input.fieldId;

  const issues = new Set<number>();
  for (const group of [
    input.associations.referencedIssueNumbers,
    input.associations.closingIssueNumbers,
  ]) {
    if (!Array.isArray(group) || group.length > 1000) throw new Error('invalid issue associations');
    for (const number of group) {
      if (!Number.isSafeInteger(number) || number < 1)
        throw new Error('invalid associated issue number');
      issues.add(number);
    }
  }

  if (!(input.associations.itemByIssue instanceof Map))
    throw new Error('missing or ambiguous Project item association');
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

  if (!Array.isArray(input.mapping))
    throw new Error('invalid or ambiguous trusted Specialists option mapping');
  const mapping = new Map<string, string>();
  const specialistIds = new Set<string>();
  const ownedMapping: TrustedSpecialistOption[] = [];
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
    ownedMapping.push({ optionId: entry.optionId, specialistId: entry.specialistId });
  }

  return {
    projectId,
    fieldId,
    binding,
    associations: {
      binding: { ...input.associations.binding },
      referencedIssueNumbers: [...input.associations.referencedIssueNumbers],
      closingIssueNumbers: [...input.associations.closingIssueNumbers],
      itemByIssue: new Map(input.associations.itemByIssue),
    },
    mapping: ownedMapping,
    maxReadAgeMs: input.maxReadAgeMs,
    ...(input.now === undefined ? {} : { now: input.now }),
    floor: structuredClone(input.floor),
    issueItems,
    itemIds,
  };
}

/** Read complete local Project observations for explicitly supplied issue associations and evaluate the existing routing floor. */
export async function evaluateReferencedIssueSpecialists(input: ReferencedIssueRoutingInput) {
  const prepared = prepareReferencedIssueSpecialistsInput(input);
  const {
    projectId,
    fieldId,
    binding,
    maxReadAgeMs,
    now: explicitNow,
    issueItems,
    itemIds,
  } = prepared;
  const mapping = new Map(
    prepared.mapping.map(({ optionId, specialistId }) => [optionId, specialistId]),
  );
  const itemIdSet = new Set(itemIds);

  const observation = await input.reader.readSpecialistsField({
    projectId,
    fieldId,
    itemIds: [...itemIds],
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
    ...prepared.floor,
    reviewScope: binding,
    linkedIssueObservation: { scope: binding, issues: issueObservations },
  });
}
