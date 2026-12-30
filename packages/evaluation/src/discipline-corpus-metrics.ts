import {
  evaluationDocumentDigest,
  type EvaluationCaseResult,
  type EvaluationMetrics,
} from '@ctr/db';
import { aggregateEvaluationScores } from './scoring.js';

export interface DisciplineCorpusIdentity {
  readonly id: string;
  readonly revision: string;
  readonly digest: string;
}

export interface DisciplineCaseAssignment {
  readonly caseId: string;
  readonly discipline: string;
}

export interface DisciplineCorpusMetricsInput {
  readonly corpus: DisciplineCorpusIdentity;
  /** Trusted labels, independently supplied from scored case results. */
  readonly assignments: readonly DisciplineCaseAssignment[];
  readonly results: readonly EvaluationCaseResult[];
}

export interface DisciplineCorpusMetricsReport {
  readonly version: 1;
  readonly corpus: DisciplineCorpusIdentity;
  readonly disciplines: readonly {
    readonly discipline: string;
    readonly caseCount: number;
    readonly metrics: EvaluationMetrics;
  }[];
}

function invalid(): never {
  throw new Error('Invalid discipline corpus metrics input');
}

function reference(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._/-]{0,127}$/.test(value);
}

/** Score each trusted discipline membership independently against existing case results. */
export function disciplineCorpusMetrics(
  input: DisciplineCorpusMetricsInput,
): DisciplineCorpusMetricsReport {
  try {
    evaluationDocumentDigest(input);
  } catch {
    invalid();
  }
  if (
    !input ||
    !input.corpus ||
    !reference(input.corpus.id) ||
    !reference(input.corpus.revision) ||
    typeof input.corpus.digest !== 'string' ||
    !/^[0-9a-f]{64}$/.test(input.corpus.digest) ||
    !Array.isArray(input.assignments) ||
    !Array.isArray(input.results) ||
    input.assignments.length < 1 ||
    input.assignments.length > 32 ||
    input.results.length < 1 ||
    input.results.length > 32
  )
    invalid();

  const byCase = new Map<string, string>();
  for (const assignment of input.assignments) {
    if (
      !assignment ||
      !reference(assignment.caseId) ||
      !reference(assignment.discipline) ||
      byCase.has(assignment.caseId)
    )
      invalid();
    byCase.set(assignment.caseId, assignment.discipline);
  }
  const grouped = new Map<string, EvaluationCaseResult[]>();
  const resultIds = new Set<string>();
  for (const result of input.results) {
    if (!result || !reference(result.caseId) || resultIds.has(result.caseId)) invalid();
    const discipline = byCase.get(result.caseId);
    if (!discipline) invalid();
    resultIds.add(result.caseId);
    const group = grouped.get(discipline) ?? [];
    group.push(result);
    grouped.set(discipline, group);
  }
  if (resultIds.size !== byCase.size || [...byCase.keys()].some((id) => !resultIds.has(id)))
    invalid();

  return Object.freeze({
    version: 1,
    corpus: Object.freeze({ ...input.corpus }),
    disciplines: Object.freeze(
      [...grouped.entries()]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([discipline, results]) =>
          Object.freeze({
            discipline,
            caseCount: results.length,
            metrics: aggregateEvaluationScores(results),
          }),
        ),
    ),
  });
}
