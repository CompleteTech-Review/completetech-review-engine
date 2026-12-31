import type { EvaluationCasePullRequestMapping } from './baseline-cost-evidence.js';
import type { DisciplineCaseAssignment } from './discipline-corpus-metrics.js';
import {
  assertDisciplineInputObject,
  readOwnEnumerableDataProperty,
  snapshotDisciplineCommonInputs,
  snapshotDisciplineMeasurementArray,
  snapshotDisciplineMeasurementValue,
} from './discipline-measurement-input.js';
import {
  reviewLatencyByPullRequest,
  type ReviewLatencyByPullRequestInput,
  type ReviewLatencyByPullRequestReport,
} from './review-latency-by-pull-request.js';

export interface DisciplineFirstReviewInput extends Omit<
  ReviewLatencyByPullRequestInput,
  'mappings'
> {
  readonly assignments: readonly DisciplineCaseAssignment[];
  readonly mappings: readonly EvaluationCasePullRequestMapping[];
}

export interface DisciplineFirstReviewReport {
  readonly version: 1;
  readonly groups: Array<{
    readonly corpusDigest: string;
    readonly configuration: ReviewLatencyByPullRequestReport['groups'][number]['configuration'];
    readonly discipline: string;
    readonly caseCount: number;
    readonly missingMappingCount: number;
    readonly pullRequestLatency: ReviewLatencyByPullRequestReport['groups'][number]['pullRequestLatency'];
    readonly unresolvedMappingCount: number;
    readonly unresolvedMappings: ReviewLatencyByPullRequestReport['groups'][number]['unresolvedMappings'];
  }>;
}

const reference = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._/-]{0,127}$/.test(value);
const compareStrings = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** Offline first-review evidence grouped by independently assigned discipline. */
export function disciplineFirstReview(
  input: DisciplineFirstReviewInput,
): DisciplineFirstReviewReport {
  const raw = assertDisciplineInputObject(input, 'Invalid review latency by pull-request input');
  const rawAssignments = readOwnEnumerableDataProperty(
    raw,
    'assignments',
    'Invalid discipline first-review assignments',
  );
  const rawMappings = readOwnEnumerableDataProperty(
    raw,
    'mappings',
    'Invalid review latency by pull-request input',
  );
  const rawReceipts = readOwnEnumerableDataProperty(
    raw,
    'receipts',
    'Invalid review latency by pull-request input',
  );
  const rawAdmissions = readOwnEnumerableDataProperty(
    raw,
    'admissions',
    'Invalid review latency by pull-request input',
  );
  const rawPublications = readOwnEnumerableDataProperty(
    raw,
    'publications',
    'Invalid review latency by pull-request input',
  );
  const rawAsOfMs = readOwnEnumerableDataProperty(
    raw,
    'asOfMs',
    'Invalid review latency by pull-request input',
  );
  const rawDeadlineMs = readOwnEnumerableDataProperty(
    raw,
    'deadlineMs',
    'Invalid review latency by pull-request input',
  );

  const { assignments, mappings } = snapshotDisciplineCommonInputs(rawAssignments, rawMappings, {
    assignmentsError: 'Invalid discipline first-review assignments',
    assignmentsBounds: { maxLength: 10000 },
    mappingsError: 'Invalid review latency by pull-request input',
  });
  const receipts = snapshotDisciplineMeasurementArray<
    DisciplineFirstReviewInput['receipts'][number]
  >(rawReceipts, 'Invalid review latency by pull-request input');
  const admissions = snapshotDisciplineMeasurementArray<
    DisciplineFirstReviewInput['admissions'][number]
  >(rawAdmissions, 'Invalid review latency by pull-request input');
  const publications = snapshotDisciplineMeasurementArray<
    DisciplineFirstReviewInput['publications'][number]
  >(rawPublications, 'Invalid review latency by pull-request input');
  const asOfMs = snapshotDisciplineMeasurementValue<number>(rawAsOfMs);
  const deadlineMs = snapshotDisciplineMeasurementValue<number>(rawDeadlineMs);

  const snapshot: DisciplineFirstReviewInput = {
    receipts,
    admissions,
    publications,
    asOfMs,
    deadlineMs,
    assignments,
    mappings,
  };

  const memberships = new Map<string, Set<string>>();
  for (const assignment of snapshot.assignments) {
    if (!assignment || !reference(assignment.caseId) || !reference(assignment.discipline)) {
      throw new Error('Invalid discipline first-review assignments');
    }
    const disciplines = memberships.get(assignment.caseId) ?? new Set<string>();
    if (disciplines.has(assignment.discipline)) {
      throw new Error('Duplicate discipline first-review assignment');
    }
    disciplines.add(assignment.discipline);
    memberships.set(assignment.caseId, disciplines);
  }

  // Run the canonical helper once to validate all evidence and mappings, including
  // cases whose independent assignment list has no matching discipline.
  reviewLatencyByPullRequest({
    receipts: snapshot.receipts,
    admissions: snapshot.admissions,
    publications: snapshot.publications,
    asOfMs: snapshot.asOfMs,
    deadlineMs: snapshot.deadlineMs,
    mappings: snapshot.mappings,
  });
  const completed = new Map<
    string,
    {
      group: string;
      corpusDigest: string;
      configuration: ReviewLatencyByPullRequestReport['groups'][number]['configuration'];
      caseIds: Set<string>;
    }
  >();
  for (const item of snapshot.receipts) {
    const r = item.receipt;
    if (r.outcome.status !== 'completed') continue;
    const entry = completed.get(r.runId) ?? {
      group: JSON.stringify([
        r.corpusDigest,
        item.configuration.agent,
        item.configuration.agentVersion,
        item.configuration.preset,
        item.configuration.presetVersion,
        item.configuration.model,
        item.configuration.modelVersion,
      ]),
      corpusDigest: r.corpusDigest,
      configuration: item.configuration,
      caseIds: new Set<string>(),
    };
    for (const result of r.results) entry.caseIds.add(result.caseId);
    completed.set(r.runId, entry);
  }
  for (const caseId of memberships.keys()) {
    if (![...completed.values()].some((run) => run.caseIds.has(caseId))) {
      throw new Error('Discipline assignment does not match a completed recorded case');
    }
  }

  const disciplines = [...new Set([...memberships.values()].flatMap((values) => [...values]))].sort(
    compareStrings,
  );
  const groups: DisciplineFirstReviewReport['groups'] = [];
  for (const discipline of disciplines) {
    const selectedCaseIds = new Set(
      [...memberships.entries()]
        .filter(([, values]) => values.has(discipline))
        .map(([caseId]) => caseId),
    );
    const selectedMappings = snapshot.mappings.filter((mapping) =>
      selectedCaseIds.has(mapping.caseId),
    );
    const selectedAdmissions = snapshot.admissions.filter((admission) =>
      selectedCaseIds.has(admission.caseId),
    );
    const selectedBindings = new Set(
      selectedAdmissions.map((admission) =>
        JSON.stringify([
          admission.runId,
          admission.caseId,
          admission.corpusDigest,
          admission.configurationDigest,
          admission.headDigest,
        ]),
      ),
    );
    const report = reviewLatencyByPullRequest({
      receipts: snapshot.receipts,
      admissions: selectedAdmissions,
      publications: snapshot.publications.filter((publication) =>
        selectedBindings.has(
          JSON.stringify([
            publication.runId,
            publication.caseId,
            publication.corpusDigest,
            publication.configurationDigest,
            publication.headDigest,
          ]),
        ),
      ),
      asOfMs: snapshot.asOfMs,
      deadlineMs: snapshot.deadlineMs,
      mappings: selectedMappings,
    });
    const casesByGroup = new Map<string, number>();
    const missingMappingsByGroup = new Map<string, number>();
    for (const run of completed.values()) {
      const groupDisciplineKey = JSON.stringify([run.group, discipline]);
      for (const caseId of run.caseIds) {
        if (!memberships.get(caseId)?.has(discipline)) continue;
        casesByGroup.set(groupDisciplineKey, (casesByGroup.get(groupDisciplineKey) ?? 0) + 1);
        const mapping = snapshot.mappings.find(
          (item) =>
            item.evaluationRunId &&
            item.caseId === caseId &&
            completed.get(item.evaluationRunId) === run,
        );
        if (!mapping) {
          missingMappingsByGroup.set(
            groupDisciplineKey,
            (missingMappingsByGroup.get(groupDisciplineKey) ?? 0) + 1,
          );
        }
      }
    }
    for (const group of report.groups) {
      const runGroup = JSON.stringify([
        group.corpusDigest,
        group.configuration.agent,
        group.configuration.agentVersion,
        group.configuration.preset,
        group.configuration.presetVersion,
        group.configuration.model,
        group.configuration.modelVersion,
      ]);
      const key = JSON.stringify([runGroup, discipline]);
      const caseCount = casesByGroup.get(key) ?? 0;
      if (caseCount === 0) continue;
      groups.push({
        corpusDigest: group.corpusDigest,
        configuration: group.configuration,
        discipline,
        caseCount,
        missingMappingCount: missingMappingsByGroup.get(key) ?? 0,
        pullRequestLatency: group.pullRequestLatency,
        unresolvedMappingCount: group.unresolvedMappingCount,
        unresolvedMappings: group.unresolvedMappings,
      });
    }
  }
  groups.sort(
    (a, b) =>
      compareStrings(a.corpusDigest, b.corpusDigest) ||
      compareStrings(a.configuration.agent, b.configuration.agent) ||
      compareStrings(a.configuration.agentVersion, b.configuration.agentVersion) ||
      compareStrings(a.configuration.preset, b.configuration.preset) ||
      compareStrings(a.configuration.presetVersion, b.configuration.presetVersion) ||
      compareStrings(a.configuration.model, b.configuration.model) ||
      compareStrings(a.configuration.modelVersion, b.configuration.modelVersion) ||
      compareStrings(a.discipline, b.discipline),
  );
  return { version: 1, groups };
}
