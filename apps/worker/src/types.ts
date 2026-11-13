export interface ReviewWorkflowInput {
  readonly tenantId: string;
  readonly repository: string;
  readonly pullRequestNumber: number;
  readonly headSha: string;
}

export interface PreparedReview {
  readonly reviewId: string;
  readonly headSha: string;
  readonly agentCount: number;
}

export interface ReviewWorkflowResult {
  readonly reviewId: string;
  readonly headSha: string;
  readonly status: 'incomplete';
  readonly reason: 'review_execution_not_configured';
}
