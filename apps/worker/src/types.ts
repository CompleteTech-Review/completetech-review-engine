export interface ReviewWorkflowInput {
  readonly tenantId: string;
  readonly repository: string;
  readonly pullRequestNumber: number;
  readonly headSha: string;
  /** UUID admitted by a trusted server producer; only used in explicit mock mode. */
  readonly persistedRunId?: string;
}

export interface PreparedReview {
  readonly reviewId: string;
  readonly headSha: string;
  readonly agentCount: number;
  readonly persisted?: {
    readonly runId: string;
    readonly tenantId: string;
    readonly repository: string;
    readonly pullRequestNumber: number;
    readonly headSha: string;
  };
}

export interface ReviewWorkflowResult {
  readonly reviewId: string;
  readonly headSha: string;
  readonly status: 'incomplete' | 'completed' | 'failed' | 'cancelled' | 'timed_out';
  readonly reason?: string;
  readonly decision?: 'blocking' | 'non_blocking' | 'incomplete';
  readonly evidenceDigest?: string;
  readonly persistedRunId?: string;
  readonly replayed?: boolean;
}
