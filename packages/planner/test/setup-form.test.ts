import { spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { issueFormPatch } from '../src/setup-form.js';

const roots: string[] = [];
const formPath = '.github/ISSUE_TEMPLATE/scope-a-project.yml';
afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function runCli(
  args: string[],
): Promise<{ out: string; err: string; code: number | undefined }> {
  const argv = process.argv;
  const code = process.exitCode;
  let out = '';
  let err = '';
  process.argv = ['node', 'ctr-planner', ...args];
  process.exitCode = undefined;
  const stdout = vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
    out += String(chunk);
    return true;
  });
  const stderr = vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => {
    err += String(chunk);
    return true;
  });
  try {
    vi.resetModules();
    await import('../src/cli.js');
    // Allow the rejected main promise's error handler to run.
    await new Promise<void>((done) => setImmediate(done));
    return {
      out,
      err,
      code: process.exitCode === undefined ? undefined : Number(process.exitCode),
    };
  } finally {
    process.argv = argv;
    process.exitCode = code;
    stdout.mockRestore();
    stderr.mockRestore();
  }
}

function git(root: string, args: string[], patch: string) {
  return spawnSync('git', ['apply', ...args], { cwd: root, input: patch, encoding: 'utf8' });
}

async function rootDir(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'ctr-form-test-'));
  roots.push(root);
  return root;
}

describe('issue form setup', () => {
  it('emits a patch that applies the exact canonical example', async () => {
    const result = await runCli(['setup', 'issue-form']);
    expect(result).toEqual({ out: issueFormPatch(), err: '', code: undefined });
    const root = await rootDir();
    expect(git(root, ['--check'], result.out).status).toBe(0);
    expect(git(root, [], result.out).status).toBe(0);
    const canonical = await readFile(
      resolve(import.meta.dirname, '../../../docs/examples/scope-a-project.issue-form.yml'),
    );
    expect(await readFile(join(root, formPath))).toEqual(canonical);
    expect(git(root, ['--check'], result.out).status).not.toBe(0);
  });

  it('does not replace an existing file or follow a symlinked directory', async () => {
    const root = await rootDir();
    await mkdir(join(root, '.github/ISSUE_TEMPLATE'), { recursive: true });
    const target = join(root, formPath);
    await writeFile(target, 'existing\n');
    expect(git(root, ['--check'], issueFormPatch()).status).not.toBe(0);
    expect(git(root, [], issueFormPatch()).status).not.toBe(0);
    expect(await readFile(target, 'utf8')).toBe('existing\n');
    await rm(target);
    const linkedTarget = join(root, 'linked-target');
    await writeFile(linkedTarget, 'linked existing\n');
    await symlink(linkedTarget, target);
    expect(git(root, ['--check'], issueFormPatch()).status).not.toBe(0);
    expect(git(root, [], issueFormPatch()).status).not.toBe(0);
    expect(await readFile(linkedTarget, 'utf8')).toBe('linked existing\n');
    await rm(join(root, '.github'), { recursive: true });
    const outside = await rootDir();
    await symlink(outside, join(root, '.github'));
    expect(git(root, ['--check'], issueFormPatch()).status).not.toBe(0);
    expect(git(root, [], issueFormPatch()).status).not.toBe(0);
    await expect(readFile(join(outside, 'ISSUE_TEMPLATE/scope-a-project.yml'))).rejects.toThrow();
  });

  it.each([
    ['setup'],
    ['setup', 'issue-form', '--help'],
    ['setup', 'issue-form', '--output', 'other'],
    ['setup', 'other'],
    ['--config', 'private.json', 'setup', 'issue-form'],
  ])('rejects unsupported arguments %j', async (...args) => {
    const result = await runCli(args);
    expect(result.out).toBe('');
    expect(result.err).toBe('Planner operation unavailable\n');
    expect(result.code).toBe(1);
  });

  it('documents checking, applying and reviewing the patch', async () => {
    const result = await runCli(['--help']);
    const example = '/absolute/issue-form.patch';
    expect(result.out).toContain(`ctr-planner setup issue-form > ${example}`);
    expect(result.out).toContain(`git apply --check ${example} && git apply ${example}`);
    expect(result.out).toContain('Review the new issue form');
    expect(result.err).toBe('');
    const patch = join(await rootDir(), 'issue-form.patch');
    const target = await rootDir();
    await writeFile(patch, issueFormPatch());
    expect(git(target, ['--check', patch], '').status).toBe(0);
    expect(git(target, [patch], '').status).toBe(0);
    expect(await readFile(join(target, formPath), 'utf8')).toContain('name: Scope a project');
  });
});
