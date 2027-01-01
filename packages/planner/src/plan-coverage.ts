/** Offline coverage of a candidate generated plan; it does not authorize writes. */
export interface CoverageRequirement {
  readonly key: string;
  readonly status: 'decided' | 'proposed';
}

export interface CoverageTask {
  readonly key: string;
  readonly requirements: readonly string[];
  readonly operationalNeed?: Readonly<{ specialist: string; description: string }>;
}

type Reference = Readonly<{ task: string; key: string }>;
type InvalidKey = Readonly<{
  kind: 'requirement' | 'task' | 'reference';
  key: string;
  task?: string;
}>;

const requirementKey = /^REQ-(?:0[1-9]|[1-9][0-9]|[1-9][0-9]{2})$/u;
const taskKey = /^TASK-(?:0[1-9]|[1-9][0-9]|[1-9][0-9]{2})$/u;
const sorted = (values: Iterable<string>): string[] => [...new Set(values)].sort();
const duplicates = (values: readonly string[]): string[] => {
  const seen = new Set<string>();
  const repeated = new Set<string>();
  for (const value of values) {
    if (seen.has(value)) repeated.add(value);
    seen.add(value);
  }
  return sorted(repeated);
};
const sortReferences = (values: Reference[]): Reference[] =>
  values.sort((a, b) =>
    a.task < b.task ? -1 : a.task > b.task ? 1 : a.key < b.key ? -1 : a.key > b.key ? 1 : 0,
  );

export function checkPlanCoverage(
  requirements: readonly CoverageRequirement[],
  tasks: readonly CoverageTask[],
) {
  const normalizedRequirements = requirements.map((item) => {
    const { key, status } = item;
    if (status !== 'decided' && status !== 'proposed') {
      throw new Error('Invalid requirement status');
    }
    return { key, status };
  });
  const duplicateRequirements = duplicates(normalizedRequirements.map((item) => item.key));
  const duplicateTasks = duplicates(tasks.map((item) => item.key));
  const ambiguousRequirements = new Set(duplicateRequirements);
  const ambiguousTasks = new Set(duplicateTasks);
  const known = new Set(normalizedRequirements.map((item) => item.key));
  const decided = sorted(
    normalizedRequirements.filter((item) => item.status === 'decided').map((item) => item.key),
  );
  const covered = new Set<string>();
  const untraced = new Set<string>();
  const invalidKeys: InvalidKey[] = [];
  const unknownReferences: Reference[] = [];
  const duplicateReferences: Reference[] = [];

  for (const key of sorted(normalizedRequirements.map((item) => item.key))) {
    if (!requirementKey.test(key)) invalidKeys.push({ kind: 'requirement', key });
  }
  for (const key of sorted(tasks.map((item) => item.key))) {
    if (!taskKey.test(key)) invalidKeys.push({ kind: 'task', key });
  }
  for (const item of tasks) {
    let traced = false;
    for (const key of sorted(item.requirements)) {
      if (!requirementKey.test(key)) invalidKeys.push({ kind: 'reference', key, task: item.key });
      else if (!known.has(key)) unknownReferences.push({ task: item.key, key });
      else if (!ambiguousRequirements.has(key)) {
        traced = true;
        if (taskKey.test(item.key) && !ambiguousTasks.has(item.key)) covered.add(key);
      }
    }
    for (const key of duplicates(item.requirements))
      duplicateReferences.push({ task: item.key, key });
    const need = item.operationalNeed;
    if (!traced && !(need && need.specialist.trim() && need.description.trim()))
      untraced.add(item.key);
  }
  const uniqueReferences = (values: Reference[]): Reference[] => {
    const entries = new Map(
      values.map((value) => [JSON.stringify([value.task, value.key]), value]),
    );
    return sortReferences([...entries.values()]);
  };
  const firstReference = invalidKeys.findIndex((value) => value.kind === 'reference');
  const invalidReferences = invalidKeys.splice(
    firstReference < 0 ? invalidKeys.length : firstReference,
  );
  const invalidReferenceMap = new Map(
    invalidReferences.map((value) => [JSON.stringify([value.task, value.key]), value]),
  );
  const sortedInvalidReferences = [...invalidReferenceMap.values()].sort((a, b) =>
    a.task! < b.task! ? -1 : a.task! > b.task! ? 1 : a.key < b.key ? -1 : a.key > b.key ? 1 : 0,
  );
  for (const reference of sortedInvalidReferences) invalidKeys.push(reference);
  const unknown = uniqueReferences(unknownReferences);
  const repeatedReferences = uniqueReferences(duplicateReferences);
  const missingRequirements = decided.filter((key) => !covered.has(key));
  const untracedTasks = sorted(untraced);
  const problems =
    invalidKeys.length +
    unknown.length +
    duplicateRequirements.length +
    duplicateTasks.length +
    repeatedReferences.length;
  return {
    missingRequirements,
    untracedTasks,
    invalidKeys,
    unknownReferences: unknown,
    duplicateRequirements,
    duplicateTasks,
    duplicateReferences: repeatedReferences,
    summary: `Coverage: ${decided.length - missingRequirements.length}/${decided.length} decided requirements covered; ${untracedTasks.length} untraced tasks; ${problems} reference problems.`,
    eligibleForApproval:
      missingRequirements.length === 0 && untracedTasks.length === 0 && problems === 0,
  };
}
