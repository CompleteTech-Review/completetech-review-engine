interface ExpectedPublicationIdentity {
  tenantId: string;
  repository: string;
  pullRequestNumber: number;
  runId: string;
  headSha: string;
}

export function assertStoredPublication(
  evidence: unknown,
  expected: ExpectedPublicationIdentity,
): void;
