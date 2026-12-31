import type { PassiveRoutingRecord } from './passive-routing-record.js';

/** Successful responses from the session-backed dashboard API. */
export interface DashboardSessionResponse {
  readonly tenantId: string;
  readonly user: { readonly id: string; readonly login: string };
  readonly csrf: string;
}

export type DashboardSnapshotResponse =
  | {
      readonly state: 'ready';
      readonly observedAtMs: number;
      readonly servedAtMs: number;
      readonly expiresAtMs: number;
      readonly repositories: readonly {
        readonly repositoryId: string;
        readonly fullName: string;
      }[];
    }
  | { readonly state: 'unavailable'; readonly repositories: readonly [] };

export interface DashboardReview {
  readonly id: string;
  readonly headSha: string;
  readonly status: string;
  readonly decision: string | null;
  readonly pullRequestNumber?: number;
  readonly routing?: PassiveRoutingRecord | null;
}

export interface DashboardReviewsResponse {
  readonly reviews: readonly DashboardReview[];
}
