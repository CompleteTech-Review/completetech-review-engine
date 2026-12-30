import {
  evaluateReferencedIssueSpecialists,
  type ReferencedIssueRoutingInput,
  type SpecialistsFieldRead,
} from './referenced-issue-specialists.js';

export type SpecialistsFieldPage = Readonly<{
  projectId: string;
  fieldId: string;
  observedAt: string;
  items: SpecialistsFieldRead['items'];
  hasNextPage: boolean;
  endCursor: string | null;
}>;

export type SpecialistsFieldPageReader = (
  request: Readonly<{
    projectId: string;
    fieldId: string;
    itemIds: readonly string[];
    cursor: string | null;
    signal?: AbortSignal;
  }>,
) => Promise<SpecialistsFieldPage>;

export type ReferencedIssuePagesInput = Omit<ReferencedIssueRoutingInput, 'reader'> &
  Readonly<{
    readPage: SpecialistsFieldPageReader;
    maxPages: number;
    signal?: AbortSignal;
  }>;

function cancelled(signal?: AbortSignal): void {
  if (signal?.aborted) throw new Error('Specialists field read cancelled');
}

/** Collect a complete coherent inventory before delegating to the private routing helper. */
export async function evaluateReferencedIssueSpecialistsPages(input: ReferencedIssuePagesInput) {
  if (!Number.isSafeInteger(input.maxPages) || input.maxPages < 1 || input.maxPages > 1000)
    throw new Error('invalid Specialists page bound');

  const issues = new Set([
    ...input.associations.referencedIssueNumbers,
    ...input.associations.closingIssueNumbers,
  ]);
  const itemIds = [...issues].map((issueNumber) =>
    input.associations.itemByIssue.get(issueNumber)!,
  );
  if (
    itemIds.some((itemId) => typeof itemId !== 'string' || itemId.length === 0) ||
    new Set(itemIds).size !== itemIds.length
  )
    throw new Error('missing or ambiguous Project item association');

  const cursors = new Set<string>();
  const observedItems = new Map<string, SpecialistsFieldRead['items'][number]>();
  let cursor: string | null = null;
  let observedAt: string | undefined;
  let pages = 0;
  while (true) {
    cancelled(input.signal);
    if (pages >= input.maxPages) throw new Error('Specialists page limit exceeded');
    const result = await input.readPage({
      projectId: input.projectId,
      fieldId: input.fieldId,
      itemIds,
      cursor,
      ...(input.signal ? { signal: input.signal } : {}),
    });
    cancelled(input.signal);
    pages += 1;
    if (!result || result.projectId !== input.projectId || result.fieldId !== input.fieldId)
      throw new Error('mismatched Specialists page identity');
    if (
      typeof result.observedAt !== 'string' ||
      (observedAt !== undefined && result.observedAt !== observedAt)
    )
      throw new Error('incoherent Specialists observation identity across pages');
    observedAt ??= result.observedAt;
    if (!Array.isArray(result.items) || typeof result.hasNextPage !== 'boolean')
      throw new Error('invalid Specialists page');
    for (const item of result.items) {
      if (!item || !itemIds.includes(item.itemId) || observedItems.has(item.itemId))
        throw new Error('unexpected or duplicate Specialists item across pages');
      observedItems.set(item.itemId, { itemId: item.itemId, optionIds: [...item.optionIds] });
    }
    if (!result.hasNextPage) {
      if (result.endCursor !== null) throw new Error('final Specialists page has a cursor');
      break;
    }
    if (
      typeof result.endCursor !== 'string' ||
      result.endCursor.length === 0 ||
      cursors.has(result.endCursor)
    )
      throw new Error('invalid or repeated Specialists page cursor');
    cursors.add(result.endCursor);
    cursor = result.endCursor;
  }
  if (observedItems.size !== itemIds.length)
    throw new Error('incomplete Specialists item inventory');

  const observation: SpecialistsFieldRead = {
    projectId: input.projectId,
    fieldId: input.fieldId,
    complete: true,
    observedAt: observedAt!,
    items: [...observedItems.values()],
  };
  return evaluateReferencedIssueSpecialists({
    projectId: input.projectId,
    fieldId: input.fieldId,
    binding: input.binding,
    associations: input.associations,
    mapping: input.mapping,
    reader: { readSpecialistsField: async () => observation },
    maxReadAgeMs: input.maxReadAgeMs,
    ...(input.now === undefined ? {} : { now: input.now }),
    floor: input.floor,
  });
}
