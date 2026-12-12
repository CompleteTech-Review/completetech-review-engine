import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { devNull, tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { promisify } from 'node:util';
import {
  MAX_REVIEW_FILE_ATTRIBUTE_BYTES,
  REVIEW_FILE_ATTRIBUTE_NAMES,
  REVIEW_FILE_SELECTION_VERSION,
  selectReviewFiles,
  type ReviewFileSelectionInput,
} from '@ctr/core';
import type { PullRequestSnapshot } from './snapshot.js';

type SnapshotMetadata = Pick<
  PullRequestSnapshot,
  'baseSha' | 'headSha' | 'repositoryId' | 'contentHash' | 'files'
>;
type AttributeSelectionInput = Pick<
  ReviewFileSelectionInput,
  'baseSha' | 'attributeBaseSha' | 'headSha' | 'files' | 'attributeOutput'
>;

export type BaseReviewFileAttributes = Readonly<
  AttributeSelectionInput & {
    version: 'ctr-base-review-attributes-v1';
    selectionVersion: typeof REVIEW_FILE_SELECTION_VERSION;
    gitVersion: string;
    repositoryId: number;
    snapshotContentHash: string;
    contentHash: string;
  }
>;

export class BaseReviewFileAttributesError extends Error {
  constructor(readonly reason: 'invalid_input' | 'capture_failed' | 'cancelled') {
    super('Base review file attribute capture ' + reason);
    this.name = 'BaseReviewFileAttributesError';
  }
}

const SHA1 = /^[0-9a-f]{40}$/;
const SHA256 = /^[0-9a-f]{64}$/;
const GIT_ARGUMENT_BYTES = 64 * 1024;
const GIT_DEADLINE_MS = 15_000;
const execGit = promisify(execFile);
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

function checkedPath(path: string): string {
  // Match the snapshot and selector's repository-relative path domain before writing to Git.
  if (
    typeof path !== 'string' ||
    path.length > 4096 ||
    /[\p{Cc}\\\uD800-\uDFFF]/u.test(path) ||
    path.split('/').some((part) => part === '' || part === '.' || part === '..') ||
    Buffer.byteLength(path) > 4096
  )
    throw new BaseReviewFileAttributesError('invalid_input');
  return path;
}

function attributeBatches(paths: readonly string[]): string[][] {
  const batches: string[][] = [];
  const seen = new Set<string>();
  let batch: string[] = [];
  let batchBytes = 0;
  let totalBytes = 0;
  for (const path of paths) {
    const parents = path.split('/').slice(0, -1);
    let prefix = '';
    for (const directory of ['', ...parents]) {
      if (directory) prefix += directory + '/';
      const file = prefix + '.gitattributes';
      if (seen.has(file)) continue;
      const bytes = Buffer.byteLength(file) + 1;
      totalBytes += bytes;
      if (totalBytes > MAX_REVIEW_FILE_ATTRIBUTE_BYTES)
        throw new BaseReviewFileAttributesError('invalid_input');
      if (batchBytes + bytes > GIT_ARGUMENT_BYTES) {
        batches.push(batch);
        batch = [];
        batchBytes = 0;
      }
      seen.add(file);
      batch.push(file);
      batchBytes += bytes;
    }
  }
  if (batch.length) batches.push(batch);
  return batches;
}

async function runGit(
  directory: string,
  env: NodeJS.ProcessEnv,
  signal: AbortSignal,
  args: string[],
  stdin?: string,
): Promise<string> {
  signal.throwIfAborted();
  const invocation = execGit('git', ['--no-pager', ...args], {
    cwd: directory,
    env,
    signal,
    encoding: 'buffer',
    maxBuffer: MAX_REVIEW_FILE_ATTRIBUTE_BYTES,
    killSignal: 'SIGKILL',
  });
  const closed = new Promise<void>((resolve) => invocation.child.once('close', () => resolve()));
  let inputFailed = false;
  if (stdin !== undefined) {
    const stream = invocation.child.stdin!;
    stream.once('error', () => {
      inputFailed = true;
    });
    stream.end(stdin);
  }
  try {
    const { stdout, stderr } = await invocation;
    if (inputFailed || stderr.length) throw new BaseReviewFileAttributesError('capture_failed');
    return utf8.decode(stdout);
  } finally {
    await closed;
  }
}

/**
 * Resolve the attributes of a previously verified snapshot against a stable, operator-owned local
 * Git object directory. The temporary bare repository shares only that object directory, never
 * its refs, configuration, index or workspace. The receipt binds the inputs for replay. Callers
 * still own the admitted snapshot binding and persistence.
 */
export async function captureBaseReviewFileAttributes(
  objectDirectory: string,
  snapshot: SnapshotMetadata,
  signal?: AbortSignal,
): Promise<BaseReviewFileAttributes> {
  try {
    signal?.throwIfAborted();
    const { baseSha, headSha, repositoryId, contentHash: snapshotContentHash } = snapshot;
    if (
      !isAbsolute(objectDirectory) ||
      !SHA1.test(baseSha) ||
      !SHA1.test(headSha) ||
      !SHA256.test(snapshotContentHash) ||
      !Number.isSafeInteger(repositoryId) ||
      repositoryId < 1 ||
      snapshot.files.length > 300
    )
      throw new BaseReviewFileAttributesError('invalid_input');
    const files = Object.freeze(
      snapshot.files
        .map(({ filename, previousFilename }) =>
          Object.freeze({
            path: checkedPath(filename),
            ...(previousFilename === undefined
              ? {}
              : { previousPath: checkedPath(previousFilename) }),
          }),
        )
        .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)),
    );
    const current = files.map(({ path }) => path);
    if (new Set(current).size !== current.length)
      throw new BaseReviewFileAttributesError('invalid_input');
    const paths = [
      ...new Set(files.flatMap(({ path, previousPath }) => [path, previousPath ?? path])),
    ].sort();
    const batches = attributeBatches(paths);
    const deadline = AbortSignal.timeout(GIT_DEADLINE_MS);
    const active = signal ? AbortSignal.any([signal, deadline]) : deadline;
    const directory = await mkdtemp(join(tmpdir(), 'ctr-base-review-attributes-'));
    let receipt: BaseReviewFileAttributes;
    try {
      const env = {
        PATH: process.env.PATH,
        LC_ALL: 'C',
        GIT_ATTR_NOSYSTEM: '1',
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_CONFIG_GLOBAL: devNull,
        GIT_NO_REPLACE_OBJECTS: '1',
        GIT_NO_LAZY_FETCH: '1',
        GIT_ALLOW_PROTOCOL: '',
      };
      await runGit(directory, env, active, [
        'init',
        '--quiet',
        '--bare',
        '--template=',
        '--object-format=sha1',
      ]);
      const objectEnv = { ...env, GIT_OBJECT_DIRECTORY: objectDirectory };
      const git = (args: string[], stdin?: string) =>
        runGit(directory, objectEnv, active, args, stdin);
      const gitVersion = (await git(['--version'])).trim();
      const type = await git(['cat-file', '-t', baseSha]);
      if (!/^git version [^\r\n]{1,128}$/.test(gitVersion) || type.trim() !== 'commit')
        throw new BaseReviewFileAttributesError('capture_failed');

      // Git can report unspecified attributes for missing blobs. Check the applicable tree entries
      // and bound the total attribute source size before asking Git to interpret the source.
      let sourceBytes = 0;
      for (const batch of batches) {
        const result = await git([
          '--literal-pathspecs',
          'ls-tree',
          '--full-tree',
          '-l',
          '-z',
          baseSha,
          '--',
          ...batch,
        ]);
        if (!result) continue;
        if (!result.endsWith('\0')) throw new BaseReviewFileAttributesError('capture_failed');
        const expected = new Set(batch);
        for (const entry of result.slice(0, -1).split('\0')) {
          const match = /^100(?:644|755) blob [0-9a-f]{40} +(\d+)\t(.+)$/s.exec(entry);
          if (!match || !expected.delete(match[2]!))
            throw new BaseReviewFileAttributesError('capture_failed');
          sourceBytes += Number(match[1]);
          if (sourceBytes > MAX_REVIEW_FILE_ATTRIBUTE_BYTES)
            throw new BaseReviewFileAttributesError('capture_failed');
        }
      }
      const attributeOutput = await git(
        [
          '-c',
          'core.attributesFile=' + devNull,
          'check-attr',
          '--source=' + baseSha,
          '-z',
          '--stdin',
          ...REVIEW_FILE_ATTRIBUTE_NAMES,
        ],
        paths.length ? paths.join('\0') + '\0' : '',
      );
      const input = { baseSha, attributeBaseSha: baseSha, headSha, files, attributeOutput };
      selectReviewFiles({ ...input, mandatoryAgents: [], floorAgents: [] });
      const record = {
        version: 'ctr-base-review-attributes-v1' as const,
        selectionVersion: REVIEW_FILE_SELECTION_VERSION,
        gitVersion,
        repositoryId,
        snapshotContentHash,
        ...input,
      };
      const contentHash = createHash('sha256').update(JSON.stringify(record)).digest('hex');
      receipt = Object.freeze({ ...record, contentHash });
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
    active.throwIfAborted();
    return receipt;
  } catch (error) {
    if (signal?.aborted) throw new BaseReviewFileAttributesError('cancelled');
    if (error instanceof BaseReviewFileAttributesError) throw error;
    throw new BaseReviewFileAttributesError('capture_failed');
  }
}
