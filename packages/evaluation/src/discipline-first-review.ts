import { evaluationDocumentDigest } from '@ctr/db';
import type { EvaluationCasePullRequestMapping } from './baseline-cost-evidence.js';
import type { DisciplineCaseAssignment } from './discipline-corpus-metrics.js';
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
const caseIdentity = (runId: string, caseId: string): string => JSON.stringify([runId, caseId]);
const bindingIdentity = (binding: {
  readonly runId: string;
  readonly caseId: string;
  readonly corpusDigest: string;
  readonly configurationDigest: string;
  readonly headDigest: string;
}): string =>
  JSON.stringify([
    binding.runId,
    binding.caseId,
    binding.corpusDigest,
    binding.configurationDigest,
    binding.headDigest,
  ]);

/** Offline first-review evidence grouped by independently assigned discipline. */
export function disciplineFirstReview(
  input: DisciplineFirstReviewInput,
): DisciplineFirstReviewReport {
  evaluationDocumentDigest(input.assignments);
  if (!Array.isArray(input.assignments) || input.assignments.length > 10000) {
    throw new Error('Invalid discipline first-review assignments');
  }

  const memberships = new Map<string, Set<string>>();
  const caseIdsByDiscipline = new Map<string, Set<string>>();
  for (const assignment of input.assignments) {
    if (!assignment || !reference(assignment.caseId) || !reference(assignment.discipline)) {
      throw new Error('Invalid discipline first-review assignments');
    }
    const disciplines = memberships.get(assignment.caseId) ?? new Set<string>();
    if (disciplines.has(assignment.discipline)) {
      throw new Error('Duplicate discipline first-review assignment');
    }
    disciplines.add(assignment.discipline);
    memberships.set(assignment.caseId, disciplines);

    const caseIds = caseIdsByDiscipline.get(assignment.discipline) ?? new Set<string>();
    caseIds.add(assignment.caseId);
    caseIdsByDiscipline.set(assignment.discipline, caseIds);
  }

  // Run the canonical helper once to validate all evidence and mappings, including
  // cases whose independent assignment list has no matching discipline.
  reviewLatencyByPullRequest({
    receipts: input.receipts,
    admissions: input.admissions,
    publications: input.publications,
    asOfMs: input.asOfMs,
    deadlineMs: input.deadlineMs,
    mappings: input.mappings,
  });

  type CompletedRun = {
    runId: string;
    group: string;
    corpusDigest: string;
    configuration: ReviewLatencyByPullRequestReport['groups'][number]['configuration'];
    caseIds: Set<string>;
  };
  const completed = new Map<string, CompletedRun>();
  for (const item of input.receipts) {
    const r = item.receipt;
    if (r.outcome.status !== 'completed') continue;
    const entry = completed.get(r.runId) ?? {
      runId: r.runId,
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

  const completedRunsByCase = new Map<string, CompletedRun[]>();
  for (const run of completed.values()) {
    for (const caseId of run.caseIds) {
      const runs = completedRunsByCase.get(caseId) ?? [];
      runs.push(run);
      completedRunsByCase.set(caseId, runs);
    }
  }
  for (const caseId of memberships.keys()) {
    if (!completedRunsByCase.has(caseId)) {
      throw new Error('Discipline assignment does not match a completed recorded case');
    }
  }

  const mappingsByRunAndCase = new Map<string, EvaluationCasePullRequestMapping>();
  const mappingsByCase = new Map<string, EvaluationCasePullRequestMapping[]>();
  for (const mapping of input.mappings) {
    const key = caseIdentity(mapping.evaluationRunId, mapping.caseId);
    const run = completed.get(mapping.evaluationRunId);
    if (!run || !run.caseIds.has(mapping.caseId) || mappingsByRunAndCase.has(key)) {
      throw new Error('Invalid evaluation case pull-request mapping');
    }
    mappingsByRunAndCase.set(key, mapping);
    const caseMappings = mappingsByCase.get(mapping.caseId) ?? [];
    caseMappings.push(mapping);
    mappingsByCase.set(mapping.caseId, caseMappings);
  }

  const admissionsByCase = new Map<
    string,
    ReviewLatencyByPullRequestInput['admissions'][number][]
  >();
  for (const admission of input.admissions) {
    const caseAdmissions = admissionsByCase.get(admission.caseId) ?? [];
    caseAdmissions.push(admission);
    admissionsByCase.set(admission.caseId, caseAdmissions);
  }

  const publicationsByBinding = new Map<
    string,
    ReviewLatencyByPullRequestInput['publications'][number][]
  >();
  for (const publication of input.publications) {
    const bKey = bindingIdentity(publication);
    const bindingPublications = publicationsByBinding.get(bKey) ?? [];
    bindingPublications.push(publication);
    publicationsByBinding.set(bKey, bindingPublications);
  }

  const disciplines = [...caseIdsByDiscipline.keys()].sort(compareStrings);
  const groups: DisciplineFirstReviewReport['groups'] = [];
  for (const discipline of disciplines) {
    const selectedCaseIds = caseIdsByDiscipline.get(discipline)!;
    const selectedMappings: EvaluationCasePullRequestMapping[] = [];
    const selectedAdmissions: ReviewLatencyByPullRequestInput['admissions'][number][] = [];
    const selectedBindings = new Set<string>();
    for (const caseId of selectedCaseIds) {
      const caseMappings = mappingsByCase.get(caseId);
      if (caseMappings) {
        for (const mapping of caseMappings) selectedMappings.push(mapping);
      }
      const caseAdmissions = admissionsByCase.get(caseId);
      if (caseAdmissions) {
        for (const admission of caseAdmissions) {
          selectedAdmissions.push(admission);
          selectedBindings.add(bindingIdentity(admission));
        }
      }
    }
    const selectedPublications: ReviewLatencyByPullRequestInput['publications'][number][] = [];
    for (const bKey of selectedBindings) {
      const bindingPublications = publicationsByBinding.get(bKey);
      if (bindingPublications) {
        for (const publication of bindingPublications) selectedPublications.push(publication);
      }
    }
    const report = reviewLatencyByPullRequest({
      receipts: input.receipts,
      admissions: selectedAdmissions,
      publications: selectedPublications,
      asOfMs: input.asOfMs,
      deadlineMs: input.deadlineMs,
      mappings: selectedMappings,
    });
    const casesByGroup = new Map<string, number>();
    const missingMappingsByGroup = new Map<string, number>();
    for (const caseId of selectedCaseIds) {
      const runs = completedRunsByCase.get(caseId);
      if (!runs) continue;
      for (const run of runs) {
        const groupDisciplineKey = JSON.stringify([run.group, discipline]);
        casesByGroup.set(groupDisciplineKey, (casesByGroup.get(groupDisciplineKey) ?? 0) + 1);
        if (!mappingsByRunAndCase.has(caseIdentity(run.runId, caseId))) {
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
