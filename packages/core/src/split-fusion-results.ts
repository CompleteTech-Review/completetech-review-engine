import { z } from 'zod';
import { FindingSchema, type Finding } from './findings.js';

const agentId = z.string().min(1);
const inputSchema = z.strictObject({
  members: z.array(agentId).min(1),
  headSha: z.string().regex(/^[0-9a-f]{40}$/),
  results: z.array(z.strictObject({ agentId, status: z.enum(['success', 'failed']) })),
  findings: z.array(z.strictObject({ owner: agentId, finding: FindingSchema })),
});

export interface FusionMemberRecord {
  agentId: string;
  status: 'success' | 'failed' | 'missing';
  findings: Finding[];
  count: number;
}

/** Project an already authorized group response using its trusted ordered membership. */
export function splitFusionResults(input: unknown): FusionMemberRecord[] {
  const parsed = inputSchema.parse(input);
  const members = new Set(parsed.members);
  if (members.size !== parsed.members.length) throw new Error('Duplicate member');

  const statuses = new Map<string, 'success' | 'failed'>();
  for (const result of parsed.results) {
    if (!members.has(result.agentId)) throw new Error('Unknown member result');
    if (statuses.has(result.agentId)) throw new Error('Duplicate member result');
    statuses.set(result.agentId, result.status);
  }
  for (const { owner, finding } of parsed.findings) {
    if (!members.has(owner)) throw new Error('Unknown finding owner');
    if (finding.agentId !== owner) throw new Error('Finding agent does not match owner');
    if (finding.headSha !== parsed.headSha) throw new Error('Finding head does not match');
    if (statuses.get(owner) !== 'success') throw new Error('Finding owner did not succeed');
  }

  const grouped = new Map(parsed.members.map((member) => [member, [] as Finding[]]));
  for (const { owner, finding } of parsed.findings) grouped.get(owner)!.push(finding);
  return parsed.members.map((member) => {
    const findings = grouped.get(member)!;
    return {
      agentId: member,
      status: statuses.get(member) ?? 'missing',
      findings,
      count: findings.length,
    };
  });
}
