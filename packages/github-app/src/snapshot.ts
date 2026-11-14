import { createHash } from 'node:crypto';
import {
  createInstallationClient,
  SnapshotTransportError,
  type InstallationBinding,
} from './installation-client.js';

export type SnapshotReason =
  | 'configuration'
  | 'transport'
  | 'timeout'
  | 'cancelled'
  | 'http'
  | 'response'
  | 'closed'
  | 'stale'
  | 'busy';
export class SnapshotError extends Error {
  constructor(
    public readonly reason: SnapshotReason,
    public readonly status?: number,
  ) {
    super(`Pull request snapshot failed: ${reason}${status ? ` (${status})` : ''}`);
    this.name = 'SnapshotError';
  }
}
export type SnapshotFile = Readonly<{
  filename: string;
  status: string;
  sha: string;
  previousFilename?: string;
  additions: number;
  deletions: number;
  changes: number;
  content: string | null;
}>;
export type PullRequestSnapshot = Readonly<{
  schemaVersion: 1;
  app: InstallationBinding['app'];
  installationId: number;
  repositoryId: number;
  owner: string;
  repo: string;
  pullNumber: number;
  headSha: string;
  baseSha: string;
  mergeBaseSha: string;
  files: readonly SnapshotFile[];
  diff: string;
  contentHash: string;
}>;
export type SnapshotRequest = Readonly<{ pullNumber: number; expectedHeadSha: string }>;
export type SnapshotClient = Readonly<{
  capture(request: SnapshotRequest, signal?: AbortSignal): Promise<PullRequestSnapshot>;
  close(): void;
}>;
const sha = (value: unknown): value is string =>
  typeof value === 'string' && /^[0-9a-f]{40}$/.test(value);
const integer = (value: unknown): value is number =>
  Number.isSafeInteger(value) && (value as number) >= 0;
const record = (value: unknown): Record<string, unknown> => {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new SnapshotError('response');
  return value as Record<string, unknown>;
};
function path(value: unknown): string {
  if (
    typeof value !== 'string' ||
    !value.length ||
    /[\p{Cc}\\]/u.test(value) ||
    /[\uD800-\uDFFF]/u.test(value) ||
    value.split('/').some((segment) => segment === '' || segment === '.' || segment === '..') ||
    Buffer.byteLength(value, 'utf8') > 4096
  )
    throw new SnapshotError('response');
  return value;
}
function metadata(value: unknown, binding: InstallationBinding, number: number) {
  const pr = record(value);
  const base = record(pr.base);
  const head = record(pr.head);
  if (
    pr.number !== number ||
    record(base.repo).id !== binding.repositoryId ||
    !sha(base.sha) ||
    !sha(head.sha) ||
    !integer(pr.changed_files) ||
    pr.changed_files > 300
  )
    throw new SnapshotError('response');
  return { baseSha: base.sha, headSha: head.sha, changedFiles: pr.changed_files };
}
function files(value: unknown, count: number): readonly Omit<SnapshotFile, 'content'>[] {
  if (!Array.isArray(value) || value.length !== count) throw new SnapshotError('response');
  const seen = new Set<string>();
  const result = value.map((item: unknown) => {
    const file = record(item);
    const filename = path(file.filename);
    if (
      seen.has(filename) ||
      !sha(file.sha) ||
      typeof file.status !== 'string' ||
      !['added', 'removed', 'modified', 'renamed', 'copied', 'changed', 'unchanged'].includes(
        file.status,
      ) ||
      !integer(file.additions) ||
      !integer(file.deletions) ||
      !integer(file.changes) ||
      file.changes !== file.additions + file.deletions
    )
      throw new SnapshotError('response');
    seen.add(filename);
    const previous = file.previous_filename;
    if (file.status === 'renamed' && previous === undefined) throw new SnapshotError('response');
    return Object.freeze({
      filename,
      status: file.status,
      sha: file.sha,
      ...(previous !== undefined ? { previousFilename: path(previous) } : {}),
      additions: file.additions,
      deletions: file.deletions,
      changes: file.changes,
    });
  });
  result.sort((a, b) => (a.filename < b.filename ? -1 : a.filename > b.filename ? 1 : 0));
  return Object.freeze(result);
}

function checkDiff(diff: string, entries: readonly Omit<SnapshotFile, 'content'>[]): void {
  if (!entries.length) {
    if (diff !== '') throw new SnapshotError('response');
    return;
  }
  if (!diff.startsWith('diff --git ') || !diff.endsWith('\n')) throw new SnapshotError('response');
  let sections = 0,
    old = 0,
    next = 0,
    added = 0,
    deleted = 0;
  for (const line of diff.slice(0, -1).split('\n')) {
    if (line === '\\ No newline at end of file') continue;
    if (old || next) {
      if (line.startsWith(' ')) {
        old--;
        next--;
      } else if (line.startsWith('-')) {
        old--;
        deleted++;
      } else if (line.startsWith('+')) {
        next--;
        added++;
      } else throw new SnapshotError('response');
      if (old < 0 || next < 0) throw new SnapshotError('response');
    } else if (line.startsWith('diff --git ')) sections++;
    else if (line.startsWith('@@ ')) {
      // The line is already LF-split; Git function context can contain U+2028/U+2029.
      const match = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(?: .*)?$/s.exec(line);
      if (
        !match ||
        !Number.isSafeInteger(Number(match[1])) ||
        !Number.isSafeInteger(Number(match[3]))
      )
        throw new SnapshotError('response');
      old = Number(match[2] ?? 1);
      next = Number(match[4] ?? 1);
      if (!Number.isSafeInteger(old) || !Number.isSafeInteger(next) || old + next === 0)
        throw new SnapshotError('response');
    } else if (
      !/^(?:index |--- |\+\+\+ |new file mode |deleted file mode |old mode |new mode |similarity index |dissimilarity index |rename from |rename to |copy from |copy to )/.test(
        line,
      )
    )
      throw new SnapshotError('response');
  }
  if (
    old ||
    next ||
    sections !== entries.length ||
    added !== entries.reduce((sum, file) => sum + file.additions, 0) ||
    deleted !== entries.reduce((sum, file) => sum + file.deletions, 0)
  )
    throw new SnapshotError('response');
}

function blob(value: unknown, expectedSha: string): { content: string; bytes: number } {
  const entry = record(value);
  if (
    entry.sha !== expectedSha ||
    entry.encoding !== 'base64' ||
    !integer(entry.size) ||
    entry.size > 512 * 1024 ||
    typeof entry.content !== 'string' ||
    entry.content.length > 768 * 1024
  )
    throw new SnapshotError('response');
  const encoded = entry.content.replace(/[\r\n]/g, '');
  const bytes = Buffer.from(encoded, 'base64');
  if (
    bytes.toString('base64') !== encoded ||
    bytes.length !== entry.size ||
    bytes.length > 512 * 1024 ||
    createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex') !== expectedSha
  )
    throw new SnapshotError('response');
  let content: string;
  try {
    content = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    throw new SnapshotError('response');
  }
  if (content.includes('\0')) throw new SnapshotError('response');
  return { content, bytes: bytes.length };
}

/** Internal transport seam. The package entrypoint binds trusted configuration and fetch. */
export function createSnapshotClientInternal(
  reference: InstallationBinding,
  env: NodeJS.ProcessEnv,
  transport: typeof fetch = fetch,
): SnapshotClient {
  const binding = Object.freeze({ ...reference });
  let client: ReturnType<typeof createInstallationClient>;
  try {
    client = createInstallationClient(binding, env, transport);
  } catch {
    throw new SnapshotError('configuration');
  }
  let active: AbortController | undefined;
  let closed = false;
  return Object.freeze({
    async capture(input: SnapshotRequest, signal?: AbortSignal): Promise<PullRequestSnapshot> {
      if (closed) throw new SnapshotError('closed');
      if (active) throw new SnapshotError('busy');
      const { pullNumber, expectedHeadSha } = { ...input };
      if (!integer(pullNumber) || pullNumber < 1 || !sha(expectedHeadSha))
        throw new SnapshotError('configuration');
      const controller = new AbortController();
      active = controller;
      let timedOut = false;
      const abort = () => controller.abort();
      signal?.addEventListener('abort', abort, { once: true });
      if (signal?.aborted) controller.abort();
      const timer = setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, 30000);
      const check = () => {
        if (closed) throw new SnapshotError('closed');
        if (timedOut) throw new SnapshotError('timeout');
        if (signal?.aborted) throw new SnapshotError('cancelled');
      };
      try {
        check();
        const initial = metadata(
          await client.request({ kind: 'pull', number: pullNumber }, controller.signal),
          binding,
          pullNumber,
        );
        if (initial.headSha !== expectedHeadSha) throw new SnapshotError('stale');
        const comparison = record(
          await client.request(
            { kind: 'compare', baseSha: initial.baseSha, headSha: initial.headSha, format: 'json' },
            controller.signal,
          ),
        );
        const mergeBaseSha = record(comparison.merge_base_commit).sha;
        if (record(comparison.base_commit).sha !== initial.baseSha || !sha(mergeBaseSha))
          throw new SnapshotError('response');
        const changedFiles = files(comparison.files, initial.changedFiles);
        const diff = await client.request(
          { kind: 'compare', baseSha: initial.baseSha, headSha: initial.headSha, format: 'diff' },
          controller.signal,
        );
        if (
          typeof diff !== 'string' ||
          Buffer.byteLength(diff, 'utf8') > 2 * 1024 * 1024 ||
          (initial.changedFiles > 0 && !diff.length)
        )
          throw new SnapshotError('response');
        checkDiff(diff, changedFiles);
        const fullFiles: SnapshotFile[] = [];
        let totalBytes = 0;
        for (const entry of changedFiles) {
          let content: string | null = null;
          if (entry.status !== 'removed') {
            const text = blob(
              await client.request({ kind: 'blob', sha: entry.sha }, controller.signal),
              entry.sha,
            );
            totalBytes += text.bytes;
            if (totalBytes > 4 * 1024 * 1024) throw new SnapshotError('response');
            content = text.content;
          }
          fullFiles.push(Object.freeze({ ...entry, content }));
          check();
        }
        const final = metadata(
          await client.request({ kind: 'pull', number: pullNumber }, controller.signal),
          binding,
          pullNumber,
        );
        if (
          final.headSha !== initial.headSha ||
          final.baseSha !== initial.baseSha ||
          final.changedFiles !== initial.changedFiles
        )
          throw new SnapshotError('stale');
        check();
        const content = {
          schemaVersion: 1 as const,
          app: binding.app,
          installationId: binding.installationId,
          repositoryId: binding.repositoryId,
          owner: binding.owner,
          repo: binding.repo,
          pullNumber,
          headSha: initial.headSha,
          baseSha: initial.baseSha,
          mergeBaseSha,
          files: Object.freeze(fullFiles),
          diff,
        };
        return Object.freeze({
          ...content,
          contentHash: createHash('sha256').update(JSON.stringify(content)).digest('hex'),
        });
      } catch (error) {
        check();
        if (error instanceof SnapshotError) throw error;
        if (error instanceof SnapshotTransportError)
          throw new SnapshotError(error.reason, error.status);
        throw new SnapshotError('transport');
      } finally {
        clearTimeout(timer);
        signal?.removeEventListener('abort', abort);
        active = undefined;
      }
    },
    close() {
      closed = true;
      active?.abort();
      client.close();
    },
  });
}
