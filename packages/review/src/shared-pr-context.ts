import { createHash } from 'node:crypto';

const DOMAIN = 'ctr-shared-pr-context-v1\n';
const INPUT_BYTES = 16_777_216;
const CAPTURE_BYTES = 10_485_760;
const MAX_BUDGET = 8_388_608;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SHA1 = /^[0-9a-f]{40}$/;
const SHA256 = /^[0-9a-f]{64}$/;
const SEGMENT = /^[A-Za-z0-9_.-]{1,100}$/;
const BINDING = [
  'tenantId',
  'runId',
  'snapshotId',
  'repositoryId',
  'pullNumber',
  'headSha',
  'app',
  'installationId',
  'githubAppId',
  'githubInstallationId',
  'githubRepositoryId',
  'owner',
  'repo',
] as const;
const CAPTURE_BINDING = [
  'tenantId',
  'runId',
  'snapshotId',
  'repositoryId',
  'pullNumber',
  'headSha',
  'app',
  'installationId',
  'githubAppId',
] as const;
const SECTION = [
  'formatVersion',
  'status',
  'tenantId',
  'runId',
  'snapshotId',
  'headSha',
  'sourceId',
  'sourceDigest',
  'items',
] as const;
export class SharedPrContextError extends Error {
  constructor(readonly reason: 'invalid_input' | 'budget_exceeded') {
    super(`Shared PR context ${reason}`);
    this.name = 'SharedPrContextError';
  }
}
const invalid = (): never => {
  throw new SharedPrContextError('invalid_input');
};
const byteLength = (s: string) => Buffer.byteLength(s, 'utf8');
function validString(s: string): boolean {
  return !s.includes(String.fromCharCode(0)) && !/[\uD800-\uDFFF]/u.test(s);
}
function copyGraph(input: unknown, byteLimit: number): unknown {
  let nodes = 0,
    bytes = 0;
  const active = new Set<object>();
  const add = (s: string) => {
    if (!validString(s)) invalid();
    bytes += byteLength(s);
    if (bytes > byteLimit) invalid();
  };
  function copy(v: unknown, depth: number): unknown {
    if (++nodes > 100_000 || depth > 16) invalid();
    if (typeof v === 'string') {
      add(v);
      return v;
    }
    if (v === null || typeof v === 'boolean') return v;
    if (typeof v === 'number') {
      if (!Number.isFinite(v) || Object.is(v, -0)) invalid();
      return v;
    }
    if (!v || typeof v !== 'object' || active.has(v)) return invalid();
    const proto = Object.getPrototypeOf(v);
    if (Array.isArray(v) ? proto !== Array.prototype : proto !== Object.prototype && proto !== null)
      invalid();
    active.add(v);
    try {
      const keys = Reflect.ownKeys(v);
      if (keys.length > 100_001 || keys.some((key) => typeof key !== 'string')) invalid();
      if (Array.isArray(v)) {
        const length = Object.getOwnPropertyDescriptor(v, 'length')?.value;
        if (!Number.isSafeInteger(length) || length > 100_000 || keys.length !== length + 1)
          invalid();
        const result: unknown[] = [];
        for (let i = 0; i < length; i++) {
          add(String(i));
          const d = Object.getOwnPropertyDescriptor(v, String(i));
          if (!d || !('value' in d) || !d.enumerable)
            throw new SharedPrContextError('invalid_input');
          result.push(copy(d.value, depth + 1));
        }
        return result;
      }
      const result: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
      for (const key of keys as string[]) {
        add(key);
        const d = Object.getOwnPropertyDescriptor(v, key);
        if (!d || !('value' in d) || !d.enumerable) throw new SharedPrContextError('invalid_input');
        Object.defineProperty(result, key, { value: copy(d.value, depth + 1), enumerable: true });
      }
      return result;
    } finally {
      active.delete(v);
    }
  }
  return copy(input, 0);
}
function object(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return invalid();
  const v = value as Record<string, unknown>;
  const actual = Object.keys(v);
  if (actual.length !== keys.length || actual.some((k) => !keys.includes(k))) invalid();
  return v;
}
function text(value: unknown, max: number): string {
  if (typeof value !== 'string' || !value.trim() || byteLength(value) > max || !validString(value))
    return invalid();
  return value;
}
function positive(value: unknown): number {
  if (!Number.isSafeInteger(value) || (value as number) < 1 || Object.is(value, -0))
    return invalid();
  return value as number;
}
function matched(value: unknown, regex: RegExp): string {
  const s = text(value, 256);
  if (!regex.test(s)) invalid();
  return s;
}
function path(value: unknown): string {
  const s = text(value, 4096);
  if (
    s.includes('\\') ||
    /[\p{Cc}]/u.test(s) ||
    s.split('/').some((part) => !part || part === '.' || part === '..')
  )
    invalid();
  return s;
}
function digest(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}
function encodeBounded(value: unknown, budget: number): string {
  const parts: string[] = [];
  let bytes = 0;
  const append = (piece: string) => {
    bytes += byteLength(piece);
    if (bytes > budget) throw new SharedPrContextError('budget_exceeded');
    parts.push(piece);
  };
  const emitString = (value: string) => {
    append('"');
    for (let start = 0; start < value.length;) {
      let end = Math.min(start + 4096, value.length);
      const last = value.charCodeAt(end - 1);
      if (end < value.length && last >= 0xd800 && last <= 0xdbff) end--;
      append(JSON.stringify(value.slice(start, end))!.slice(1, -1));
      start = end;
    }
    append('"');
  };
  const emit = (v: unknown): void => {
    if (typeof v === 'string') {
      emitString(v);
      return;
    }
    if (v === null || typeof v === 'boolean' || typeof v === 'number') {
      append(JSON.stringify(v)!);
      return;
    }
    if (Array.isArray(v)) {
      append('[');
      v.forEach((entry, index) => {
        if (index) append(',');
        emit(entry);
      });
      append(']');
      return;
    }
    const entries = Object.entries(v as Record<string, unknown>);
    append('{');
    entries.forEach(([key, entry], index) => {
      if (index) append(',');
      emitString(key);
      append(':');
      emit(entry);
    });
    append('}');
  };
  append(DOMAIN);
  emit(value);
  return parts.join('');
}

/** Trusted caller must establish capture and auxiliary source authority independently. */
export function buildSharedPrContext(
  input: unknown,
): Readonly<{ formatVersion: 1; encodedContext: string; contextHash: string; byteLength: number }> {
  let copied: unknown;
  try {
    copied = copyGraph(input, INPUT_BYTES);
  } catch {
    throw new SharedPrContextError('invalid_input');
  }
  try {
    const root = object(copied, ['binding', 'capture', 'auxiliary', 'budgetBytes']);
    const budget = positive(root.budgetBytes);
    if (budget > MAX_BUDGET) invalid();
    const rawBinding = object(root.binding, BINDING);
    const binding = {
      tenantId: matched(rawBinding.tenantId, UUID),
      runId: matched(rawBinding.runId, UUID),
      snapshotId: matched(rawBinding.snapshotId, UUID),
      repositoryId: matched(rawBinding.repositoryId, UUID),
      pullNumber: positive(rawBinding.pullNumber),
      headSha: matched(rawBinding.headSha, SHA1),
      app: rawBinding.app,
      installationId: matched(rawBinding.installationId, UUID),
      githubAppId: positive(rawBinding.githubAppId),
      githubInstallationId: positive(rawBinding.githubInstallationId),
      githubRepositoryId: positive(rawBinding.githubRepositoryId),
      owner: text(rawBinding.owner, 100),
      repo: text(rawBinding.repo, 100),
    };
    if (
      (binding.app !== 'review' && binding.app !== 'planner') ||
      !SEGMENT.test(binding.owner) ||
      !SEGMENT.test(binding.repo) ||
      ['.', '..'].includes(binding.owner) ||
      ['.', '..'].includes(binding.repo)
    )
      invalid();
    const capture = object(root.capture, ['document', 'contentHash', ...CAPTURE_BINDING]);
    for (const key of CAPTURE_BINDING) if (capture[key] !== binding[key]) invalid();
    const document = capture.document;
    if (
      typeof document !== 'string' ||
      byteLength(document) > CAPTURE_BYTES ||
      !validString(document)
    )
      invalid();
    const contentHash = matched(capture.contentHash, SHA256);
    if (digest(document as string) !== contentHash) invalid();
    const parsed: unknown = JSON.parse(document as string);
    const c = object(copyGraph(parsed, INPUT_BYTES), [
      'schemaVersion',
      'app',
      'installationId',
      'repositoryId',
      'owner',
      'repo',
      'pullNumber',
      'headSha',
      'baseSha',
      'mergeBaseSha',
      'files',
      'diff',
    ]);
    if (
      c.schemaVersion !== 1 ||
      c.app !== binding.app ||
      c.installationId !== binding.githubInstallationId ||
      c.repositoryId !== binding.githubRepositoryId ||
      c.owner !== binding.owner ||
      c.repo !== binding.repo ||
      c.pullNumber !== binding.pullNumber ||
      c.headSha !== binding.headSha
    )
      invalid();
    const baseSha = matched(c.baseSha, SHA1),
      mergeBaseSha = matched(c.mergeBaseSha, SHA1);
    if (typeof c.diff !== 'string' || byteLength(c.diff) > 2_097_152) invalid();
    if (!Array.isArray(c.files) || c.files.length > 100) invalid();
    const files: Array<Record<string, unknown>> = [];
    const headFiles: Array<Record<string, unknown>> = [];
    let previous = '',
      total = 0;
    for (const raw of c.files as unknown[]) {
      const candidate = raw as Record<string, unknown>;
      const f = object(
        raw,
        candidate && Object.hasOwn(candidate, 'previousFilename')
          ? [
              'filename',
              'status',
              'sha',
              'previousFilename',
              'additions',
              'deletions',
              'changes',
              'content',
            ]
          : ['filename', 'status', 'sha', 'additions', 'deletions', 'changes', 'content'],
      );
      const filename = path(f.filename);
      if (previous && filename <= previous) invalid();
      previous = filename;
      const status = f.status;
      if (
        typeof status !== 'string' ||
        !['added', 'removed', 'modified', 'renamed', 'copied', 'changed', 'unchanged'].includes(
          status,
        )
      )
        invalid();
      const sha = matched(f.sha, SHA1);
      const prev = Object.hasOwn(f, 'previousFilename') ? path(f.previousFilename) : undefined;
      if (status === 'renamed' && prev === undefined) invalid();
      const nonnegative = (v: unknown) => {
        if (!Number.isSafeInteger(v) || (v as number) < 0 || Object.is(v, -0)) invalid();
        return v as number;
      };
      const additions = nonnegative(f.additions),
        deletions = nonnegative(f.deletions),
        changes = nonnegative(f.changes);
      if (changes !== additions + deletions) invalid();
      const content = f.content;
      if (status === 'removed') {
        if (content !== null) invalid();
      } else {
        if (typeof content !== 'string') invalid();
        const bytes = Buffer.from(content as string, 'utf8');
        total += bytes.length;
        if (bytes.length > 524_288 || total > 4_194_304) invalid();
        if (createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex') !== sha)
          invalid();
      }
      files.push({
        filename,
        status,
        sha,
        ...(prev !== undefined ? { previousFilename: prev } : {}),
        additions,
        deletions,
        changes,
        content,
      });
      headFiles.push({
        filename,
        status,
        sha,
        previousFilename: prev ?? null,
        availability: status === 'removed' ? 'unavailable' : 'head-only',
        content,
      });
    }
    const canonicalCapture = JSON.stringify({
      schemaVersion: 1,
      app: binding.app,
      installationId: binding.githubInstallationId,
      repositoryId: binding.githubRepositoryId,
      owner: binding.owner,
      repo: binding.repo,
      pullNumber: binding.pullNumber,
      headSha: binding.headSha,
      baseSha,
      mergeBaseSha,
      files,
      diff: c.diff,
    });
    if (canonicalCapture !== document) invalid();
    const workerFiles = files
      .filter((f) => f.status !== 'removed')
      .map((f) => ({ path: f.filename, content: f.content }));
    if (
      byteLength(
        JSON.stringify({
          tenantId: binding.tenantId,
          repository: `${binding.owner}/${binding.repo}`,
          pullRequestNumber: binding.pullNumber,
          headSha: binding.headSha,
          files: workerFiles,
          sourceFiles: files,
        }),
      ) > CAPTURE_BYTES
    )
      invalid();
    const aux = object(root.auxiliary, ['symbols', 'requirements', 'evidence']);
    const makeSection = (value: unknown, kind: 'symbols' | 'requirements' | 'evidence') => {
      if (
        value &&
        typeof value === 'object' &&
        (value as Record<string, unknown>).status === 'unknown'
      ) {
        const section = object(value, [
          'formatVersion',
          'status',
          'tenantId',
          'runId',
          'snapshotId',
          'headSha',
        ]);
        if (
          section.formatVersion !== 1 ||
          section.tenantId !== binding.tenantId ||
          section.runId !== binding.runId ||
          section.snapshotId !== binding.snapshotId ||
          section.headSha !== binding.headSha
        )
          invalid();
        return {
          formatVersion: 1,
          status: 'unknown',
          tenantId: binding.tenantId,
          runId: binding.runId,
          snapshotId: binding.snapshotId,
          headSha: binding.headSha,
        };
      }
      const section = object(value, SECTION);
      if (
        section.formatVersion !== 1 ||
        (section.status !== 'complete' && !(kind === 'symbols' && section.status === 'partial')) ||
        section.tenantId !== binding.tenantId ||
        section.runId !== binding.runId ||
        section.snapshotId !== binding.snapshotId ||
        section.headSha !== binding.headSha
      )
        invalid();
      const sourceId = text(section.sourceId, 256),
        sourceDigest = matched(section.sourceDigest, SHA256);
      if (!Array.isArray(section.items) || section.items.length > 1000) invalid();
      const seen = new Set<string>();
      const items = (section.items as unknown[])
        .map((raw) => {
          const item = object(
            raw,
            kind === 'symbols'
              ? ['id', 'file', 'label', 'startLine', 'endLine']
              : kind === 'requirements'
                ? ['id', 'text']
                : ['id', 'summary', 'provenance'],
          );
          const id = text(item.id, 256);
          if (seen.has(id)) invalid();
          seen.add(id);
          if (kind === 'symbols') {
            const file = path(item.file),
              label = text(item.label, 1024),
              startLine = positive(item.startLine),
              endLine = positive(item.endLine);
            if (endLine < startLine || !files.some((f) => f.filename === file)) invalid();
            return { id, file, label, startLine, endLine };
          }
          if (kind === 'requirements') return { id, text: text(item.text, 16384) };
          return {
            id,
            summary: text(item.summary, 16384),
            provenance: text(item.provenance, 1024),
          };
        })
        .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
      return {
        formatVersion: 1,
        status: section.status,
        tenantId: binding.tenantId,
        runId: binding.runId,
        snapshotId: binding.snapshotId,
        headSha: binding.headSha,
        sourceId,
        sourceDigest,
        items,
      };
    };
    const auxiliary = {
      symbols: makeSection(aux.symbols, 'symbols'),
      requirements: makeSection(aux.requirements, 'requirements'),
      evidence: makeSection(aux.evidence, 'evidence'),
    };
    const encodedContext = encodeBounded(
      {
        formatVersion: 1,
        binding,
        captureContentHash: contentHash,
        diff: c.diff,
        headFiles,
        auxiliary,
      },
      budget,
    );
    const length = byteLength(encodedContext);
    return Object.freeze({
      formatVersion: 1 as const,
      encodedContext,
      contextHash: digest(encodedContext),
      byteLength: length,
    });
  } catch (error) {
    if (error instanceof SharedPrContextError) throw error;
    throw new SharedPrContextError('invalid_input');
  }
}
