import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { devNull, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { MAX_REVIEW_FILE_ATTRIBUTE_BYTES, selectReviewFiles } from '@ctr/core';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  BaseReviewFileAttributesError,
  captureBaseReviewFileAttributes,
} from '../src/base-review-file-attributes.js';

let repository: string;
let objects: string;
let base: string;
let head: string;

function git(args: string[], input?: string | Buffer): string {
  return execFileSync(
    'git',
    ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', ...args],
    {
      cwd: repository,
      env: {
        PATH: process.env.PATH,
        LC_ALL: 'C',
        GIT_ATTR_NOSYSTEM: '1',
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_CONFIG_GLOBAL: devNull,
      },
      encoding: 'utf8',
      input,
      timeout: 5000,
    },
  ).trim();
}

function write(path: string, content: string): void {
  const target = join(repository, path);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, content);
}

function snapshotFile(filename: string, previousFilename?: string) {
  return {
    filename,
    status: previousFilename ? 'renamed' : 'modified',
    ...(previousFilename ? { previousFilename } : {}),
    sha: '1'.repeat(40),
    additions: 1,
    deletions: 0,
    changes: 1,
    content: null,
  };
}

function snapshot(files = [snapshotFile('gen/build.ts')]) {
  return { repositoryId: 42, baseSha: base, headSha: head, contentHash: '2'.repeat(64), files };
}

function commitAttributeBlob(blob: string): string {
  const tree = git(['mktree', '--missing'], '100644 blob ' + blob + '\t.gitattributes\n');
  return git(['commit-tree', tree, '-m', 'Synthetic attributes']);
}

describe('base review file attribute capture', () => {
  beforeAll(() => {
    repository = mkdtempSync(join(tmpdir(), 'ctr-base-attributes-fixture-'));
    objects = join(repository, '.git', 'objects');
    git(['init', '--quiet', '--template=', '--object-format=sha1']);
    write(
      '.gitattributes',
      [
        '[attr]derived linguist-generated linguist-vendored=true',
        'gen/** derived',
        'vendor/** linguist-vendored',
        '"quoted space.js" linguist-generated',
        '',
      ].join('\n'),
    );
    write('gen/.gitattributes', '"keep file.ts" -linguist-generated !linguist-vendored\n');
    write('other [nested]/.gitattributes', '*.js linguist-vendored\n');
    write('gen/build.ts', 'export const value = 1;\n');
    write('vendor/pnpm-lock.yaml', 'lockfileVersion: 9\n');
    write('vendor/go.sum', 'Synthetic dependency snapshot\n');
    git(['add', '--all']);
    git(['commit', '--quiet', '-m', 'Base fixture']);
    base = git(['rev-parse', 'HEAD']);

    write('.gitattributes', '* -linguist-generated -linguist-vendored\n');
    write('gen/.gitattributes', '*.ts -linguist-generated -linguist-vendored\n');
    git(['add', '--all']);
    git(['commit', '--quiet', '-m', 'Proposed attributes']);
    head = git(['rev-parse', 'HEAD']);
    write('.gitattributes', '* linguist-generated\n');
    git(['add', '--', '.gitattributes']);
    write('.gitattributes', '* linguist-vendored\n');
  });

  afterEach(() => vi.unstubAllEnvs());
  afterAll(() => rmSync(repository, { recursive: true, force: true }));

  it('resolves committed base attributes with macros, nested overrides and literal paths', async () => {
    const files = [
      snapshotFile('gen/build.ts'),
      snapshotFile('gen/added.ts'),
      snapshotFile('gen/keep file.ts'),
      snapshotFile('quoted space.js'),
      snapshotFile('other [nested]/bundle.js'),
      snapshotFile('docs/lockfile-history.md', 'vendor/pnpm-lock.yaml'),
      { ...snapshotFile('vendor/go.sum'), status: 'removed' },
      snapshotFile('-literal[1].ts'),
    ];
    const result = await captureBaseReviewFileAttributes(objects, snapshot(files));
    const selection = selectReviewFiles({
      baseSha: result.baseSha,
      attributeBaseSha: result.attributeBaseSha,
      headSha: result.headSha,
      files: result.files,
      attributeOutput: result.attributeOutput,
      mandatoryAgents: ['policy-required'],
      floorAgents: [],
    });
    expect(result.attributeBaseSha).toBe(base);
    expect(result.headSha).toBe(head);
    expect(selection.optionalPaths).toEqual([
      '-literal[1].ts',
      'docs/lockfile-history.md',
      'gen/keep file.ts',
    ]);
    expect(selection.excludedFiles).toEqual([
      { path: 'gen/added.ts', reasons: ['linguist-generated', 'linguist-vendored'] },
      { path: 'gen/build.ts', reasons: ['linguist-generated', 'linguist-vendored'] },
      { path: 'other [nested]/bundle.js', reasons: ['linguist-vendored'] },
      { path: 'quoted space.js', reasons: ['linguist-generated'] },
      { path: 'vendor/go.sum', reasons: ['linguist-vendored'] },
      { path: 'vendor/pnpm-lock.yaml', reasons: ['linguist-vendored'] },
    ]);
    expect(selection.routingPaths).toContain('vendor/pnpm-lock.yaml');
    expect(selection.requiredAgents).toEqual(['policy-required', 'supply-shield']);
  });

  it('ignores source configuration, info attributes and inherited Git configuration', async () => {
    write('.git/info/attributes', '*.ts linguist-generated\n');
    const globalConfig = join(repository, 'fixture-global');
    const ambientAttributes = join(repository, 'fixture-attributes');
    write('fixture-attributes', '*.ts linguist-vendored\n');
    write('fixture-global', '[core]\n\tattributesFile = ' + ambientAttributes + '\n');
    git(['config', '--local', 'core.attributesFile', ambientAttributes]);
    expect(git(['check-attr', 'linguist-generated', '--', 'plain.ts'])).toContain(': set');
    vi.stubEnv('GIT_DIR', join(repository, '.git'));
    vi.stubEnv('GIT_CONFIG_GLOBAL', globalConfig);
    vi.stubEnv('GIT_CONFIG_COUNT', '1');
    vi.stubEnv('GIT_CONFIG_KEY_0', 'core.attributesFile');
    vi.stubEnv('GIT_CONFIG_VALUE_0', ambientAttributes);

    const result = await captureBaseReviewFileAttributes(
      objects,
      snapshot([snapshotFile('plain.ts')]),
    );
    expect(result.attributeOutput).toBe(
      [
        'plain.ts',
        'linguist-generated',
        'unspecified',
        'plain.ts',
        'linguist-vendored',
        'unspecified',
        '',
      ].join('\0'),
    );
  });

  it('returns owned deterministic provenance and binds it to the verified snapshot digest', async () => {
    const files = [
      snapshotFile('gen/keep file.ts'),
      snapshotFile('docs/history.md', 'vendor/go.sum'),
    ];
    const input = snapshot(files.map((entry) => ({ ...entry })));
    const pending = captureBaseReviewFileAttributes(objects, input);
    input.files[0]!.filename = 'mutated.ts';
    input.files.reverse();
    input.contentHash = '9'.repeat(64);
    const result = await pending;

    expect(result).toEqual(
      await captureBaseReviewFileAttributes(objects, snapshot([...files].reverse())),
    );
    expect(result.repositoryId).toBe(42);
    expect(result.snapshotContentHash).toBe('2'.repeat(64));
    expect(result.version).toBe('ctr-base-review-attributes-v1');
    expect(result.gitVersion).toBe(git(['--version']));
    expect(Object.isFrozen(result)).toBe(true);
    expect(Object.isFrozen(result.files)).toBe(true);
    expect(result.files.every(Object.isFrozen)).toBe(true);
    const { contentHash, ...record } = result;
    expect(contentHash).toBe(createHash('sha256').update(JSON.stringify(record)).digest('hex'));
    const changed = await captureBaseReviewFileAttributes(objects, {
      ...snapshot(files),
      contentHash: '3'.repeat(64),
    });
    expect(changed.attributeOutput).toBe(result.attributeOutput);
    expect(changed.contentHash).not.toBe(contentHash);
  });

  it('handles more than one batch of applicable directory lookups', async () => {
    const files = Array.from({ length: 300 }, (_, index) =>
      snapshotFile('gen/' + 'd'.repeat(220) + index + '/new.ts'),
    );
    const result = await captureBaseReviewFileAttributes(objects, snapshot(files));
    expect(result.files).toHaveLength(300);
    expect(result.attributeOutput.split('\0')).toHaveLength(300 * 6 + 1);
    expect(result.attributeOutput).toContain(
      'gen/' + 'd'.repeat(220) + '299/new.ts\0linguist-generated\0set\0',
    );
  });

  it('accepts no paths only at an available base commit', async () => {
    const result = await captureBaseReviewFileAttributes(objects, snapshot([]));
    expect(result.attributeOutput).toBe('');
    const blob = git(['hash-object', '-w', '--stdin'], 'A blob is not a commit.');
    for (const baseSha of ['0'.repeat(40), blob]) {
      await expect(
        captureBaseReviewFileAttributes(objects, { ...snapshot([]), baseSha }),
      ).rejects.toMatchObject({ reason: 'capture_failed' });
    }
  });

  it('refuses incomplete local objects and out-of-contract attribute results', async () => {
    const missing = git(['hash-object', '--stdin'], '*.ts linguist-generated\n');
    const unsupported = git(['hash-object', '-w', '--stdin'], '*.ts linguist-generated=auto\n');
    for (const sha of [missing, unsupported]) {
      const baseSha = commitAttributeBlob(sha);
      await expect(
        captureBaseReviewFileAttributes(objects, { ...snapshot(), baseSha }),
      ).rejects.toMatchObject({ reason: 'capture_failed' });
    }
  });

  it('bounds committed attribute source size before resolution', async () => {
    const large = git(
      ['hash-object', '-w', '--stdin'],
      Buffer.alloc(MAX_REVIEW_FILE_ATTRIBUTE_BYTES + 1, 32),
    );
    const baseSha = commitAttributeBlob(large);
    await expect(
      captureBaseReviewFileAttributes(objects, { ...snapshot(), baseSha }),
    ).rejects.toMatchObject({ reason: 'capture_failed' });
  });

  it.each(['../escape.ts', 'one\0two.ts', 'dir//file.ts', 'x'.repeat(4097)])(
    'rejects a noncanonical or overlong snapshot path',
    async (path) => {
      await expect(
        captureBaseReviewFileAttributes(objects, snapshot([snapshotFile(path)])),
      ).rejects.toMatchObject({ reason: 'invalid_input' });
    },
  );

  it('returns a fixed local error when cancelled', async () => {
    const controller = new AbortController();
    const pending = captureBaseReviewFileAttributes(objects, snapshot(), controller.signal);
    controller.abort(new Error('Fixture cancellation detail'));
    await expect(pending).rejects.toEqual(new BaseReviewFileAttributesError('cancelled'));
  });
});
