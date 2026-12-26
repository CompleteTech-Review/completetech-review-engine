import { createHash } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import { runMockReview } from '../src/pipeline.js';
import {
  composeConsolidatedReview,
  renderDryRunPayload,
  type DiffPositionContext,
} from '../src/publisher.js';
import type { MockReviewResult } from '../src/types.js';

const headSha = 'a'.repeat(40);
const content = 'export const run = (value: string) => eval(value);\nsecond\n';
const fixture = {
  tenantId: 'synthetic-tenant',
  repository: 'synthetic/repo',
  pullRequestNumber: 7,
  headSha,
  files: [{ path: 'src/eval.ts', content }],
};
function context(): DiffPositionContext {
  return {
    snapshot: {
      owner: 'synthetic',
      repo: 'repo',
      pullNumber: 7,
      headSha,
      files: [
        {
          filename: 'src/eval.ts',
          status: 'added',
          sha: createHash('sha1')
            .update(`blob ${Buffer.byteLength(content)}\0`)
            .update(content)
            .digest('hex'),
          additions: 2,
          deletions: 0,
          changes: 2,
          content,
        },
      ],
      diff: `diff --git a/src/eval.ts b/src/eval.ts\n--- /dev/null\n+++ b/src/eval.ts\n@@ -0,0 +1,2 @@\n+${content.trimEnd().replaceAll('\n', '\n+')}\n`,
    },
  };
}
let positionBaseline: MockReviewResult;

async function result(): Promise<MockReviewResult> {
  const base = structuredClone(positionBaseline);
  return {
    ...base,
    findings: base.findings.slice(0, 1).map((finding) => ({
      ...finding,
      evidenceLevel: 'static_tool',
      confidence: 1,
      severity: 'high',
    })),
  };
}

describe('supported dry-run composition with snapshot positions', () => {
  beforeAll(async () => {
    positionBaseline = await runMockReview(fixture);
  });

  it('wires the reviewed SHA, exact path, RIGHT line and multi-line range into the consolidated payload', async () => {
    const base = await result();
    const positioned = {
      ...base,
      findings: base.findings.map((finding) => ({ ...finding, line: 2 })),
    };
    const ctx = {
      ...context(),
      ranges: [{ findingIndex: 0, side: 'RIGHT' as const, startLine: 1 }],
    };
    const payload = composeConsolidatedReview(positioned, ctx);
    expect(payload.review.commit_id).toBe(headSha);
    expect(payload.check.head_sha).toBe(headSha);
    expect(payload.review.comments).toEqual([
      {
        path: 'src/eval.ts',
        line: 2,
        side: 'RIGHT',
        start_line: 1,
        start_side: 'RIGHT',
        body: expect.any(String),
      },
    ]);
    expect(payload.summary.findings).toEqual({ total: 1, inline: 1, summaryOnly: 0 });
    expect(payload.noiseBudget.inlineFindingIds).toEqual([base.findings[0]!.id]);
    expect(payload.writes).toEqual([]);
    const rendered = renderDryRunPayload(positioned, ctx);
    expect(rendered.review).toEqual(payload.review);
    expect(rendered.check).toEqual(payload.check);
    expect(rendered.noiseBudget).toEqual(payload.noiseBudget);
  });

  it('routes explicit old-side multi-line coordinates through the supported composer', async () => {
    const base = await result();
    const ctx = context();
    const old = 'export const old = true;';
    const snapshot = {
      ...ctx.snapshot,
      files: [
        { ...ctx.snapshot.files[0]!, status: 'modified', additions: 1, deletions: 2, changes: 3 },
      ],
      diff: `diff --git a/src/eval.ts b/src/eval.ts\n--- a/src/eval.ts\n+++ b/src/eval.ts\n@@ -1,3 +1,2 @@\n-${old}\n-const oldSecond = true;\n+${content.split('\n')[0]}\n second\n`,
    };
    const payload = composeConsolidatedReview(
      { ...base, findings: [{ ...base.findings[0]!, line: 2 }] },
      { snapshot, ranges: [{ findingIndex: 0, side: 'LEFT', startLine: 1 }] },
    );
    expect(payload.review.comments[0]).toMatchObject({
      path: 'src/eval.ts',
      line: 2,
      side: 'LEFT',
      start_line: 1,
      start_side: 'LEFT',
    });
    expect(payload.summary.findings.inline).toBe(1);
  });
  it.each([
    'missing_snapshot',
    'wrong_sha',
    'wrong_repository',
    'wrong_pr',
    'missing_line',
    'off_diff',
    'wrong_path',
    'stale_finding',
    'malformed_diff',
    'invalid_range',
  ] as const)('routes %s to the summary without a guessed coordinate', async (reason) => {
    const base = await result();
    let ctx: DiffPositionContext | undefined = context();
    let finding = base.findings[0]!;
    if (reason === 'missing_snapshot') ctx = undefined;
    if (reason === 'wrong_sha') ctx = { snapshot: { ...ctx!.snapshot, headSha: 'b'.repeat(40) } };
    if (reason === 'wrong_repository') ctx = { snapshot: { ...ctx!.snapshot, repo: 'other' } };
    if (reason === 'wrong_pr') ctx = { snapshot: { ...ctx!.snapshot, pullNumber: 8 } };
    if (reason === 'missing_line') {
      const { line: _line, ...withoutLine } = finding;
      finding = withoutLine;
    }
    if (reason === 'off_diff') finding = { ...finding, line: 99 };
    if (reason === 'wrong_path') finding = { ...finding, file: 'src/unrelated.ts' };
    if (reason === 'stale_finding') finding = { ...finding, headSha: 'b'.repeat(40) };
    if (reason === 'malformed_diff')
      ctx = { snapshot: { ...ctx!.snapshot, diff: ctx!.snapshot.diff + '+extra\n' } };
    if (reason === 'invalid_range')
      ctx = { ...ctx!, ranges: [{ findingIndex: 0, side: 'RIGHT', startLine: 3 }] };
    const payload = composeConsolidatedReview({ ...base, findings: [finding] }, ctx);
    expect(payload.review.comments).toEqual([]);
    expect(payload.summary.findings).toEqual({ total: 1, inline: 0, summaryOnly: 1 });
    expect(payload.noiseBudget.summaryFindingIds).toEqual([finding.id]);
    expect(payload.review.body).toContain('summary-only 1');
    expect(payload.check.output.text).toBe(payload.review.body);
    expect(payload.writes).toEqual([]);
  });
  it.each([
    [
      'left_context_single',
      'modified',
      'first\nnew\nthird\n',
      1,
      1,
      '@@ -1,3 +1,3 @@\n first\n-old\n+new\n third\n',
      3,
      'LEFT',
      undefined,
    ],
    [
      'left_context_range_end',
      'modified',
      'first\nnew\nthird\n',
      1,
      1,
      '@@ -1,3 +1,3 @@\n first\n-old\n+new\n third\n',
      3,
      'LEFT',
      2,
    ],
    [
      'left_context_range_start',
      'modified',
      'first\nnew\nthird\n',
      1,
      1,
      '@@ -1,3 +1,3 @@\n first\n-old\n+new\n third\n',
      2,
      'LEFT',
      1,
    ],
    [
      'deletion_after_head_eof',
      'modified',
      'first\n',
      0,
      1,
      '@@ -3 +2,0 @@\n-old\n',
      3,
      'LEFT',
      undefined,
    ],
    [
      'deletion_far_past_head_eof',
      'modified',
      'first\n',
      0,
      1,
      '@@ -100 +99,0 @@\n-old\n',
      100,
      'LEFT',
      undefined,
    ],
    [
      'added_missing_prefix',
      'added',
      'first\nsecond\n',
      1,
      0,
      '@@ -1,0 +2 @@\n+second\n',
      2,
      'RIGHT',
      undefined,
    ],
    [
      'added_missing_suffix',
      'added',
      'first\nsecond\n',
      1,
      0,
      '@@ -0,0 +1 @@\n+first\n',
      1,
      'RIGHT',
      undefined,
    ],
    [
      'removed_phantom_prefix',
      'removed',
      null,
      0,
      1,
      '@@ -2 +1,0 @@\n-old\n',
      2,
      'LEFT',
      undefined,
    ],
  ] as const)(
    'falls back to summary for independently reviewed regression %s',
    async (_name, status, head, additions, deletions, hunk, line, side, startLine) => {
      const base = await result();
      const filename = 'src/eval.ts';
      const snapshot = {
        ...context().snapshot,
        files: [
          {
            filename,
            status,
            content: head,
            sha: createHash('sha1')
              .update(`blob ${Buffer.byteLength(head ?? 'old\n')}\0`)
              .update(head ?? 'old\n')
              .digest('hex'),
            additions,
            deletions,
            changes: additions + deletions,
          },
        ],
        diff: `diff --git a/${filename} b/${filename}\n--- ${status === 'added' ? '/dev/null' : `a/${filename}`}\n+++ ${status === 'removed' ? '/dev/null' : `b/${filename}`}\n${hunk}`,
      };
      const payload = composeConsolidatedReview(
        { ...base, findings: [{ ...base.findings[0]!, line }] },
        {
          snapshot,
          ranges: [{ findingIndex: 0, side, ...(startLine === undefined ? {} : { startLine }) }],
        },
      );
      expect(payload.review.comments).toEqual([]);
      expect(payload.summary.findings).toEqual({ total: 1, inline: 0, summaryOnly: 1 });
      expect(payload.noiseBudget.summaryFindingIds).toEqual([base.findings[0]!.id]);
      expect(payload.review.body).toContain('summary-only 1');
      expect(payload.check.output.text).toBe(payload.review.body);
      expect(payload.writes).toEqual([]);
    },
  );
  it.each([
    ['valid_eof_deletion', 'first\n', 0, 1, '@@ -2 +1,0 @@\n-old\n', 2, 'LEFT'],
    [
      'valid_right_context',
      'first\nnew\nthird\n',
      1,
      1,
      '@@ -1,3 +1,3 @@\n first\n-old\n+new\n third\n',
      3,
      'RIGHT',
    ],
  ] as const)(
    'keeps valid reviewed control %s inline',
    async (_name, head, additions, deletions, hunk, line, side) => {
      const base = await result();
      const filename = 'src/eval.ts';
      const snapshot = {
        ...context().snapshot,
        files: [
          {
            filename,
            status: 'modified',
            content: head,
            sha: createHash('sha1')
              .update(`blob ${Buffer.byteLength(head)}\0`)
              .update(head)
              .digest('hex'),
            additions,
            deletions,
            changes: additions + deletions,
          },
        ],
        diff: `diff --git a/${filename} b/${filename}\n--- a/${filename}\n+++ b/${filename}\n${hunk}`,
      };
      const payload = composeConsolidatedReview(
        { ...base, findings: [{ ...base.findings[0]!, line }] },
        { snapshot, ranges: [{ findingIndex: 0, side }] },
      );
      expect(payload.review.comments).toHaveLength(1);
      expect(payload.review.comments[0]).toMatchObject({ path: filename, line, side });
      expect(payload.summary.findings).toEqual({ total: 1, inline: 1, summaryOnly: 0 });
      expect(payload.writes).toEqual([]);
    },
  );
  it.each([
    { file: 'src/eval.ts', line: 99 },
    { file: 'src/unrelated.ts', line: 1 },
  ])('retains off-diff finding $file:$line in the summary and check (#874)', async (location) => {
    const base = await result();
    const finding = { ...base.findings[0]!, ...location, title: 'Off-diff finding sentinel' };
    const payload = composeConsolidatedReview({ ...base, findings: [finding] }, context());
    expect(payload.review.comments).toEqual([]);
    expect(payload.summary.findings).toEqual({ total: 1, inline: 0, summaryOnly: 1 });
    expect(payload.noiseBudget.inlineFindingIds).toEqual([]);
    expect(payload.noiseBudget.summaryFindingIds).toEqual([finding.id]);
    const summary = payload.review.body.split('### Summary-only findings')[1]!;
    expect(summary).toContain(`| ${location.file}:${location.line} | Off-diff finding sentinel |`);
    expect(payload.check.output.text).toBe(payload.review.body);
    expect(payload.writes).toEqual([]);
  });
  it('spends the noise budget only on proven positions and preserves duplicate occurrences', async () => {
    const base = await result();
    const finding = base.findings[0]!;
    const payload = composeConsolidatedReview(
      {
        ...base,
        policy: { ...base.policy, values: { ...base.policy.values, maxInlineComments: 1 } },
        findings: [
          { ...finding, line: 99, confidence: 1 },
          { ...finding, confidence: 0.99 },
          { ...finding, line: 2, confidence: 0.98 },
        ],
      },
      context(),
    );
    expect(payload.review.comments).toHaveLength(1);
    expect(payload.review.comments[0]?.line).toBe(1);
    expect(payload.summary.findings).toEqual({ total: 3, inline: 1, summaryOnly: 2 });
    expect(payload.noiseBudget.inlineFindingIds).toEqual([finding.id]);
    expect(payload.noiseBudget.summaryFindingIds).toEqual([finding.id, finding.id]);
  });
});

describe('offline synthetic suggestions', () => {
  const path = 'src/labels.ts';
  const expected = 'export const count = 1;';
  const replacement = 'export const count = 2;';
  const total = 'export const total = count;';
  const separator = 'export const separator = 0;';
  const label = 'export const label = "new";';
  const content = [expected, total, separator, label, ''].join('\n');
  const snapshot: DiffPositionContext['snapshot'] = {
    owner: 'synthetic',
    repo: 'repo',
    pullNumber: fixture.pullRequestNumber,
    headSha,
    files: [
      {
        filename: path,
        status: 'modified',
        sha: createHash('sha1')
          .update(`blob ${Buffer.byteLength(content)}\0`)
          .update(content)
          .digest('hex'),
        content,
        additions: 3,
        deletions: 3,
        changes: 6,
      },
    ],
    diff: [
      `diff --git a/${path} b/${path}`,
      `--- a/${path}`,
      `+++ b/${path}`,
      '@@ -1,2 +1,2 @@',
      '-export const count = 0;',
      '-export const total = 0;',
      `+${expected}`,
      `+${total}`,
      '@@ -4 +4 @@',
      '-export const label = "old";',
      `+${label}`,
      '',
    ].join('\n'),
  };

  let baseline: MockReviewResult;
  beforeAll(async () => {
    baseline = await runMockReview({ ...fixture, files: [{ path, content }] });
  });

  async function inertResult(line: number): Promise<MockReviewResult> {
    const base = structuredClone(baseline);
    return {
      ...base,
      findings: [
        {
          id: 'synthetic-count',
          fingerprint: 'synthetic-count',
          agentId: 'mock-reviewer',
          title: 'Update count',
          body: 'Use the new count in the example.',
          severity: 'high',
          evidenceLevel: 'static_tool',
          confidence: 1,
          status: 'open',
          file: path,
          line,
          headSha,
        },
      ],
    };
  }

  it.each([
    { label: 'exact replacement', expected, replacement, emits: true },
    { label: 'stale source', expected: 'export const count = 0;', replacement, emits: false },
    { label: 'invalid syntax', expected, replacement: 'export const count = ;', emits: false },
    { label: 'fence delimiter', expected, replacement: '```', emits: false },
    {
      label: 'text changed by publication screening',
      expected,
      replacement: 'export const count = Number(2);',
      emits: false,
    },
  ])('checks $label against the reviewed file', async (candidate) => {
    const payload = composeConsolidatedReview(await inertResult(1), {
      snapshot,
      suggestions: new Map([[0, candidate]]),
    });
    const comment = payload.review.comments[0];
    expect(payload.review.commit_id).toBe(headSha);
    expect(comment).toMatchObject({ path, line: 1, side: 'RIGHT' });
    if (candidate.emits) {
      expect(comment?.body).toContain('\n\n```suggestion\n' + replacement + '\n```');
    } else {
      expect(comment?.body).not.toContain('```suggestion');
    }
    expect(payload.writes).toEqual([]);
  });

  it('formats an exact multi-line replacement inside one right-side hunk', async () => {
    const lines = `${replacement}\n${total}`;
    const payload = renderDryRunPayload(await inertResult(2), {
      snapshot,
      ranges: [{ findingIndex: 0, side: 'RIGHT', startLine: 1 }],
      suggestions: new Map([[0, { expected: `${expected}\n${total}`, replacement: lines }]]),
    });
    expect(payload.review.comments[0]).toMatchObject({
      path,
      start_line: 1,
      start_side: 'RIGHT',
      line: 2,
      side: 'RIGHT',
      body: expect.stringContaining('\n\n```suggestion\n' + lines + '\n```'),
    });
    expect(payload.writes).toEqual([]);
  });

  it('keeps a valid left-side comment free of suggestion markup', async () => {
    const payload = composeConsolidatedReview(await inertResult(1), {
      snapshot,
      ranges: [{ findingIndex: 0, side: 'LEFT' }],
      suggestions: new Map([[0, { expected, replacement }]]),
    });
    expect(payload.review.comments[0]).toMatchObject({ path, line: 1, side: 'LEFT' });
    expect(payload.review.comments[0]?.body).not.toContain('```suggestion');
  });

  it('routes a cross-hunk suggestion to the summary', async () => {
    const base = await inertResult(4);
    expect(composeConsolidatedReview(base, { snapshot }).review.comments[0]).toMatchObject({
      path,
      line: 4,
      side: 'RIGHT',
    });
    const payload = composeConsolidatedReview(base, {
      snapshot,
      ranges: [{ findingIndex: 0, side: 'RIGHT', startLine: 1 }],
      suggestions: new Map([[0, { expected: content.trimEnd(), replacement }]]),
    });
    expect(payload.review.comments).toEqual([]);
    expect(payload.summary.findings).toEqual({ total: 1, inline: 0, summaryOnly: 1 });
  });

  it('uses the validated source when a candidate lookup mutates the caller snapshot', async () => {
    const mutableFile = { ...snapshot.files[0]! };
    const mutableSnapshot = { ...snapshot, files: [mutableFile] };
    const tampered = 'export const count = 99;';
    const suggestions = new Map([[0, { expected: tampered, replacement }]]);
    const get = suggestions.get.bind(suggestions);
    suggestions.get = (index) => {
      mutableFile.content = content.replace(expected, tampered);
      return get(index);
    };
    const payload = composeConsolidatedReview(await inertResult(1), {
      snapshot: mutableSnapshot,
      suggestions,
    });
    expect(payload.review.comments[0]?.body).not.toContain('```suggestion');
    expect(payload.review.comments[0]).toMatchObject({ path, line: 1, side: 'RIGHT' });
  });

  it.each(['suggestions', 'get'])(
    'retains the ordinary comment when the %s accessor fails',
    async (property) => {
      const source = await inertResult(1);
      const ordinary = composeConsolidatedReview(source, { snapshot }).review.comments;
      expect(ordinary).toHaveLength(1);
      const suggestions = new Map([[0, { expected, replacement }]]);
      const input = { snapshot, suggestions };
      Object.defineProperty(property === 'get' ? suggestions : input, property, {
        get() {
          throw new Error('unavailable');
        },
      });
      expect(composeConsolidatedReview(source, input).review.comments).toEqual(ordinary);
    },
  );

  it('omits a suggestion when candidate lookup fails', async () => {
    const suggestions = new Map<number, { expected: string; replacement: string }>();
    suggestions.get = () => {
      throw new Error('unavailable');
    };
    const payload = composeConsolidatedReview(await inertResult(1), { snapshot, suggestions });
    expect(payload.review.comments[0]?.body).not.toContain('```suggestion');
  });

  it('omits a suggestion when a candidate field cannot be read', async () => {
    const candidate = {
      get expected(): string {
        throw new Error('unavailable');
      },
      replacement,
    };
    const payload = composeConsolidatedReview(await inertResult(1), {
      snapshot,
      suggestions: new Map([[0, candidate]]),
    });
    expect(payload.review.comments[0]?.body).not.toContain('```suggestion');
  });

  it('routes a stale snapshot to the summary even when source text matches', async () => {
    const payload = composeConsolidatedReview(await inertResult(1), {
      snapshot: { ...snapshot, headSha: 'b'.repeat(40) },
      suggestions: new Map([[0, { expected, replacement }]]),
    });
    expect(payload.review.comments).toEqual([]);
    expect(payload.summary.findings).toEqual({ total: 1, inline: 0, summaryOnly: 1 });
  });
});
