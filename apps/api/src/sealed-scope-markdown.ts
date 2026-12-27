import type { PlannerScopeReadInput, RetainedPlannerScope } from '@ctr/db';

/** Established independently by a trusted approval verifier, never by a preview or seal. */
export interface VerifiedScopeApproval extends PlannerScopeReadInput {
  approved: true;
  draftId: string;
  contentHash: string;
}

export type ScopeReader = (input: PlannerScopeReadInput) => Promise<RetainedPlannerScope | null>;

// Encode HTML and line breaks, then escape Markdown punctuation and autolink punctuation.
function text(value: string): string {
  return value.replace(/[&<>\r\n!"#$%'()*+,\-. :;=?@[\\\]^_`{|}~]/g, (char) => {
    switch (char) {
      case '&':
        return '&amp;';
      case '<':
        return '&lt;';
      case '>':
        return '&gt;';
      case '\n':
        return '&#10;';
      case '\r':
        return '&#13;';
      case ' ':
        return ' ';
      default:
        return `\\${char}`;
    }
  });
}

function sorted<T extends { key: string }>(items: T[], fields: (item: T) => string[]): T[] {
  return [...items].sort((a, b) => {
    const left = [a.key, ...fields(a)];
    const right = [b.key, ...fields(b)];
    for (let i = 0; i < left.length; i++) {
      const order = Buffer.compare(Buffer.from(left[i]!), Buffer.from(right[i]!));
      if (order) return order;
    }
    return 0;
  });
}

/** The caller must authorize the read and independently verify the approval binding. */
export async function downloadSealedScopeMarkdown(
  reader: ScopeReader,
  input: PlannerScopeReadInput,
  approval: VerifiedScopeApproval | null,
): Promise<{ filename: string; content: string } | null> {
  const { tenantId, repositoryId, sessionId, version } = input;
  const binding = approval && { ...approval };
  if (
    !binding ||
    binding.approved !== true ||
    !tenantId ||
    !repositoryId ||
    !sessionId ||
    !Number.isSafeInteger(version) ||
    version < 1 ||
    binding.tenantId !== tenantId ||
    binding.repositoryId !== repositoryId ||
    binding.sessionId !== sessionId ||
    binding.version !== version ||
    !binding.draftId ||
    !/^[a-f0-9]{64}$/.test(binding.contentHash)
  )
    return null;
  const retained = await reader({ tenantId, repositoryId, sessionId, version });
  if (
    !retained ||
    retained.sessionId !== sessionId ||
    retained.version !== version ||
    retained.draftId !== binding.draftId ||
    retained.contentHash !== binding.contentHash
  )
    return null;
  const { scope } = retained;
  const lines = ['# Scope', '', '## Summary', '', text(scope.summary), '', '## Requirements', ''];
  for (const item of sorted(scope.requirements, (x) => [x.description, x.source, x.status])) {
    lines.push(
      `- **${text(item.key)}** — ${text(item.description)}; status: ${text(item.status)}; source: ${text(item.source)}`,
    );
  }
  lines.push('', '## Recommendations', '');
  for (const item of sorted(scope.recommendations, (x) => [x.specialist_id, x.body])) {
    lines.push(
      `- **${text(item.key)}** — ${text(item.body)}; specialist: ${text(item.specialist_id)}`,
    );
  }
  lines.push('', '## Verifier checks', '');
  for (const item of sorted(scope.verifier_checks, (x) => [x.verifier, x.result])) {
    lines.push(`- **${text(item.key)}** — ${text(item.result)}; verifier: ${text(item.verifier)}`);
  }
  return { filename: `scope-v${version}.md`, content: `${lines.join('\n')}\n` };
}
