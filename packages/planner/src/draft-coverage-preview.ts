import type { CoverageTask } from './plan-coverage.js';
import type { RecommendationDraft, RecommendationSelection } from './recommendation-decisions.js';
import { projectRecommendationTaskTrace } from './recommendation-task-trace.js';

export interface DraftCoveragePreview {
  readonly version: string;
  readonly digest: string;
  readonly excerpt: string;
  readonly coverage: ReturnType<typeof projectRecommendationTaskTrace>['coverage'];
  readonly acceptedRecommendationTasks: ReturnType<
    typeof projectRecommendationTaskTrace
  >['acceptedRecommendationTasks'];
}

/**
 * Render an offline draft coverage excerpt bound to the verified draft version
 * and digest. Does not accept a caller-supplied success flag, include raw
 * requirement or answer text, post comments, or authorize approvals.
 */
export function previewDraftCoverage(
  draft: RecommendationDraft,
  selection: RecommendationSelection,
  tasks: readonly CoverageTask[],
): DraftCoveragePreview {
  const trace = projectRecommendationTaskTrace(draft, selection, tasks);
  if (/[\r\n]/u.test(trace.version)) {
    throw new Error('draft version must not contain newlines');
  }
  const excerpt = [
    `Draft version: ${trace.version}`,
    `Draft digest: ${trace.digest}`,
    trace.coverage.summary,
  ].join('\n');

  return {
    version: trace.version,
    digest: trace.digest,
    excerpt,
    coverage: trace.coverage,
    acceptedRecommendationTasks: trace.acceptedRecommendationTasks,
  };
}
