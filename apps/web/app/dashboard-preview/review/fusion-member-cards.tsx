import { AgentStages, type AgentStagesData } from './agent-stages';

export type FusionMemberRecordView = {
  agentId: string;
  status: 'success' | 'failed' | 'missing';
  findings: readonly { file: string; line?: number }[];
  count: number;
};

const stageStatus = {
  success: 'completed',
  failed: 'failed',
  missing: 'blocked',
} as const satisfies Record<FusionMemberRecordView['status'], AgentStagesData['status']>;

function memberStatusText(member: FusionMemberRecordView) {
  if (member.status === 'missing') return 'No response received; result is unknown.';
  if (member.status === 'failed') return 'Member work failed; no clean result is available.';
  if (member.count === 0) return 'Completed successfully with zero findings.';
  return 'Completed successfully.';
}

/** Present the splitter's ordered per-member records without changing attribution. */
export function FusionMemberCards({ records }: { records: readonly FusionMemberRecordView[] }) {
  return (
    <section aria-label="Fusion member results">
      <h2>Fusion member results</h2>
      {records.map((member) => (
        <div key={member.agentId}>
          <AgentStages
            agent={{
              name: member.agentId,
              status: stageStatus[member.status],
              findingCount: member.status === 'success' ? member.count : null,
              unresolvedCount: member.status === 'success' ? member.count : null,
              steps: [],
            }}
          />
          <p>{memberStatusText(member)}</p>
          {member.findings.length > 0 && (
            <ul aria-label={`${member.agentId} finding locations`}>
              {member.findings.map((finding, index) => (
                <li key={`${finding.file}:${finding.line ?? 'unknown'}:${index}`}>
                  {finding.file}
                  {finding.line === undefined ? '' : `:${finding.line}`}
                </li>
              ))}
            </ul>
          )}
        </div>
      ))}
    </section>
  );
}
