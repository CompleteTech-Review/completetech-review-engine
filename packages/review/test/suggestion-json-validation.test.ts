import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { runMockReview } from '../src/pipeline.js';
import { renderDryRunPayload, type DiffPositionContext } from '../src/publisher.js';

const headSha = 'd'.repeat(40);
const repository = 'synthetic/json-suggestions';
const pullRequestNumber = 19;

function blobSha(content: string): string {
  return createHash('sha1')
    .update(`blob ${Buffer.byteLength(content)}\0`)
    .update(content)
    .digest('hex');
}

function makeSnapshot(filename: string, content: string, snapshotHeadSha = headSha) {
  const lines = content.replace(/\n$/, '').split('\n');
  const diff = [
    `diff --git a/${filename} b/${filename}`,
    '--- /dev/null',
    `+++ b/${filename}`,
    `@@ -0,0 +1,${lines.length} @@`,
    ...lines.map((line) => `+${line}`),
  ].join('\n');

  return {
    owner: 'synthetic',
    repo: 'json-suggestions',
    pullNumber: pullRequestNumber,
    headSha: snapshotHeadSha,
    files: [
      {
        filename,
        status: 'added' as const,
        sha: blobSha(content),
        additions: lines.length,
        deletions: 0,
        changes: lines.length,
        content,
      },
    ],
    diff,
  };
}

async function reviewResult(file: string, content: string, line: number) {
  const base = await runMockReview({
    tenantId: 'synthetic-json',
    repository,
    pullRequestNumber,
    headSha,
    files: [{ path: file, content }],
  });
  return {
    ...base,
    findings: [
      {
        id: 'json-finding-1',
        fingerprint: 'json-fingerprint-1',
        agentId: 'synthetic-check',
        title: 'Adjust JSON value',
        body: 'Validate prospective JSON syntax before rendering a suggestion.',
        severity: 'high' as const,
        evidenceLevel: 'static_tool' as const,
        confidence: 1,
        file,
        line,
        status: 'open' as const,
        headSha,
      },
    ],
    policy: {
      ...base.policy,
      values: { ...base.policy.values, maxInlineComments: 4 },
    },
  };
}

describe('strict JSON suggestion validation via renderDryRunPayload', () => {
  it('accepts a valid multiline edit in a strict .json file', async () => {
    const file = 'config/settings.json';
    const content = ['{', '  "alpha": 1,', '  "beta": 2,', '  "gamma": 3', '}'].join('\n') + '\n';
    const expected = '  "alpha": 1,\n  "beta": 2,';
    const replacement = '  "alpha": 10,\n  "beta": 20,';

    const result = await reviewResult(file, content, 3);
    const context: DiffPositionContext = {
      snapshot: makeSnapshot(file, content),
      ranges: [{ findingIndex: 0, side: 'RIGHT', startLine: 2 }],
      suggestions: new Map([[0, { expected, replacement }]]),
    };

    const payload = renderDryRunPayload(result, context);
    expect(payload.writes).toEqual([]);
    expect(payload.review.comments).toHaveLength(1);
    expect(payload.review.comments[0]).toMatchObject({
      path: file,
      start_line: 2,
      start_side: 'RIGHT',
      line: 3,
      side: 'RIGHT',
    });
    expect(payload.review.comments[0]?.body).toContain(
      '\n\n```suggestion\n' + replacement + '\n```',
    );
  });

  it('rejects a deletion that leaves a trailing comma and keeps the ordinary comment', async () => {
    const file = 'config/settings.json';
    const content = ['{', '  "alpha": 1,', '  "beta": 2', '}'].join('\n') + '\n';

    const result = await reviewResult(file, content, 3);
    const payload = renderDryRunPayload(result, {
      snapshot: makeSnapshot(file, content),
      suggestions: new Map([[0, { expected: '  "beta": 2', replacement: '' }]]),
    });

    expect(payload.writes).toEqual([]);
    expect(payload.review.comments).toHaveLength(1);
    expect(payload.review.comments[0]).toMatchObject({ path: file, line: 3, side: 'RIGHT' });
    expect(payload.review.comments[0]?.body).not.toContain('```suggestion');
  });

  it('accepts a deletion that preserves valid JSON syntax', async () => {
    const file = 'config/settings.json';
    const content = ['{', '  "alpha": 1,', '  "beta": 2,', '  "gamma": 3', '}'].join('\n') + '\n';

    const result = await reviewResult(file, content, 2);
    const payload = renderDryRunPayload(result, {
      snapshot: makeSnapshot(file, content),
      suggestions: new Map([[0, { expected: '  "alpha": 1,', replacement: '' }]]),
    });

    expect(payload.writes).toEqual([]);
    expect(payload.review.comments).toHaveLength(1);
    expect(payload.review.comments[0]?.body).toContain('\n\n```suggestion\n```');
  });

  it('rejects broken escaping and keeps the ordinary comment', async () => {
    const file = 'config/settings.json';
    const content = ['{', '  "label": "ok"', '}'].join('\n') + '\n';

    const result = await reviewResult(file, content, 2);
    const payload = renderDryRunPayload(result, {
      snapshot: makeSnapshot(file, content),
      suggestions: new Map([[0, { expected: '  "label": "ok"', replacement: '  "label": "\\q"' }]]),
    });

    expect(payload.writes).toEqual([]);
    expect(payload.review.comments).toHaveLength(1);
    expect(payload.review.comments[0]?.body).not.toContain('```suggestion');
  });

  it('rejects unescaped quotes producing invalid JSON and keeps the ordinary comment', async () => {
    const file = 'config/settings.json';
    const content = ['{', '  "label": "ok"', '}'].join('\n') + '\n';

    const result = await reviewResult(file, content, 2);
    const payload = renderDryRunPayload(result, {
      snapshot: makeSnapshot(file, content),
      suggestions: new Map([
        [0, { expected: '  "label": "ok"', replacement: '  "label": "bad"quote"' }],
      ]),
    });

    expect(payload.writes).toEqual([]);
    expect(payload.review.comments).toHaveLength(1);
    expect(payload.review.comments[0]?.body).not.toContain('```suggestion');
  });

  it('rejects extra root values and keeps the ordinary comment', async () => {
    const file = 'config/scalar.json';
    const content = '1\n';

    const result = await reviewResult(file, content, 1);
    const payload = renderDryRunPayload(result, {
      snapshot: makeSnapshot(file, content),
      suggestions: new Map([[0, { expected: '1', replacement: '1\n2' }]]),
    });

    expect(payload.writes).toEqual([]);
    expect(payload.review.comments).toHaveLength(1);
    expect(payload.review.comments[0]?.body).not.toContain('```suggestion');
  });

  it('rejects edits when surrounding JSON syntax is invalid', async () => {
    const file = 'config/broken.json';
    const content = ['{', '  "alpha": 1,', '  "beta": 2,', '}'].join('\n') + '\n';

    const result = await reviewResult(file, content, 2);
    const payload = renderDryRunPayload(result, {
      snapshot: makeSnapshot(file, content),
      suggestions: new Map([[0, { expected: '  "alpha": 1,', replacement: '  "alpha": 2,' }]]),
    });

    expect(payload.writes).toEqual([]);
    expect(payload.review.comments).toHaveLength(1);
    expect(payload.review.comments[0]?.body).not.toContain('```suggestion');
  });

  it('rejects JSON comments inside a .json file (no JSONC)', async () => {
    const file = 'config/settings.json';
    const content = ['{', '  "alpha": 1', '}'].join('\n') + '\n';

    const result = await reviewResult(file, content, 2);
    const payload = renderDryRunPayload(result, {
      snapshot: makeSnapshot(file, content),
      suggestions: new Map([
        [0, { expected: '  "alpha": 1', replacement: '  "alpha": 2 // note' }],
      ]),
    });

    expect(payload.writes).toEqual([]);
    expect(payload.review.comments).toHaveLength(1);
    expect(payload.review.comments[0]?.body).not.toContain('```suggestion');
  });

  it('rejects .jsonc files and keeps the ordinary comment', async () => {
    const file = 'config/settings.jsonc';
    const content = ['{', '  "alpha": 1', '}'].join('\n') + '\n';

    const result = await reviewResult(file, content, 2);
    const payload = renderDryRunPayload(result, {
      snapshot: makeSnapshot(file, content),
      suggestions: new Map([[0, { expected: '  "alpha": 1', replacement: '  "alpha": 2' }]]),
    });

    expect(payload.writes).toEqual([]);
    expect(payload.review.comments).toHaveLength(1);
    expect(payload.review.comments[0]?.body).not.toContain('```suggestion');
  });

  it('rejects mismatched expected text and keeps the ordinary comment', async () => {
    const file = 'config/settings.json';
    const content = ['{', '  "alpha": 1', '}'].join('\n') + '\n';

    const result = await reviewResult(file, content, 2);
    const payload = renderDryRunPayload(result, {
      snapshot: makeSnapshot(file, content),
      suggestions: new Map([[0, { expected: '  "alpha": 99', replacement: '  "alpha": 2' }]]),
    });

    expect(payload.writes).toEqual([]);
    expect(payload.review.comments).toHaveLength(1);
    expect(payload.review.comments[0]?.body).not.toContain('```suggestion');
  });

  it('routes a stale head snapshot to the summary without inline suggestion markup', async () => {
    const file = 'config/settings.json';
    const content = ['{', '  "alpha": 1', '}'].join('\n') + '\n';

    const result = await reviewResult(file, content, 2);
    const payload = renderDryRunPayload(result, {
      snapshot: makeSnapshot(file, content, 'e'.repeat(40)),
      suggestions: new Map([[0, { expected: '  "alpha": 1', replacement: '  "alpha": 2' }]]),
    });

    expect(payload.writes).toEqual([]);
    expect(payload.review.comments).toEqual([]);
    expect(payload.summary.findings).toEqual({ total: 1, inline: 0, summaryOnly: 1 });
  });

  it('preserves existing size limit rejection for .json replacements', async () => {
    const file = 'config/settings.json';
    const content = ['{', '  "label": "short"', '}'].join('\n') + '\n';
    const oversized = `  "label": "${'a'.repeat(4096)}"`;

    const result = await reviewResult(file, content, 2);
    const payload = renderDryRunPayload(result, {
      snapshot: makeSnapshot(file, content),
      suggestions: new Map([[0, { expected: '  "label": "short"', replacement: oversized }]]),
    });

    expect(payload.writes).toEqual([]);
    expect(payload.review.comments).toHaveLength(1);
    expect(payload.review.comments[0]?.body).not.toContain('```suggestion');
  });

  it('preserves existing .txt acceptance without JSON syntax checking', async () => {
    const file = 'notes/readme.txt';
    const content = 'old line\n';

    const result = await reviewResult(file, content, 1);
    const payload = renderDryRunPayload(result, {
      snapshot: makeSnapshot(file, content),
      suggestions: new Map([[0, { expected: 'old line', replacement: 'not json at all' }]]),
    });

    expect(payload.writes).toEqual([]);
    expect(payload.review.comments).toHaveLength(1);
    expect(payload.review.comments[0]?.body).toContain('\n\n```suggestion\nnot json at all\n```');
  });
});
