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

const whitespaceRun = /([\s\p{Cc}\p{Default_Ignorable_Code_Point}]+)/gu;

// Escape literal text separately so generated labels keep their reserved prefix.
function formatKey(value: string): string {
  // Compare against NFC only for display. Distinct stored keys can normalize alike.
  if (value !== value.normalize('NFC')) return Array.from(value, unicodeLabel).join('');
  return value
    .split(whitespaceRun)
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
      .replace(
        /[\p{Default_Ignorable_Code_Point}\p{Cc}&<>!"#$%'()*+,\-.:;=?@[\\\]^_`{|}~]/gu,
        (char) => {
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
              if (/[\p{Cc}\p{Default_Ignorable_Code_Point}]/u.test(char)) return unicodeLabel(char);
              return `\\${char}`;
          }
        },
      )
  );
}

// Resolve overlaps before escaping so an earlier, shorter key cannot hide a longer one.
function resultText(value: string, keys: string[]): string {
  const byLength = new Map<number, string[]>();
  for (const key of new Set(keys)) {
    if (!key || key.length > value.length) continue;
    const group = byLength.get(key.length) ?? [];
    group.push(key);
    byLength.set(key.length, group);
  }
  // Do not split a literal label prefix across independently escaped fragments.
  const insideLabelPrefix = (position: number) =>
    (value[position - 1] === '[' && value.slice(position, position + 2) === 'U+') ||
    (value.slice(position - 2, position) === '[U' && value[position] === '+');
  // Record the furthest end at each start so even heavily overlapping references
  // can be swept once, without revisiting every character of each rejected match.
  const referenceEnds = new Uint32Array(value.length);
  const nonNfcEnds = new Uint32Array(value.length);
  const occupied = new Uint8Array(value.length);
  const labels = new Uint8Array(value.length);
  for (const [length, group] of [...byLength].sort(([a], [b]) => b - a)) {
    const matches: { start: number; nonNfc: boolean }[] = [];
    for (const key of group) {
      const nonNfc = key !== key.normalize('NFC');
      for (let i = value.indexOf(key); i !== -1; i = value.indexOf(key, i + 1)) {
        const end = i + length;
        if (insideLabelPrefix(i) || insideLabelPrefix(end)) continue;
        matches.push({ start: i, nonNfc });
        referenceEnds[i] = Math.max(referenceEnds[i]!, end);
        if (nonNfc) nonNfcEnds[i] = Math.max(nonNfcEnds[i]!, end);
      }
    }
    // Break ties left to right, independently of the order of the retained items.
    for (const { start, nonNfc } of matches.sort((a, b) => a.start - b.start)) {
      const end = start + length;
      // Every accepted span is at least this long, so an overlap covers an endpoint.
      const overlaps = occupied[start] || occupied[end - 1];
      if (!overlaps) labels.fill(Number(nonNfc), start, end);
      // Preserve significant edge spaces unless a winning key owns them.
      if (!occupied[start] && value[start] === ' ') labels[start] = 1;
      if (!occupied[end - 1] && value[end - 1] === ' ') labels[end - 1] = 1;
      if (!overlaps) occupied.fill(1, start, end);
    }
  }

  // Preserve the original spelling of uncovered non-NFC fragments, even if a
  // fragment on its own (such as a lone combining mark) is already NFC.
  let referenceEnd = 0;
  let nonNfcEnd = 0;
  for (let i = 0; i < value.length; i++) {
    referenceEnd = Math.max(referenceEnd, referenceEnds[i]!);
    nonNfcEnd = Math.max(nonNfcEnd, nonNfcEnds[i]!);
    if (!occupied[i] && i < nonNfcEnd) labels[i] = 1;
    if (i < referenceEnd) occupied[i] = 1;
  }

  // Unicode matching keeps supplementary characters intact while returning
  // offsets in the same UTF-16 units as indexOf and slice.
  for (const { index, 0: run } of value.matchAll(whitespaceRun)) {
    const end = index + run.length;
    if (run !== ' ' && occupied.subarray(index, end).includes(1)) labels.fill(1, index, end);
  }

  let result = '';
  let plainStart = 0;
  for (let start = 0; start < value.length;) {
    if (!labels[start]) {
      start++;
      continue;
    }
    let end = start + 1;
    while (labels[end]) end++;
    result +=
      text(value.slice(plainStart, start)) +
      Array.from(value.slice(start, end), unicodeLabel).join('');
    plainStart = end;
    start = end;
  }
  return result + text(value.slice(plainStart));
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
  const keys = [...scope.requirements, ...scope.recommendations, ...scope.verifier_checks].map(
    (item) => item.key,
  );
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
      `  - **Result:** ${resultText(item.result, keys)}`,
      `  - **Verifier:** ${formatKey(item.verifier)}`,
    );
  }
  return { filename: `scope-v${version}.md`, content: `${lines.join('\n')}\n` };
}
