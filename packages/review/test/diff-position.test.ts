import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { createDiffPositionResolver, type DiffPositionSnapshot } from '../src/diff-position.js';

const headSha = 'a'.repeat(40);
const reviewed = { repository: 'synthetic/repo', pullRequestNumber: 7, headSha };
const blob = (content: string) =>
  createHash('sha1')
    .update(`blob ${Buffer.byteLength(content)}\0`)
    .update(content)
    .digest('hex');
function snapshot(overrides: Partial<DiffPositionSnapshot> = {}): DiffPositionSnapshot {
  const content = 'first\nnew\nthird\nfourth\nfifth\nlast\n';
  return {
    owner: 'synthetic',
    repo: 'repo',
    pullNumber: 7,
    headSha,
    files: [
      {
        filename: 'src/a.ts',
        status: 'modified',
        sha: blob(content),
        additions: 2,
        deletions: 2,
        changes: 4,
        content,
      },
    ],
    diff: 'diff --git a/src/a.ts b/src/a.ts\n--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1,3 +1,3 @@\n first\n-old\n+new\n third\n@@ -6 +6 @@\n-end\n+last\n',
    ...overrides,
  };
}
const target = { file: 'src/a.ts', headSha, line: 2 };

describe('snapshot-bound diff positions', () => {
  it('computes new, old and context lines without shifting coordinates', () => {
    const resolve = createDiffPositionResolver(snapshot(), reviewed);
    expect(resolve(target)).toEqual({ path: 'src/a.ts', line: 2, side: 'RIGHT' });
    expect(resolve({ ...target, side: 'LEFT' })).toEqual({
      path: 'src/a.ts',
      line: 2,
      side: 'LEFT',
    });
    expect(resolve({ ...target, line: 3 })).toEqual({ path: 'src/a.ts', line: 3, side: 'RIGHT' });
    expect(resolve({ ...target, line: 4 })).toBeNull();
    expect(resolve({ ...target, file: 'src/other.ts' })).toBeNull();
  });
  it('emits same-hunk multi-line ranges with GitHub end-line semantics', () => {
    const resolve = createDiffPositionResolver(snapshot(), reviewed);
    expect(resolve({ ...target, line: 3, startLine: 1 })).toEqual({
      path: 'src/a.ts',
      line: 3,
      side: 'RIGHT',
      start_line: 1,
      start_side: 'RIGHT',
    });
    expect(resolve({ ...target, side: 'LEFT', startLine: 1 })).toBeNull();
    expect(resolve({ ...target, line: 6, startLine: 2 })).toBeNull();
    expect(resolve({ ...target, startLine: 3 })).toBeNull();
    expect(resolve({ ...target, startLine: 2 })).not.toHaveProperty('start_line');
  });
  it.each([undefined, 0, -1, NaN, Infinity, 1.5, Number.MAX_SAFE_INTEGER + 1])(
    'rejects invalid end line %s',
    (line) => {
      expect(
        createDiffPositionResolver(
          snapshot(),
          reviewed,
        )(line === undefined ? { file: target.file, headSha } : { ...target, line }),
      ).toBeNull();
    },
  );
  it('rejects LEFT context endpoints while preserving deleted LEFT and context RIGHT', () => {
    const resolve = createDiffPositionResolver(snapshot(), reviewed);
    expect(resolve({ ...target, line: 3, side: 'LEFT' })).toBeNull();
    expect(resolve({ ...target, line: 3, startLine: 2, side: 'LEFT' })).toBeNull();
    expect(resolve({ ...target, line: 2, startLine: 1, side: 'LEFT' })).toBeNull();
    expect(resolve({ ...target, line: 2, side: 'LEFT' })?.side).toBe('LEFT');
    expect(resolve({ ...target, line: 3, side: 'RIGHT' })?.side).toBe('RIGHT');
  });
  it.each([
    ['deletion_after_head_eof', 'modified', 'first\n', 0, 1, '@@ -3 +2,0 @@\n-old\n', 3, 'LEFT'],
    [
      'deletion_far_past_head_eof',
      'modified',
      'first\n',
      0,
      1,
      '@@ -100 +99,0 @@\n-old\n',
      100,
      'LEFT',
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
    ],
    ['removed_phantom_prefix', 'removed', null, 0, 1, '@@ -2 +1,0 @@\n-old\n', 2, 'LEFT'],
  ] as const)(
    'rejects impossible complete-file bounds: %s',
    (_name, status, content, additions, deletions, hunk, line, side) => {
      const s = snapshot({
        files: [
          {
            filename: target.file,
            status,
            content,
            sha: blob(content ?? 'old\n'),
            additions,
            deletions,
            changes: additions + deletions,
          },
        ],
        diff: `diff --git a/${target.file} b/${target.file}\n--- ${status === 'added' ? '/dev/null' : `a/${target.file}`}\n+++ ${status === 'removed' ? '/dev/null' : `b/${target.file}`}\n${hunk}`,
      });
      expect(createDiffPositionResolver(s, reviewed)({ ...target, line, side })).toBeNull();
    },
  );
  it('accepts deletion at EOF against complete head and implied base lengths', () => {
    const content = 'first\n';
    const s = snapshot({
      files: [
        {
          filename: target.file,
          status: 'modified',
          content,
          sha: blob(content),
          additions: 0,
          deletions: 1,
          changes: 1,
        },
      ],
      diff: `diff --git a/${target.file} b/${target.file}\n--- a/${target.file}\n+++ b/${target.file}\n@@ -2 +1,0 @@\n-old\n`,
    });
    expect(createDiffPositionResolver(s, reviewed)({ ...target, line: 2, side: 'LEFT' })).toEqual({
      path: target.file,
      line: 2,
      side: 'LEFT',
    });
  });
  it.each([
    ['empty_head_deletion', '', 0, 1, '@@ -1 +0,0 @@\n-old\n', 1, 'LEFT'],
    ['eof_insertion', 'first\nnew\n', 1, 0, '@@ -1,0 +2 @@\n+new\n', 2, 'RIGHT'],
  ] as const)(
    'preserves valid empty-side boundaries: %s',
    (_name, content, additions, deletions, hunk, line, side) => {
      const s = snapshot({
        files: [
          {
            filename: target.file,
            status: 'modified',
            content,
            sha: blob(content),
            additions,
            deletions,
            changes: additions + deletions,
          },
        ],
        diff: `diff --git a/${target.file} b/${target.file}\n--- a/${target.file}\n+++ b/${target.file}\n${hunk}`,
      });
      expect(createDiffPositionResolver(s, reviewed)({ ...target, line, side })).toEqual({
        path: target.file,
        line,
        side,
      });
    },
  );
  it('requires repository, PR, review SHA and finding SHA to agree', () => {
    for (const changed of [
      { repository: 'other/repo' },
      { pullRequestNumber: 8 },
      { headSha: 'b'.repeat(40) },
    ]) {
      expect(
        createDiffPositionResolver(snapshot(), { ...reviewed, ...changed })(target),
      ).toBeNull();
    }
    expect(
      createDiffPositionResolver(snapshot(), reviewed)({ ...target, headSha: 'b'.repeat(40) }),
    ).toBeNull();
    expect(createDiffPositionResolver(undefined, reviewed)(target)).toBeNull();
  });
  it.each([
    (s: DiffPositionSnapshot) => ({ ...s, diff: s.diff.replace('-1,3', '-1,4') }),
    (s: DiffPositionSnapshot) => ({ ...s, diff: s.diff.replace('-1,3', '-2,3') }),
    (s: DiffPositionSnapshot) => ({
      ...s,
      files: [{ ...s.files[0]!, filename: 'src/unsafe\\name.ts' }],
    }),
    (s: DiffPositionSnapshot) => ({
      ...s,
      files: [{ ...s.files[0]!, filename: 'src/unsafe\nname.ts' }],
    }),
    (s: DiffPositionSnapshot) => ({
      ...s,
      diff: s.diff.replace('--- a/src/a.ts', '--- a/src/wrong.ts'),
    }),
    (s: DiffPositionSnapshot) => ({ ...s, diff: s.diff.replace('+new', '+stale') }),
    (s: DiffPositionSnapshot) => ({
      ...s,
      diff: s.diff.replace('-old', '-old\n\\ No newline at end of file'),
    }),
    (s: DiffPositionSnapshot) => ({ ...s, diff: s.diff + s.diff }),
    (s: DiffPositionSnapshot) => ({ ...s, diff: s.diff.replace('@@ -6 +6 @@', '@@ -2 +2 @@') }),
    (s: DiffPositionSnapshot) => ({
      ...s,
      diff: s.diff.replace('@@ -6 +6 @@', '@@ -9007199254740993 +6 @@'),
    }),
    (s: DiffPositionSnapshot) => ({ ...s, files: [...s.files, s.files[0]!] }),
    (s: DiffPositionSnapshot) => ({ ...s, files: [{ ...s.files[0]!, sha: 'b'.repeat(40) }] }),
    (s: DiffPositionSnapshot) => ({ ...s, files: [{ ...s.files[0]!, additions: 99 }] }),
    (s: DiffPositionSnapshot) => ({
      ...s,
      diff: s.diff.replace(' first', ' first\n\\ No newline at end of file'),
    }),
    (s: DiffPositionSnapshot) => ({ ...s, diff: s.diff.replace(' first', 'Binary files differ') }),
  ])('fails the entire snapshot closed for malformed or ambiguous evidence %#', (mutate) => {
    expect(createDiffPositionResolver(mutate(snapshot()), reviewed)(target)).toBeNull();
  });
  it('supports added files, omitted counts, empty-side coordinates and no final newline', () => {
    const content = 'new';
    const s = snapshot({
      files: [
        {
          filename: 'src/a.ts',
          status: 'added',
          sha: blob(content),
          additions: 1,
          deletions: 0,
          changes: 1,
          content,
        },
      ],
      diff: 'diff --git a/src/a.ts b/src/a.ts\n--- /dev/null\n+++ b/src/a.ts\n@@ -0,0 +1 @@\n+new\n\\ No newline at end of file\n',
    });
    const resolve = createDiffPositionResolver(s, reviewed);
    expect(resolve({ ...target, line: 1 })?.side).toBe('RIGHT');
    expect(resolve({ ...target, line: 1, side: 'LEFT' })).toBeNull();
  });
  it.each(['\n', '\r\n'])(
    'rejects malformed SHA suffix %j even when all bindings agree',
    (suffix) => {
      const malformed = headSha + suffix;
      const resolve = createDiffPositionResolver(snapshot({ headSha: malformed }), {
        ...reviewed,
        headSha: malformed,
      });
      expect(resolve({ ...target, headSha: malformed })).toBeNull();
    },
  );
  it('rejects an old-side EOF marker followed by further old-side lines or hunks', () => {
    for (const diff of [
      snapshot().diff.replace('-old', '-old\n\\ No newline at end of file'),
      snapshot()
        .diff.replace('-1,3 +1,3', '-1,2 +1,2')
        .replace(' third\n', '')
        .replace('-old', '-old\n\\ No newline at end of file'),
    ]) {
      const resolve = createDiffPositionResolver(snapshot({ diff }), reviewed);
      expect(resolve({ ...target, side: 'LEFT' })).toBeNull();
      expect(resolve(target)).toBeNull();
    }
  });
  it('keeps the reviewed SHA pinned after constructing the resolver', () => {
    const binding = { ...reviewed };
    const resolve = createDiffPositionResolver(snapshot(), binding);
    binding.headSha = 'b'.repeat(40);
    expect(resolve(target)?.line).toBe(2);
    expect(resolve({ ...target, headSha: binding.headSha })).toBeNull();
  });
  it('uses the current filename for removed and renamed paths on both sides', () => {
    const removed = snapshot({
      files: [
        {
          filename: 'src/a.ts',
          status: 'removed',
          sha: blob('old\n'),
          additions: 0,
          deletions: 1,
          changes: 1,
          content: null,
        },
      ],
      diff: 'diff --git a/src/a.ts b/src/a.ts\n--- a/src/a.ts\n+++ /dev/null\n@@ -1 +0,0 @@\n-old\n',
    });
    expect(
      createDiffPositionResolver(removed, reviewed)({ ...target, line: 1, side: 'LEFT' }),
    ).toEqual({ path: 'src/a.ts', line: 1, side: 'LEFT' });
    const s = snapshot();
    const renamed = {
      ...s,
      files: [{ ...s.files[0]!, status: 'renamed', previousFilename: 'src/b.ts' }],
      diff: s.diff.replace('a/src/a.ts', 'a/src/b.ts').replace('--- a/src/a.ts', '--- a/src/b.ts'),
    };
    expect(createDiffPositionResolver(renamed, reviewed)({ ...target, side: 'LEFT' })?.path).toBe(
      'src/a.ts',
    );
    expect(
      createDiffPositionResolver(renamed, reviewed)({ ...target, file: 'src/b.ts' }),
    ).toBeNull();
  });
});
