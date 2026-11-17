import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { open, realpath, type FileHandle } from 'node:fs/promises';
import { isAbsolute, relative, resolve } from 'node:path';

const MAX_MANIFEST = 64 * 1024;
const MAX_FILE = 1024 * 1024;
const MAX_TOTAL = 8 * 1024 * 1024;
const SHA256 = /^[a-f0-9]{64}$/;
const SEVERITY = { blocking: 'blocker', major: 'high', minor: 'medium' } as const;

export class EvaluationCorpusError extends Error {
  constructor(
    readonly reason:
      | 'invalid_manifest'
      | 'invalid_case'
      | 'unsafe_path'
      | 'unavailable'
      | 'integrity'
      | 'resource_limit'
      | 'cancelled',
  ) {
    super(`Evaluation corpus ${reason}`);
    this.name = 'EvaluationCorpusError';
  }
}

export interface EvaluationExpectation {
  readonly file: string;
  readonly severity: 'blocker' | 'high' | 'medium';
  readonly title: string;
  readonly line?: number;
}

export interface LoadedEvaluationCase {
  readonly id: string;
  readonly caseDigest: string;
  readonly baseDigest: string;
  readonly headDigest: string;
  readonly diffDigest: string;
  readonly repository: 'synthetic/synthetic-review-example';
  readonly path: string;
  readonly headContent: string;
  readonly expected: readonly EvaluationExpectation[];
}

export interface EvaluationCorpusProvenance {
  readonly id: string;
  readonly revision: string;
  readonly format: 'companion-v1+exact-matchers/v1';
  readonly manifestDigest: string;
  readonly cases: readonly {
    readonly id: string;
    readonly caseDigest: string;
    readonly baseDigest: string;
    readonly headDigest: string;
    readonly diffDigest: string;
    readonly expectedFindings: number;
  }[];
}

export interface LoadedEvaluationCorpus {
  readonly id: string;
  readonly revision: string;
  readonly provenance: EvaluationCorpusProvenance;
  readonly cases: readonly LoadedEvaluationCase[];
}

/** A synthetic execution identifier, not a claim about a Git commit. */
export function evaluationHeadSha(headDigest: string): string {
  if (!SHA256.test(headDigest)) fail('invalid_case');
  return createHash('sha1').update('ctr-eval/v1\0').update(headDigest).digest('hex');
}

type ErrorKind = 'invalid_manifest' | 'invalid_case';

function fail(reason: EvaluationCorpusError['reason']): never {
  throw new EvaluationCorpusError(reason);
}

function object(value: unknown, keys: readonly string[], kind: ErrorKind): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail(kind);
  const record = value as Record<string, unknown>;
  if (Object.keys(record).some((key) => !keys.includes(key))) fail(kind);
  return record;
}

function hasControl(value: string): boolean {
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if (code <= 31 || (code >= 127 && code <= 159)) return true;
  }
  return false;
}

function label(value: unknown, max: number, kind: ErrorKind): string {
  if (
    typeof value !== 'string' ||
    !value ||
    value !== value.trim() ||
    Buffer.byteLength(value) > max ||
    Buffer.from(value, 'utf8').toString('utf8') !== value ||
    hasControl(value)
  )
    fail(kind);
  return value;
}

function identifier(value: unknown, kind: ErrorKind): string {
  const result = label(value, 128, kind);
  if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(result)) fail(kind);
  return result;
}

function pathSegments(value: unknown): string[] {
  if (
    typeof value !== 'string' ||
    !value ||
    value !== value.trim() ||
    value.startsWith('/') ||
    /^[a-z]:/i.test(value) ||
    value.includes('\\') ||
    hasControl(value) ||
    Buffer.from(value, 'utf8').toString('utf8') !== value ||
    Buffer.byteLength(value) > 1024
  )
    fail('unsafe_path');
  const parts = value.split('/');
  if (
    parts.length > 32 ||
    parts.some((part) => !part || part === '.' || part === '..' || Buffer.byteLength(part) > 255)
  )
    fail('unsafe_path');
  return parts;
}

function json(text: string, kind: ErrorKind): unknown {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    fail(kind);
  }
  const pending: { value: unknown; depth: number }[] = [{ value, depth: 0 }];
  let nodes = 0;
  while (pending.length) {
    const current = pending.pop()!;
    if (++nodes > 100_000 || current.depth > 32) fail('resource_limit');
    if (current.value && typeof current.value === 'object') {
      for (const child of Object.values(current.value)) {
        if (pending.length + nodes >= 100_000) fail('resource_limit');
        pending.push({ value: child, depth: current.depth + 1 });
      }
    }
  }
  return value;
}

function digest(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function cancelled(signal?: AbortSignal): void {
  if (signal?.aborted) fail('cancelled');
}

/** Linux directory descriptors anchor each path component; no caller path follows a symlink. */
class CorpusFiles {
  private readBytes = 0;

  constructor(
    private readonly root: FileHandle,
    private readonly canonicalRoot: string,
    private readonly signal?: AbortSignal,
  ) {}

  async read(path: unknown, max: number): Promise<{ text: string; digest: string }> {
    const parts = pathSegments(path);
    const owned: FileHandle[] = [];
    let directory = this.root;
    try {
      cancelled(this.signal);
      for (const part of parts.slice(0, -1)) {
        directory = await open(
          `/proc/self/fd/${directory.fd}/${part}`,
          constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
        );
        owned.push(directory);
        cancelled(this.signal);
      }
      const file = await open(
        `/proc/self/fd/${directory.fd}/${parts.at(-1)!}`,
        constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW,
      );
      owned.push(file);
      const before = await file.stat({ bigint: true });
      if (!before.isFile()) fail('unsafe_path');
      const openedPath = await realpath(`/proc/self/fd/${file.fd}`);
      const fromRoot = relative(this.canonicalRoot, openedPath);
      if (!fromRoot || fromRoot === '..' || fromRoot.startsWith('../') || isAbsolute(fromRoot))
        fail('unsafe_path');
      if (before.size > BigInt(max) || before.size + BigInt(this.readBytes) > BigInt(MAX_TOTAL))
        fail('resource_limit');
      const chunks: Buffer[] = [];
      let size = 0;
      while (true) {
        cancelled(this.signal);
        const chunk = Buffer.alloc(
          Math.min(32 * 1024, max - size + 1, MAX_TOTAL - this.readBytes + 1),
        );
        const { bytesRead } = await file.read(chunk, 0, chunk.length, null);
        if (!bytesRead) break;
        size += bytesRead;
        this.readBytes += bytesRead;
        if (size > max || this.readBytes > MAX_TOTAL) fail('resource_limit');
        chunks.push(chunk.subarray(0, bytesRead));
      }
      const after = await file.stat({ bigint: true });
      if (
        before.size !== after.size ||
        before.mtimeNs !== after.mtimeNs ||
        before.ctimeNs !== after.ctimeNs ||
        BigInt(size) !== after.size
      )
        fail('integrity');
      cancelled(this.signal);
      const bytes = Buffer.concat(chunks, size);
      let text: string;
      try {
        text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
      } catch {
        fail('invalid_case');
      }
      if (text.includes('\0')) fail('invalid_case');
      return { text, digest: digest(bytes) };
    } catch (error) {
      if (error instanceof EvaluationCorpusError) throw error;
      const code = error && typeof error === 'object' && 'code' in error ? error.code : null;
      if (code === 'ELOOP' || code === 'ENOTDIR') fail('unsafe_path');
      throw new EvaluationCorpusError('unavailable');
    } finally {
      const closes = await Promise.allSettled(owned.reverse().map((handle) => handle.close()));
      if (closes.some((result) => result.status === 'rejected')) fail('unavailable');
    }
  }
}

function validCaptureDate(value: unknown): boolean {
  if (typeof value !== 'string' || value.length > 40) return false;
  const match =
    /^(\d{4})-(\d{2})-(\d{2})(?:T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2}))?$/.exec(
      value,
    );
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return (
    year > 0 &&
    month >= 1 &&
    month <= 12 &&
    day >= 1 &&
    day <= days[month - 1]! &&
    Number.isFinite(Date.parse(value))
  );
}

async function loadCase(
  entry: Record<string, unknown>,
  files: CorpusFiles,
): Promise<LoadedEvaluationCase> {
  if (typeof entry.sha256 !== 'string' || !SHA256.test(entry.sha256)) fail('invalid_manifest');
  const raw = await files.read(entry.path, MAX_FILE);
  if (raw.digest !== entry.sha256) fail('integrity');
  const value = object(
    json(raw.text, 'invalid_case'),
    ['version', 'id', 'source', 'snapshot', 'diff_path', 'expected_findings', 'labels'],
    'invalid_case',
  );
  if (value.version !== 1) fail('invalid_case');
  const id = identifier(value.id, 'invalid_case');
  const source = object(value.source, ['repo', 'pr', 'captured_at', 'synthetic'], 'invalid_case');
  if (
    source.synthetic !== true ||
    source.repo !== 'synthetic/synthetic-review-example' ||
    source.pr !== 0 ||
    !validCaptureDate(source.captured_at)
  )
    fail('invalid_case');
  const snapshot = object(value.snapshot, ['base', 'head'], 'invalid_case');
  const base = object(snapshot.base, ['path', 'repo_path', 'sha256'], 'invalid_case');
  const head = object(snapshot.head, ['path', 'repo_path', 'sha256'], 'invalid_case');
  pathSegments(base.repo_path);
  pathSegments(head.repo_path);
  if (
    base.repo_path !== head.repo_path ||
    typeof base.sha256 !== 'string' ||
    !SHA256.test(base.sha256) ||
    typeof head.sha256 !== 'string' ||
    !SHA256.test(head.sha256)
  )
    fail('invalid_case');
  const baseFile = await files.read(base.path, MAX_FILE);
  const headFile = await files.read(head.path, MAX_FILE);
  const diff = await files.read(value.diff_path, MAX_FILE);
  if (baseFile.digest !== base.sha256 || headFile.digest !== head.sha256) fail('integrity');
  if (
    !Array.isArray(value.expected_findings) ||
    value.expected_findings.length > 1000 ||
    !Array.isArray(entry.matchers) ||
    entry.matchers.length !== value.expected_findings.length
  )
    fail('invalid_case');
  if (
    !Array.isArray(value.labels) ||
    value.labels.length < 1 ||
    value.labels.length > 32 ||
    value.labels.some(
      (item) =>
        typeof item !== 'string' ||
        !/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(item) ||
        item.length > 64,
    ) ||
    new Set(value.labels).size !== value.labels.length ||
    !value.labels.includes('synthetic')
  )
    fail('invalid_case');
  const expected: EvaluationExpectation[] = [];
  const identities = new Set<string>();
  let lineCount = 1;
  for (const char of headFile.text) if (char === '\n') lineCount++;
  for (let index = 0; index < value.expected_findings.length; index++) {
    const finding = object(
      value.expected_findings[index],
      ['path', 'severity', 'rationale'],
      'invalid_case',
    );
    const matcher = object(entry.matchers[index], ['title', 'line'], 'invalid_manifest');
    const title = label(matcher.title, 200, 'invalid_manifest');
    label(finding.rationale, 4096, 'invalid_case');
    if (
      finding.path !== head.repo_path ||
      typeof finding.severity !== 'string' ||
      !Object.hasOwn(SEVERITY, finding.severity)
    )
      fail('invalid_case');
    if (
      matcher.line !== undefined &&
      (!Number.isSafeInteger(matcher.line) ||
        (matcher.line as number) < 1 ||
        (matcher.line as number) > lineCount)
    )
      fail('invalid_manifest');
    const expectation: EvaluationExpectation = {
      file: head.repo_path as string,
      severity: SEVERITY[finding.severity as keyof typeof SEVERITY],
      title,
      ...(matcher.line === undefined ? {} : { line: matcher.line as number }),
    };
    const key = JSON.stringify([
      expectation.file,
      expectation.severity,
      expectation.title,
      expectation.line ?? null,
    ]);
    if (identities.has(key)) fail('invalid_manifest');
    identities.add(key);
    expected.push(Object.freeze(expectation));
  }
  return Object.freeze({
    id,
    caseDigest: raw.digest,
    baseDigest: baseFile.digest,
    headDigest: headFile.digest,
    diffDigest: diff.digest,
    repository: 'synthetic/synthetic-review-example',
    path: head.repo_path as string,
    headContent: headFile.text,
    expected: Object.freeze(expected),
  });
}

/** Admit a bounded, hash-pinned synthetic subset of the draft companion v1 corpus. */
export async function loadEvaluationCorpus(
  root: string,
  manifestPath: string,
  signal?: AbortSignal,
): Promise<LoadedEvaluationCorpus> {
  cancelled(signal);
  if (process.platform !== 'linux') fail('unavailable');
  let handle: FileHandle | undefined;
  try {
    const absolute = resolve(root);
    handle = await open(
      absolute,
      constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
    );
    const opened = await handle.stat({ bigint: true });
    // Inspect the object actually opened, not a pathname checked before open.
    // This also refuses symlinked ancestors and renamed roots before file reads.
    const canonical = await realpath(`/proc/self/fd/${handle.fd}`);
    if (!opened.isDirectory() || canonical !== absolute) fail('unsafe_path');
    const files = new CorpusFiles(handle, canonical, signal);
    const manifest = await files.read(manifestPath, MAX_MANIFEST);
    const value = object(
      json(manifest.text, 'invalid_manifest'),
      ['version', 'id', 'corpusRevision', 'cases'],
      'invalid_manifest',
    );
    if (value.version !== 1) fail('invalid_manifest');
    const id = identifier(value.id, 'invalid_manifest');
    const revision = label(value.corpusRevision, 256, 'invalid_manifest');
    if (!Array.isArray(value.cases) || !value.cases.length || value.cases.length > 32)
      fail('invalid_manifest');
    const cases: LoadedEvaluationCase[] = [];
    const ids = new Set<string>();
    const paths = new Set<string>();
    for (const input of value.cases) {
      cancelled(signal);
      const entry = object(input, ['path', 'sha256', 'matchers'], 'invalid_manifest');
      pathSegments(entry.path);
      if (paths.has(entry.path as string)) fail('invalid_manifest');
      paths.add(entry.path as string);
      const loaded = await loadCase(entry, files);
      if (ids.has(loaded.id)) fail('invalid_manifest');
      ids.add(loaded.id);
      cases.push(loaded);
    }
    const provenance: EvaluationCorpusProvenance = Object.freeze({
      id,
      revision,
      format: 'companion-v1+exact-matchers/v1',
      manifestDigest: manifest.digest,
      cases: Object.freeze(
        cases.map(({ id: caseId, caseDigest, baseDigest, headDigest, diffDigest, expected }) =>
          Object.freeze({
            id: caseId,
            caseDigest,
            baseDigest,
            headDigest,
            diffDigest,
            expectedFindings: expected.length,
          }),
        ),
      ),
    });
    cancelled(signal);
    return Object.freeze({ id, revision, provenance, cases: Object.freeze(cases) });
  } catch (error) {
    if (error instanceof EvaluationCorpusError) throw error;
    const code = error && typeof error === 'object' && 'code' in error ? error.code : null;
    if (code === 'ELOOP' || code === 'ENOTDIR') fail('unsafe_path');
    throw new EvaluationCorpusError('unavailable');
  } finally {
    if (handle) {
      try {
        await handle.close();
      } catch {
        fail('unavailable');
      }
    }
  }
}
