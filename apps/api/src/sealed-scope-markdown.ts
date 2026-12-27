import type { PlannerScopeReadInput, RetainedPlannerScope } from '@ctr/db';

/** Established independently by a trusted approval verifier, never by a preview or seal. */
export interface VerifiedScopeApproval extends PlannerScopeReadInput {
  approved: true;
  draftId: string;
  contentHash: string;
}

export type ScopeReader = (input: PlannerScopeReadInput) => Promise<RetainedPlannerScope | null>;

function unicodeLabel(char: string): string {
  return `[U+${char.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}]`;
}

// Escape literal text separately so generated labels keep their reserved prefix.
function formatKey(value: string): string {
  // Compare against NFC only for display. Distinct stored keys can normalize alike.
  if (value !== value.normalize('NFC')) return Array.from(value, unicodeLabel).join('');
  return value
    .split(/([\s\p{Cc}\p{Default_Ignorable_Code_Point}]+)/u)
    .map((part, index, parts) => {
      if (index % 2 === 0) return text(part);
      if (part === ' ' && parts[index - 1] && parts[index + 1]) return part;
      return Array.from(part, unicodeLabel).join('');
    })
    .join('');
}

// Encode HTML and line breaks, then escape Markdown punctuation and autolink punctuation.
function text(value: string): string {
  const leading = value.match(/^[ \t]+/)?.[0] ?? '';
  const prefix = leading.replace(/[ \t]/g, (char) => (char === ' ' ? '&#32;' : '&#9;'));
  return (
    prefix +
    value
      .slice(leading.length)
      // Reserve a single plus for generated labels even after CommonMark removes escapes.
      .replaceAll('[U+', '[U++')
      .replace(/[\p{Bidi_Control}\p{Cc}&<>!"#$%'()*+,\-.:;=?@[\\\]^_`{|}~]/gu, (char) => {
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
          case '\t':
            return char;
          default:
            if (/[\p{Cc}\p{Bidi_Control}]/u.test(char)) return unicodeLabel(char);
            return `\\${char}`;
        }
      })
  );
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
  const lines = [
    '# Scope',
    '',
    `Interview ID: ${text(scope.interview_id)}`,
    '',
    '## Summary',
    '',
    text(scope.summary),
    '',
    '## Requirements',
    '',
  ];
  for (const item of sorted(scope.requirements, (x) => [x.description, x.source, x.status])) {
    lines.push(
      `- **${formatKey(item.key)}**`,
      `  - **Description:** ${text(item.description)}`,
      `  - **Status:** ${text(item.status)}`,
      `  - **Source:** ${text(item.source)}`,
    );
  }
  lines.push('', '## Recommendations', '');
  for (const item of sorted(scope.recommendations, (x) => [x.specialist_id, x.body])) {
    lines.push(
      `- **${formatKey(item.key)}**`,
      `  - **Body:** ${text(item.body)}`,
      `  - **Specialist:** ${formatKey(item.specialist_id)}`,
    );
  }
  lines.push('', '## Verifier checks', '');
  for (const item of sorted(scope.verifier_checks, (x) => [x.verifier, x.result])) {
    lines.push(
      `- **${formatKey(item.key)}**`,
      `  - **Result:** ${text(item.result)}`,
      `  - **Verifier:** ${formatKey(item.verifier)}`,
    );
  }
  return { filename: `scope-v${version}.md`, content: `${lines.join('\n')}\n` };
}
