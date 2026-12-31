import { describe, expect, it } from 'vitest';

type Provenance =
  | { readonly status: 'verified'; readonly source: string; readonly revision: string }
  | { readonly status: 'unverified'; readonly reason: string };

type ReviewLabel =
  | {
      readonly kind: 'finding';
      readonly severity: 'blocker' | 'high' | 'medium';
      readonly title: string;
    }
  | { readonly kind: 'clean' }
  | { readonly kind: 'unsupported'; readonly label: string };

interface PublicReviewExample {
  readonly id: string;
  readonly base: { readonly revision: string; readonly files: Readonly<Record<string, string>> };
  readonly head: { readonly revision: string; readonly files: Readonly<Record<string, string>> };
  readonly path: string;
  readonly changedLines: readonly number[];
  readonly comment?: { readonly body: string; readonly line?: number };
  readonly label: ReviewLabel;
  readonly provenance: Provenance;
}

type AdapterOutcome =
  | {
      readonly status: 'scoreable';
      readonly expected: readonly {
        readonly path: string;
        readonly line?: number;
        readonly severity?: 'blocker' | 'high' | 'medium';
        readonly title?: string;
      }[];
    }
  | { readonly status: 'excluded'; readonly reason: string };

// Contract sketch only: a future adapter must preserve exclusion explicitly.
function classify(example: PublicReviewExample): AdapterOutcome {
  if (example.provenance.status !== 'verified')
    return { status: 'excluded', reason: 'provenance_unverified' };
  if (example.label.kind === 'unsupported')
    return { status: 'excluded', reason: `unsupported_label:${example.label.label}` };
  if (example.label.kind === 'clean') return { status: 'scoreable', expected: [] };
  if (
    example.comment?.line === undefined ||
    !example.changedLines.includes(example.comment.line) ||
    !example.path
  )
    return { status: 'excluded', reason: 'finding_not_locatable_on_changed_line' };
  return {
    status: 'scoreable',
    expected: [{ path: example.path, line: example.comment.line, ...example.label }],
  };
}

const provenance = {
  status: 'verified',
  source: 'fictional://review-set',
  revision: 'fictional-r1',
} as const;
const base = { revision: 'fictional-base', files: { 'src/item.ts': 'const item = 1;\n' } } as const;
const head = { revision: 'fictional-head', files: { 'src/item.ts': 'const item = 2;\n' } } as const;

const locatableFinding: PublicReviewExample = {
  id: 'fictional-finding',
  base,
  head,
  path: 'src/item.ts',
  changedLines: [1],
  comment: { body: 'Handle the boundary case.', line: 1 },
  label: { kind: 'finding', severity: 'high', title: 'Handle the boundary case' },
  provenance,
};
const cleanCase: PublicReviewExample = {
  id: 'fictional-clean',
  base,
  head,
  path: 'src/item.ts',
  changedLines: [1],
  label: { kind: 'clean' },
  provenance,
};
const discussionWithoutChangedLine: PublicReviewExample = {
  id: 'fictional-discussion',
  base,
  head,
  path: 'src/item.ts',
  changedLines: [1],
  comment: { body: 'Could we discuss this design?', line: 8 },
  label: { kind: 'finding', severity: 'medium', title: 'Design discussion' },
  provenance,
};
const lackingProvenance: PublicReviewExample = {
  id: 'fictional-no-provenance',
  base,
  head,
  path: 'src/item.ts',
  changedLines: [1],
  label: { kind: 'clean' },
  provenance: { status: 'unverified', reason: 'revision and rights not established' },
};
const unsupportedLabel: PublicReviewExample = {
  id: 'fictional-unsupported',
  base,
  head,
  path: 'src/item.ts',
  changedLines: [1],
  label: { kind: 'unsupported', label: 'helpful-but-not-actionable' },
  provenance,
};

describe('public benchmark adapter contract sketch', () => {
  it('represents a locatable finding and an explicitly clean case', () => {
    expect(classify(locatableFinding)).toEqual({
      status: 'scoreable',
      expected: [
        {
          path: 'src/item.ts',
          line: 1,
          kind: 'finding',
          severity: 'high',
          title: 'Handle the boundary case',
        },
      ],
    });
    expect(classify(cleanCase)).toEqual({ status: 'scoreable', expected: [] });
  });

  it('excludes discussion without a changed line and cases without provenance', () => {
    expect(classify(discussionWithoutChangedLine)).toMatchObject({ status: 'excluded' });
    expect(classify(lackingProvenance)).toEqual({
      status: 'excluded',
      reason: 'provenance_unverified',
    });
  });

  it('keeps unsupported labels out of the score denominator instead of counting them clean', () => {
    const outcome = classify(unsupportedLabel);
    expect(outcome).toEqual({
      status: 'excluded',
      reason: 'unsupported_label:helpful-but-not-actionable',
    });
    expect(outcome.status === 'scoreable' ? outcome.expected.length === 0 : false).toBe(false);
  });
});
