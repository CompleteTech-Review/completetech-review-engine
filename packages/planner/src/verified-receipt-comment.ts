import {
  projectPartialWriteReceipt,
  type ReceiptBinding,
  type ReceiptEvidence,
} from './partial-write-receipt.js';
import type { DiffEntry, ObjectKey } from './plan-object-diff.js';

type Kind = 'issue' | 'label' | 'milestone' | 'sub_issue' | 'blocked_by';
export type CommentInput = Readonly<{
  binding: ReceiptBinding;
  approvedBinding: ReceiptBinding;
  plan: readonly DiffEntry[];
  evidence: readonly ReceiptEvidence[];
  approvedCounts: Readonly<Record<Kind, number>>;
  issueNumbers: readonly Readonly<{ key: ObjectKey; number: number }>[];
  ready: number;
  projectUrl: string;
  firstViewUrl: string;
}>;

function hasUnsafeLinkCharacters(value: string): boolean {
  return (
    /[\s<>()[\]\\`]/u.test(value) ||
    [...value].some((character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127)
  );
}

function safeUrl(value: string): string {
  if (typeof value !== 'string' || hasUnsafeLinkCharacters(value)) throw new Error('unsafe link');
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error('unsafe link');
  }
  if (url.protocol !== 'https:' || !url.hostname || url.username || url.password)
    throw new Error('unsafe link');
  // URL parsing can decode Markdown delimiters in the hostname.
  if (hasUnsafeLinkCharacters(url.href)) throw new Error('unsafe link');
  return url.href.replaceAll('&', '&amp;');
}

function ranges(numbers: number[]): string {
  const sorted = [...numbers].sort((a, b) => a - b);
  const parts: string[] = [];
  for (let i = 0; i < sorted.length; i++) {
    const start = sorted[i]!;
    let end = start;
    while (i + 1 < sorted.length && sorted[i + 1] === end + 1) end = sorted[++i]!;
    parts.push(start === end ? `#${start}` : `#${start}–#${end}`);
  }
  return parts.length ? parts.join(', ') : 'none';
}

/** Render only a complete, caller-authenticated approved plan and its readback evidence. */
export function renderVerifiedReceiptComment(input: CommentInput): string {
  const { binding, approvedBinding, plan, evidence, approvedCounts, issueNumbers, ready } = input;
  if (
    !binding ||
    !approvedBinding ||
    binding.repository !== approvedBinding.repository ||
    binding.session !== approvedBinding.session ||
    binding.version !== approvedBinding.version ||
    binding.digest !== approvedBinding.digest
  )
    throw new Error('approved binding mismatch');
  const receipt = projectPartialWriteReceipt(binding, plan, evidence);
  if (
    receipt.firstUnresolved ||
    receipt.pending.length ||
    receipt.remaining.length ||
    receipt.verified.length !== plan.length
  )
    throw new Error('incomplete readback');
  const counts: Record<Kind, number> = {
    issue: 0,
    label: 0,
    milestone: 0,
    sub_issue: 0,
    blocked_by: 0,
  };
  const issues = new Set<ObjectKey>();
  for (const object of receipt.verified) {
    const kind = object.key.slice(0, object.key.indexOf(':')) as Kind;
    counts[kind]++;
    if (kind === 'issue') issues.add(object.key);
  }
  for (const kind of Object.keys(counts) as Kind[]) {
    if (
      !approvedCounts ||
      !Number.isSafeInteger(approvedCounts[kind]) ||
      approvedCounts[kind] < 0 ||
      approvedCounts[kind] !== counts[kind]
    )
      throw new Error('approved counts mismatch');
  }
  if (!Array.isArray(issueNumbers) || issueNumbers.length !== issues.size)
    throw new Error('issue coverage mismatch');
  const keys = new Set<ObjectKey>();
  const numbers = new Set<number>();
  for (const item of issueNumbers) {
    if (
      !item ||
      !issues.has(item.key) ||
      keys.has(item.key) ||
      !Number.isSafeInteger(item.number) ||
      item.number <= 0 ||
      numbers.has(item.number)
    )
      throw new Error('invalid issue number');
    keys.add(item.key);
    numbers.add(item.number);
  }
  if (!Number.isSafeInteger(ready) || ready < 0 || ready > issues.size)
    throw new Error('invalid readiness');
  const project = safeUrl(input.projectUrl);
  const view = safeUrl(input.firstViewUrl);
  return [
    '## Planning complete',
    '',
    `Created: ${receipt.counts.create}; Updated: ${receipt.counts.update}; Reused unchanged: ${receipt.counts.no_op}`,
    `Issues: ${counts.issue}; Labels: ${counts.label}; Milestones: ${counts.milestone}`,
    `Sub-issue links: ${counts.sub_issue}; Blocked-by links: ${counts.blocked_by}`,
    `Issue numbers: ${ranges([...numbers])}`,
    `Ready issues: ${ready} of ${counts.issue}`,
    `[Project](${project}) · [First view](${view})`,
  ].join('\n');
}
