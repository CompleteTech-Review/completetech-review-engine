import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { renderDryRunPayload, type DiffPositionContext } from '../src/publisher.js';
import { runMockReview } from '../src/pipeline.js';
import type { MockReviewResult } from '../src/types.js';

const repository = 'git-fixture/suggestions';
const headSha = 'c'.repeat(40);
const oldPath = 'src/before.txt';
const reviewedPath = 'src/after.txt';
const syntaxPath = 'src/settings.json';
const reviewedJson = '{"value": 1}\n';
const parentText = [
  'header',
  'repeat',
  'repeat',
  'middle',
  'keep-a',
  'keep-b',
  'keep-c',
  'keep-d',
  'keep-e',
  'tail',
  'remove-this',
  'end',
  '',
].join('\n');
const reviewedText = [
  'reviewed header',
  'repeat',
  'repeat',
  'middle',
  'keep-a',
  'keep-b',
  'keep-c',
  'keep-d',
  'keep-e',
  'reviewed tail',
  'end',
  '',
].join('\n');
const expectedText = [
  'reviewed header',
  'repeat one',
  'repeat two',
  'middle',
  'keep-a',
  'keep-b',
  'keep-c',
  'keep-d',
  'keep-e',
  'reviewed tail',
  'end',
  '',
].join('\n');

function git(directory: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd: directory, encoding: 'utf8' }).trimEnd();
}

function gitEnv(indexFile?: string): NodeJS.ProcessEnv {
  return indexFile ? { ...process.env, GIT_INDEX_FILE: indexFile } : process.env;
}

function gitWithEnv(directory: string, env: NodeJS.ProcessEnv, ...args: string[]): string {
  return execFileSync('git', args, { cwd: directory, env, encoding: 'utf8' }).trimEnd();
}

function applyAtCoordinates(
  content: Buffer,
  startLine: number,
  endLine: number,
  replacement: string,
): Buffer {
  const starts = [0];
  for (let index = 0; index < content.length; index += 1) {
    if (content[index] === 0x0a) starts.push(index + 1);
  }
  const start = starts[startLine - 1];
  const next = starts[endLine];
  if (start === undefined) throw new Error('reported start line is outside the file');
  const inserted = Buffer.from(
    replacement === '' ? '' : replacement + (next === undefined ? '' : '\n'),
  );
  return Buffer.concat([
    content.subarray(0, start),
    inserted,
    content.subarray(next ?? content.length),
  ]);
}

describe('suggestion application against a committed Git tree', () => {
  let directory: string;
  let reviewedCommit: string;
  let baseline: MockReviewResult;
  let snapshot: DiffPositionContext['snapshot'];

  beforeAll(async () => {
    directory = mkdtempSync(join(tmpdir(), 'ctr-committed-suggestion-'));
    git(directory, 'init', '-q');
    git(directory, 'config', 'user.name', 'Fixture Author');
    git(directory, 'config', 'user.email', 'fixture@example.invalid');
    mkdirSync(join(directory, 'src'));
    writeFileSync(join(directory, oldPath), parentText);
    writeFileSync(join(directory, syntaxPath), '{"value": 0}\n');
    git(directory, 'add', oldPath);
    git(directory, 'add', syntaxPath);
    git(directory, 'commit', '-qm', 'fixture parent');
    const parent = git(directory, 'rev-parse', 'HEAD');
    git(directory, 'mv', oldPath, reviewedPath);
    writeFileSync(join(directory, reviewedPath), reviewedText);
    writeFileSync(join(directory, syntaxPath), reviewedJson);
    git(directory, 'add', reviewedPath);
    git(directory, 'add', syntaxPath);
    git(directory, 'commit', '-qm', 'reviewed rename and edits');
    reviewedCommit = git(directory, 'rev-parse', 'HEAD');

    // Advance the checkout after review; all evidence below remains pinned to reviewedCommit.
    writeFileSync(join(directory, reviewedPath), 'advanced worktree must not be used\n');
    const diff = git(
      directory,
      'diff',
      '--no-ext-diff',
      '--find-renames',
      '--unified=3',
      parent,
      reviewedCommit,
    );
    const treeEntry = git(directory, 'ls-tree', reviewedCommit, '--', reviewedPath).split('\t')[0]!;
    const blob = treeEntry.split(' ')[2]!;
    const committedContent = execFileSync('git', ['cat-file', 'blob', blob], { cwd: directory });
    expect(committedContent).toEqual(Buffer.from(reviewedText));
    const jsonEntry = git(directory, 'ls-tree', reviewedCommit, '--', syntaxPath).split('\t')[0]!;
    const jsonBlob = jsonEntry.split(' ')[2]!;
    const committedJson = execFileSync('git', ['cat-file', 'blob', jsonBlob], { cwd: directory });
    snapshot = {
      owner: 'git-fixture',
      repo: 'suggestions',
      pullNumber: 7,
      headSha,
      files: [
        {
          filename: reviewedPath,
          status: 'renamed',
          previousFilename: oldPath,
          sha: blob,
          content: committedContent.toString('utf8'),
          additions: 2,
          deletions: 3,
          changes: 5,
        },
        {
          filename: syntaxPath,
          status: 'modified',
          sha: jsonBlob,
          content: committedJson.toString('utf8'),
          additions: 1,
          deletions: 1,
          changes: 2,
        },
      ],
      diff,
    };
    baseline = await runMockReview({
      tenantId: 'committed-suggestion-fixture',
      repository,
      pullRequestNumber: 7,
      headSha,
      files: [{ path: reviewedPath, content: committedContent.toString('utf8') }],
    });
    // Keep the reviewed tree and parent available for assertions without trusting checkout files.
    expect(git(directory, 'rev-parse', `${reviewedCommit}^{tree}`)).not.toBe('');
  });

  afterAll(() => {
    if (directory) rmSync(directory, { recursive: true, force: true });
  });

  function render(
    line: number,
    startLine: number | undefined,
    expected: string,
    replacement: string,
    file = reviewedPath,
  ) {
    const result = {
      ...structuredClone(baseline),
      findings: [
        {
          id: 'committed-suggestion',
          fingerprint: 'committed-suggestion',
          agentId: 'fixture',
          title: 'Review this line',
          body: 'Please adjust the reviewed text.',
          severity: 'high',
          evidenceLevel: 'static_tool',
          confidence: 1,
          status: 'open',
          file,
          line,
          headSha,
        },
      ],
      headSha,
      repository,
      pullRequestNumber: 7,
    } as MockReviewResult;
    return renderDryRunPayload(result, {
      snapshot,
      ranges: [{ findingIndex: 0, side: 'RIGHT', ...(startLine ? { startLine } : {}) }],
      suggestions: new Map([[0, { expected, replacement }]]),
    });
  }

  it('renders and applies a multiline replacement at committed coordinates in a temporary index', () => {
    const payload = render(3, 2, 'repeat\nrepeat', 'repeat one\nrepeat two');
    const comment = payload.review.comments[0]!;
    expect(comment).toMatchObject({ path: reviewedPath, start_line: 2, line: 3, side: 'RIGHT' });
    expect(comment.body).toContain('```suggestion\nrepeat one\nrepeat two\n```');
    expect(payload.writes).toEqual([]);

    const indexFile = join(directory, 'temporary.index');
    const env = gitEnv(indexFile);
    gitWithEnv(directory, env, 'read-tree', reviewedCommit);
    const original = execFileSync('git', ['cat-file', 'blob', snapshot.files[0]!.sha], {
      cwd: directory,
    });
    const suggestion = /\n\n```suggestion\n([\s\S]*?)\n```$/.exec(comment.body)?.[1];
    expect(suggestion).toBe('repeat one\nrepeat two');
    const applied = applyAtCoordinates(original, comment.start_line!, comment.line, suggestion!);
    expect(applied).toEqual(Buffer.from(expectedText));
    const appliedPath = join(directory, 'applied-by-rendered-coordinates');
    writeFileSync(appliedPath, applied);
    const newBlob = gitWithEnv(directory, env, 'hash-object', '-w', appliedPath);
    gitWithEnv(directory, env, 'update-index', '--cacheinfo', `100644,${newBlob},${reviewedPath}`);
    const appliedTree = gitWithEnv(directory, env, 'write-tree');
    const expectedPath = join(directory, 'independent-expected');
    writeFileSync(expectedPath, expectedText);
    const expectedBlob = gitWithEnv(directory, env, 'hash-object', '-w', expectedPath);
    gitWithEnv(
      directory,
      env,
      'update-index',
      '--cacheinfo',
      `100644,${expectedBlob},${reviewedPath}`,
    );
    expect(gitWithEnv(directory, env, 'write-tree')).toBe(appliedTree);
  });

  it('keeps ordinary comments and omits stale, cross-hunk, deletion and invalid syntax suggestions', () => {
    const stale = render(2, undefined, 'not the reviewed line', 'replacement');
    expect(stale.review.comments).toHaveLength(1);
    expect(stale.review.comments[0]!.body).not.toContain('```suggestion');
    expect(stale.review.comments[0]!.body).toContain('Please adjust the reviewed text.');
    expect(stale.writes).toEqual([]);
    const crossHunk = render(
      10,
      2,
      'repeat\nrepeat\nmiddle\nkeep-a\nkeep-b\nkeep-c\nkeep-d\nkeep-e\nreviewed tail',
      'joined',
    );
    expect(crossHunk.review.comments).toEqual([]);
    expect(crossHunk.summary.findings.summaryOnly).toBe(1);
    expect(render(10, undefined, 'reviewed tail', '').review.comments[0]?.body).toContain(
      '```suggestion\n```',
    );
    expect(
      render(10, undefined, 'reviewed tail', 'reviewed tail\n').review.comments[0]?.body,
    ).not.toContain('```suggestion');
    const invalid = render(1, undefined, '{"value": 1}', '{"value": }', syntaxPath);
    expect(invalid.review.comments[0]?.body).not.toContain('```suggestion');
  });
});
