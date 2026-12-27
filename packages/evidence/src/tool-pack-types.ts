export interface AdmittedToolSnapshot {
  readonly tenantId: string;
  readonly reviewRunId: string;
  readonly headSha: string;
  readonly snapshotId: string;
  readonly contentHash: string;
}
