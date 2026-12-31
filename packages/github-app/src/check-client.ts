import { createAppJwt } from './app-auth.js';
import { cachedToken, invalidateToken, storeToken, type TokenScope } from './token-cache.js';
import { createWriteQueue, WriteQueueError, type WriteQueue } from './write-queue.js';
import type { InstallationBinding } from './installation-client.js';

export type CheckRunBinding = Readonly<InstallationBinding & { appId: number }>;
export type CheckRunStatus = 'queued' | 'in_progress' | 'completed';
export type CheckRunOutput = Readonly<{ title: string; summary: string; text: string }>;
export type CheckRunAnnotation = Readonly<{
  path: string;
  start_line: number;
  end_line: number;
  annotation_level: 'notice' | 'warning' | 'failure';
  message: string;
}>;
export type CheckRunCreate = Readonly<{
  name: string;
  head_sha: string;
  status: 'queued';
  external_id: string;
  details_url: string;
  output?: CheckRunOutput;
}>;
export type CheckRunUpdate =
  | Readonly<{ status: 'in_progress'; started_at: string; details_url: string }>
  | Readonly<{
      status: 'completed';
      conclusion: 'success' | 'failure' | 'neutral' | 'action_required';
      completed_at: string;
      details_url: string;
      output: CheckRunOutput;
    }>;
export type CheckRunMetadata = Readonly<{
  id: number;
  name: string;
  headSha: string;
  externalId: string;
  status: CheckRunStatus;
  conclusion: string | null;
  detailsUrl: string;
}>;
export type CheckRunClient = Readonly<{
  create(request: CheckRunCreate, signal?: AbortSignal): Promise<CheckRunMetadata>;
  get(id: number, signal?: AbortSignal): Promise<CheckRunMetadata>;
  readAnnotations(id: number, headSha: string, signal?: AbortSignal): Promise<CheckRunAnnotations>;
  listHeadCheckRuns?(headSha: string, signal?: AbortSignal): Promise<HeadCheckInventory>;
  update(id: number, request: CheckRunUpdate, signal?: AbortSignal): Promise<CheckRunMetadata>;
  appendAnnotations(
    id: number,
    output: CheckRunOutput,
    annotations: readonly CheckRunAnnotation[],
    signal?: AbortSignal,
  ): Promise<void>;
  close(): void;
}>;
export type HeadCheckRun = Readonly<{
  id: number;
  appId: number;
  name: string;
  headSha: string;
  status: 'queued' | 'in_progress' | 'completed' | 'waiting' | 'requested' | 'pending';
  conclusion: string | null;
}>;
export type HeadCheckInventory = Readonly<{
  installationId: number;
  repositoryId: number;
  headSha: string;
  runs: readonly HeadCheckRun[];
}>;
export type CheckRunAnnotations = Readonly<{
  installationId: number;
  repositoryId: number;
  headSha: string;
  appId: number;
  checkRunId: number;
  annotations: readonly unknown[];
}>;
export type CheckRunReason =
  | 'configuration'
  | 'request'
  | 'transport'
  | 'timeout'
  | 'cancelled'
  | 'http'
  | 'response'
  | 'closed'
  | 'busy'
  | 'uncertain'
  | 'truncated';

export class CheckRunError extends Error {
  constructor(
    readonly reason: CheckRunReason,
    readonly status?: number,
    /** Seconds from a `Retry-After` header on a rejected write, when GitHub sent one. */
    readonly retryAfterSeconds?: number,
  ) {
    super(`Check run request failed: ${reason}${status ? ` (${status})` : ''}`);
    this.name = 'CheckRunError';
  }
}

const fail = (reason: CheckRunReason, status?: number, retryAfter?: number): never => {
  throw new CheckRunError(reason, status, retryAfter);
};
const positive = (value: unknown): value is number =>
  Number.isSafeInteger(value) && (value as number) > 0;
const SHA = /^[0-9a-f]{40}$/;
const SEGMENT = /^[A-Za-z0-9_.-]{1,100}$/;
const TIMESTAMP = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/;
const CONCLUSIONS = new Set(['success', 'failure', 'neutral', 'action_required']);
const MAX_BODY = 1024 * 1024;
const MAX_OUTPUT = 65535;
// These responses reject the write before applying it. Other failures can hide a write.
const ANNOTATION_REJECTION_STATUSES = new Set([400, 401, 403, 404, 422, 429]);
// Every production client shares this budget, even with distinct transport wrappers.
const processWriteQueue = createWriteQueue();

const codePoints = (value: string) => Array.from(value).length;
const httpsUrl = (value: unknown): value is string => {
  if (typeof value !== 'string' || value.length > 2048) return false;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password && url.href === value;
  } catch {
    return false;
  }
};
const text = (value: unknown, min: number, max: number): value is string =>
  typeof value === 'string' &&
  value.length >= min &&
  codePoints(value) <= max &&
  !value.includes('\0');

function projectOutput(output: unknown): CheckRunOutput {
  if (!output || typeof output !== 'object' || Array.isArray(output)) return fail('request');
  const candidate = output as Record<string, unknown>;
  const projected = {
    title: candidate.title,
    summary: candidate.summary,
    text: candidate.text,
  };
  if (
    !text(projected.title, 1, 255) ||
    !text(projected.summary, 1, MAX_OUTPUT) ||
    !text(projected.text, 0, MAX_OUTPUT)
  )
    return fail('request');
  return projected as CheckRunOutput;
}

function projectCreate(request: CheckRunCreate): {
  name: string;
  head_sha: string;
  status: 'queued';
  external_id: string;
  details_url: string;
  output?: CheckRunOutput;
} {
  if (
    !request ||
    request.status !== 'queued' ||
    !text(request.name, 1, 255) ||
    typeof request.head_sha !== 'string' ||
    !SHA.test(request.head_sha) ||
    !text(request.external_id, 1, 255) ||
    !httpsUrl(request.details_url)
  )
    return fail('request');
  const output = request.output === undefined ? undefined : projectOutput(request.output);
  return {
    name: request.name,
    head_sha: request.head_sha,
    status: request.status,
    external_id: request.external_id,
    details_url: request.details_url,
    ...(output === undefined ? {} : { output }),
  };
}

function validateUpdate(id: number, request: CheckRunUpdate): void {
  if (!positive(id) || !request || !httpsUrl(request.details_url)) return fail('request');
  if (request.status === 'in_progress') {
    if (typeof request.started_at !== 'string' || !TIMESTAMP.test(request.started_at))
      fail('request');
  } else if (request.status === 'completed') {
    const output = request.output as Record<string, unknown> | undefined;
    if (
      !CONCLUSIONS.has(request.conclusion) ||
      typeof request.completed_at !== 'string' ||
      !TIMESTAMP.test(request.completed_at) ||
      !output ||
      !text(output.title, 1, 255) ||
      !text(output.summary, 1, MAX_OUTPUT) ||
      !text(output.text, 0, MAX_OUTPUT)
    )
      fail('request');
  } else fail('request');
}

function annotationCount(value: unknown): number {
  const count = (value as { output?: { annotations_count?: unknown } })?.output?.annotations_count;
  if (count !== 0 && !positive(count)) return fail('response');
  return count;
}

type CheckPermission = 'read' | 'write';
type AnnotationBatchWrite = { mayHaveApplied: boolean };

function tokenResponse(
  value: unknown,
  repositoryId: number,
  permission: CheckPermission,
): { value: string; expires: number } {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return fail('response');
  const v = value as Record<string, unknown>;
  if (
    typeof v.token !== 'string' ||
    !/^[\x21-\x7e]{1,4096}$/.test(v.token) ||
    typeof v.expires_at !== 'string' ||
    !TIMESTAMP.test(v.expires_at)
  )
    return fail('response');
  const expires = Date.parse(v.expires_at);
  if (
    !Number.isFinite(expires) ||
    new Date(expires).toISOString() !==
      (v.expires_at.includes('.') ? v.expires_at : v.expires_at.replace('Z', '.000Z')) ||
    expires <= Date.now() + 60000 ||
    expires > Date.now() + 65 * 60000
  )
    return fail('response');
  const permissions = v.permissions as Record<string, unknown> | undefined;
  if (
    !permissions ||
    typeof permissions !== 'object' ||
    Array.isArray(permissions) ||
    permissions.checks !== permission ||
    Object.entries(permissions).some(
      ([key, level]) => !(key === 'checks' && level === permission) && key !== 'metadata',
    ) ||
    (permissions.metadata !== undefined && permissions.metadata !== 'read')
  )
    return fail('response');
  if (
    v.repositories !== undefined &&
    (!Array.isArray(v.repositories) ||
      v.repositories.length !== 1 ||
      (v.repositories[0] as Record<string, unknown> | null)?.id !== repositoryId)
  )
    return fail('response');
  return { value: v.token, expires };
}

async function readJson(response: Response, signal: AbortSignal): Promise<unknown> {
  if (!response.body) return fail('response');
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  const abort = () => {
    void reader.cancel().catch(() => {});
  };
  signal.addEventListener('abort', abort, { once: true });
  try {
    for (;;) {
      if (signal.aborted) return fail('cancelled');
      const item = await reader.read();
      if (signal.aborted) return fail('cancelled');
      if (item.done) break;
      size += item.value.length;
      if (size > MAX_BODY) return fail('response');
      chunks.push(item.value);
    }
    if (signal.aborted) return fail('cancelled');
    const decoded = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(
      Buffer.concat(chunks),
    );
    return JSON.parse(decoded) as unknown;
  } catch (error) {
    if (error instanceof CheckRunError) throw error;
    return signal.aborted ? fail('cancelled') : fail('response');
  } finally {
    signal.removeEventListener('abort', abort);
    await reader.cancel().catch(() => {});
  }
}

function retryAfter(headers: Headers): number | undefined {
  const value = headers.get('retry-after');
  return value !== null && /^\d{1,6}$/.test(value) ? Number(value) : undefined;
}

/**
 * Internal seam: production pins the origin to api.github.com; tests inject `transport`.
 * The caller must supply a trusted binding (installation, repository and the App's
 * numeric ID); this client does not authorize tenant claims.
 */
export function createCheckRunClientInternal(
  input: CheckRunBinding,
  environment: NodeJS.ProcessEnv,
  transport: typeof fetch = fetch,
  queue: WriteQueue = processWriteQueue,
): CheckRunClient {
  const binding = { ...input };
  if (
    (binding.app !== 'review' && binding.app !== 'planner') ||
    !positive(binding.appId) ||
    !positive(binding.installationId) ||
    !positive(binding.repositoryId) ||
    typeof binding.owner !== 'string' ||
    typeof binding.repo !== 'string' ||
    !SEGMENT.test(binding.owner) ||
    !SEGMENT.test(binding.repo) ||
    ['.', '..'].includes(binding.owner) ||
    ['.', '..'].includes(binding.repo)
  )
    return fail('configuration');
  const prefix = binding.app === 'review' ? 'CTR_REVIEW_APP' : 'CTR_PLANNER_APP';
  const env = {
    [`${prefix}_CLIENT_ID`]: environment[`${prefix}_CLIENT_ID`],
    [`${prefix}_PRIVATE_KEY_PATH`]: environment[`${prefix}_PRIVATE_KEY_PATH`],
  };
  const base = `/repos/${binding.owner}/${binding.repo}/check-runs`;
  const scope: TokenScope = {
    app: binding.app,
    appId: binding.appId,
    clientId: env[`${prefix}_CLIENT_ID`],
    keyPath: env[`${prefix}_PRIVATE_KEY_PATH`],
    installationId: binding.installationId,
    repositories: [binding.repositoryId],
    permissions: { checks: 'write' },
  };
  const readScope: TokenScope = { ...scope, permissions: { checks: 'read' } };
  const scopeFor = (permission: CheckPermission) => (permission === 'read' ? readScope : scope);
  const installationId = String(binding.installationId);
  let closed = false;
  const appending = new Set<number>();
  const pendingUpdates = new Map<number, number>();
  const uncertain = new Set<number>();
  const lifetime = new AbortController();

  async function exchange(
    method: 'GET' | 'POST' | 'PATCH',
    path: string,
    credential: string,
    body: object | undefined,
    expected: number,
    signal: AbortSignal | undefined,
    permission: CheckPermission = 'write',
    batch?: AnnotationBatchWrite,
  ): Promise<unknown> {
    if (closed) return fail('closed');
    if (signal?.aborted) return fail('cancelled');
    const controller = new AbortController();
    const abort = () => controller.abort();
    signal?.addEventListener('abort', abort, { once: true });
    lifetime.signal.addEventListener('abort', abort, { once: true });
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, 10000);
    try {
      const request: RequestInit = {
        method,
        redirect: 'manual',
        signal: controller.signal,
        headers: {
          Accept: 'application/vnd.github+json',
          Authorization: `Bearer ${credential}`,
          'Content-Type': 'application/json',
          'User-Agent': 'ctr-check-publisher',
          'X-GitHub-Api-Version': '2026-03-10',
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      };
      if (batch) batch.mayHaveApplied = true;
      const response = await transport(new URL(path, 'https://api.github.com'), request);
      if (batch && ANNOTATION_REJECTION_STATUSES.has(response.status)) batch.mayHaveApplied = false;
      if (response.status === 401) invalidateToken(transport, scopeFor(permission), credential);
      if (controller.signal.aborted) {
        await response.body?.cancel().catch(() => {});
        return fail('cancelled');
      }
      const retry = retryAfter(response.headers);
      if (method !== 'GET' && retry !== undefined) queue.pause(installationId, retry * 1000);
      if (response.status !== expected) {
        await response.body?.cancel().catch(() => {});
        return fail('http', response.status, retry);
      }
      return await readJson(response, controller.signal);
    } catch (error) {
      if (closed) return fail('closed');
      if (timedOut) return fail('timeout');
      if (signal?.aborted) return fail('cancelled');
      if (error instanceof CheckRunError) throw error;
      return fail('transport');
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      lifetime.signal.removeEventListener('abort', abort);
    }
  }

  async function scheduled<T>(
    method: string,
    work: (signal: AbortSignal) => Promise<T>,
    signal?: AbortSignal,
  ): Promise<T> {
    if (closed) return fail('closed');
    const combined = signal ? AbortSignal.any([signal, lifetime.signal]) : lifetime.signal;
    try {
      return await queue.schedule({ installationId, method }, work, combined);
    } catch (error) {
      if (closed) return fail('closed');
      if (combined.aborted) return fail('cancelled');
      if (error instanceof WriteQueueError)
        return fail(error.reason === 'busy' ? 'busy' : 'configuration');
      throw error;
    }
  }

  async function mint(signal: AbortSignal, permission: CheckPermission = 'write'): Promise<string> {
    let jwt: string;
    try {
      jwt = await createAppJwt(binding.app, env);
    } catch {
      return fail('configuration');
    }
    const minted = tokenResponse(
      await exchange(
        'POST',
        `/app/installations/${binding.installationId}/access_tokens`,
        jwt,
        { repository_ids: [binding.repositoryId], permissions: { checks: permission } },
        201,
        signal,
        permission,
      ),
      binding.repositoryId,
      permission,
    );
    if (closed) return fail('closed');
    if (signal.aborted) return fail('cancelled');
    storeToken(transport, scopeFor(permission), minted);
    return minted.value;
  }

  async function credential(
    signal: AbortSignal | undefined,
    permission: CheckPermission = 'write',
  ): Promise<string> {
    if (closed) return fail('closed');
    if (signal?.aborted) return fail('cancelled');
    const existing = cachedToken(transport, scopeFor(permission));
    if (existing) return existing;
    return scheduled('POST', (dispatchSignal) => mint(dispatchSignal, permission), signal);
  }

  async function write(
    method: 'POST' | 'PATCH',
    path: string,
    body: object,
    expected: number,
    signal?: AbortSignal,
    batch?: AnnotationBatchWrite,
  ): Promise<unknown> {
    for (;;) {
      const result = await scheduled(
        method,
        async (dispatchSignal) => {
          // A queue wait may outlive the token. Each dispatched callback performs
          // exactly one HTTP write: mint when needed, otherwise send the check.
          // The next write reacquires the queue, avoiding nested scheduling deadlocks.
          const current = cachedToken(transport, scope);
          if (!current) {
            await mint(dispatchSignal);
            return { minted: true as const };
          }
          return {
            minted: false as const,
            value: await exchange(
              method,
              path,
              current,
              body,
              expected,
              dispatchSignal,
              'write',
              batch,
            ),
          };
        },
        signal,
      );
      if (!result.minted) return result.value;
    }
  }

  function metadata(value: unknown, headSha: string | undefined, id?: number): CheckRunMetadata {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return fail('response');
    const v = value as Record<string, unknown>;
    const app = v.app as Record<string, unknown> | null | undefined;
    const status = v.status;
    if (
      !positive(v.id) ||
      (id !== undefined && v.id !== id) ||
      !app ||
      app.id !== binding.appId ||
      typeof v.head_sha !== 'string' ||
      !SHA.test(v.head_sha) ||
      (headSha !== undefined && v.head_sha !== headSha) ||
      typeof v.name !== 'string' ||
      !text(v.external_id, 1, 255) ||
      (status !== 'queued' && status !== 'in_progress' && status !== 'completed') ||
      !(v.conclusion === null || (typeof v.conclusion === 'string' && v.conclusion.length < 64)) ||
      (status === 'completed') !== (v.conclusion !== null) ||
      !httpsUrl(v.details_url)
    )
      return fail('response');
    return Object.freeze({
      id: v.id,
      name: v.name,
      headSha: v.head_sha,
      externalId: v.external_id,
      status,
      conclusion: v.conclusion as string | null,
      detailsUrl: v.details_url,
    });
  }

  return Object.freeze({
    async create(request: CheckRunCreate, signal?: AbortSignal): Promise<CheckRunMetadata> {
      if (closed) return fail('closed');
      const body = projectCreate(request);
      const record = metadata(await write('POST', base, body, 201, signal), body.head_sha);
      if (
        record.name !== body.name ||
        record.externalId !== body.external_id ||
        record.status !== body.status ||
        record.detailsUrl !== body.details_url
      )
        return fail('response');
      return record;
    },
    async get(id: number, signal?: AbortSignal): Promise<CheckRunMetadata> {
      if (closed) return fail('closed');
      if (!positive(id)) return fail('request');
      return metadata(
        await exchange('GET', `${base}/${id}`, await credential(signal), undefined, 200, signal),
        undefined,
        id,
      );
    },
    async listHeadCheckRuns(headSha: string, signal?: AbortSignal): Promise<HeadCheckInventory> {
      if (closed) return fail('closed');
      if (typeof headSha !== 'string' || !SHA.test(headSha)) return fail('request');
      const runs: HeadCheckRun[] = [];
      const ids = new Set<number>();
      let count: number | undefined;
      for (let page = 1; page <= 10; page++) {
        const token = await credential(signal, 'read');
        const value = await exchange(
          'GET',
          `/repos/${binding.owner}/${binding.repo}/commits/${headSha}/check-runs?filter=all&per_page=100&page=${page}`,
          token,
          undefined,
          200,
          signal,
          'read',
        );
        if (!value || typeof value !== 'object' || Array.isArray(value)) return fail('response');
        const record = value as Record<string, unknown>;
        if (
          !Number.isSafeInteger(record.total_count) ||
          (record.total_count as number) < 0 ||
          !Array.isArray(record.check_runs)
        )
          return fail('response');
        const total = record.total_count as number;
        if (count !== undefined && count !== total) return fail('response');
        if (total > 1000) return fail('truncated');
        count = total;
        if (record.check_runs.length !== Math.min(100, count - runs.length))
          return fail('response');
        for (const item of record.check_runs as unknown[]) {
          if (!item || typeof item !== 'object' || Array.isArray(item)) return fail('response');
          const run = item as Record<string, unknown>;
          const app = run.app as Record<string, unknown> | null;
          const status = run.status;
          if (
            !positive(run.id) ||
            ids.has(run.id) ||
            !app ||
            typeof app !== 'object' ||
            Array.isArray(app) ||
            !positive(app.id) ||
            !text(run.name, 1, 255) ||
            run.head_sha !== headSha ||
            (status !== 'queued' &&
              status !== 'in_progress' &&
              status !== 'completed' &&
              status !== 'waiting' &&
              status !== 'requested' &&
              status !== 'pending') ||
            !(
              run.conclusion === null ||
              (typeof run.conclusion === 'string' && text(run.conclusion, 1, 63))
            ) ||
            (status === 'completed') !== (run.conclusion !== null)
          )
            return fail('response');
          ids.add(run.id);
          runs.push(
            Object.freeze({
              id: run.id,
              appId: app.id,
              name: run.name,
              headSha,
              status,
              conclusion: run.conclusion as string | null,
            }),
          );
        }
        if (runs.length === count)
          return Object.freeze({
            installationId: binding.installationId,
            repositoryId: binding.repositoryId,
            headSha,
            runs: Object.freeze(runs),
          });
      }
      return fail('truncated');
    },
    async readAnnotations(
      id: number,
      headSha: string,
      signal?: AbortSignal,
    ): Promise<CheckRunAnnotations> {
      if (closed) return fail('closed');
      if (!positive(id) || typeof headSha !== 'string' || !SHA.test(headSha))
        return fail('request');
      const read = async (path: string) =>
        exchange('GET', path, await credential(signal, 'read'), undefined, 200, signal, 'read');
      const readMetadata = async () => {
        const value = await read(`${base}/${id}`);
        if (!value || typeof value !== 'object' || Array.isArray(value)) return fail('response');
        const record = value as Record<string, unknown>;
        const app = record.app as Record<string, unknown> | null;
        const count = annotationCount(record);
        if (
          record.id !== id ||
          record.head_sha !== headSha ||
          record.status !== 'completed' ||
          !app ||
          !positive(app.id) ||
          count > 2000
        )
          return fail('response');
        return { appId: app.id, count };
      };
      const first = await readMetadata();
      const annotations: unknown[] = [];
      let totalBytes = 0;
      for (let page = 1; annotations.length < first.count; page++) {
        const value = await read(`${base}/${id}/annotations?per_page=100&page=${page}`);
        if (
          !Array.isArray(value) ||
          value.length !== Math.min(100, first.count - annotations.length)
        )
          return fail('response');
        totalBytes += Buffer.byteLength(JSON.stringify(value));
        if (totalBytes > 2 * 1024 * 1024) return fail('response');
        annotations.push(...value);
      }
      const last = await readMetadata();
      if (last.appId !== first.appId || last.count !== first.count) return fail('response');
      return Object.freeze({
        installationId: binding.installationId,
        repositoryId: binding.repositoryId,
        headSha,
        appId: first.appId,
        checkRunId: id,
        annotations: Object.freeze(annotations),
      });
    },
    async appendAnnotations(
      id,
      output,
      annotations,
      signal,
      expectedCheck?: Readonly<{
        id: number;
        headSha: string;
        name: string;
        externalId: string;
        detailsUrl: string;
        status: 'in_progress';
      }>,
    ): Promise<void> {
      if (closed) return fail('closed');
      if (uncertain.has(id)) return fail('uncertain');
      if (appending.has(id) || pendingUpdates.has(id)) return fail('busy');
      if (!positive(id) || !output || !Array.isArray(annotations)) return fail('request');
      appending.add(id);
      try {
        const length = annotations.length;
        if (length !== 0 && (!positive(length) || length > 2000)) return fail('request');
        const snapshot = { title: output.title, summary: output.summary, text: output.text };
        if (
          !text(snapshot.title, 1, 255) ||
          !text(snapshot.summary, 1, MAX_OUTPUT) ||
          !text(snapshot.text, 0, MAX_OUTPUT)
        )
          return fail('request');
        const items: CheckRunAnnotation[] = [];
        for (let index = 0; index < length; index++) {
          const annotation: CheckRunAnnotation | undefined = annotations[index];
          if (!annotation) return fail('request');
          const item = {
            path: annotation.path,
            start_line: annotation.start_line,
            end_line: annotation.end_line,
            annotation_level: annotation.annotation_level,
            message: annotation.message,
          };
          if (
            !text(item.path, 1, 1024) ||
            /[\p{Cc}\\\uD800-\uDFFF]/u.test(item.path) ||
            item.path.split('/').some((part) => part === '' || part === '.' || part === '..') ||
            Buffer.byteLength(item.path, 'utf8') > 4096 ||
            !positive(item.start_line) ||
            !positive(item.end_line) ||
            item.end_line < item.start_line ||
            !['notice', 'warning', 'failure'].includes(item.annotation_level) ||
            !text(item.message, 1, MAX_OUTPUT) ||
            Buffer.byteLength(item.message, 'utf8') > MAX_OUTPUT
          )
            return fail('request');
          items.push(item);
        }
        if (items.length === 0) return;
        const initialResponse = await exchange(
          'GET',
          `${base}/${id}`,
          await credential(signal),
          undefined,
          200,
          signal,
        );
        const initial = metadata(initialResponse, undefined, id);
        if (initial.status !== 'in_progress') return fail('request');
        if (
          expectedCheck &&
          (initial.id !== expectedCheck.id ||
            initial.headSha !== expectedCheck.headSha ||
            initial.name !== expectedCheck.name ||
            initial.externalId !== expectedCheck.externalId ||
            initial.detailsUrl !== expectedCheck.detailsUrl ||
            initial.status !== expectedCheck.status)
        )
          return fail('response');
        let expectedCount = annotationCount(initialResponse);
        if (!Number.isSafeInteger(expectedCount + items.length)) return fail('response');
        for (let offset = 0; offset < items.length; offset += 50) {
          const batchItems = items.slice(offset, offset + 50);
          expectedCount += batchItems.length;
          const batch: AnnotationBatchWrite = { mayHaveApplied: false };
          try {
            const response = await write(
              'PATCH',
              `${base}/${id}`,
              { output: { ...snapshot, annotations: batchItems } },
              200,
              signal,
              batch,
            );
            const record = metadata(response, initial.headSha, id);
            if (
              record.name !== initial.name ||
              record.externalId !== initial.externalId ||
              record.status !== initial.status ||
              record.conclusion !== initial.conclusion ||
              record.detailsUrl !== initial.detailsUrl ||
              annotationCount(response) !== expectedCount
            )
              return fail('response');
          } catch (error) {
            if (offset > 0 || batch.mayHaveApplied) uncertain.add(id);
            throw error;
          }
        }
      } finally {
        appending.delete(id);
      }
    },
    async update(
      id: number,
      request: CheckRunUpdate,
      signal?: AbortSignal,
    ): Promise<CheckRunMetadata> {
      if (closed) return fail('closed');
      if (appending.has(id)) return fail('busy');
      if (uncertain.has(id)) return fail('uncertain');
      pendingUpdates.set(id, (pendingUpdates.get(id) ?? 0) + 1);
      try {
        validateUpdate(id, request);
        const body =
          request.status === 'in_progress'
            ? {
                status: request.status,
                started_at: request.started_at,
                details_url: request.details_url,
              }
            : {
                status: request.status,
                conclusion: request.conclusion,
                completed_at: request.completed_at,
                details_url: request.details_url,
                output: {
                  title: request.output.title,
                  summary: request.output.summary,
                  text: request.output.text,
                },
              };
        // The lifecycle checks the identity against its run before and after PATCH.
        const record = metadata(
          await write('PATCH', `${base}/${id}`, body, 200, signal),
          undefined,
          id,
        );
        if (
          record.status !== request.status ||
          record.detailsUrl !== request.details_url ||
          record.conclusion !== (request.status === 'completed' ? request.conclusion : null)
        )
          return fail('response');
        return record;
      } finally {
        const remaining = pendingUpdates.get(id)! - 1;
        if (remaining === 0) pendingUpdates.delete(id);
        else pendingUpdates.set(id, remaining);
      }
    },
    close(): void {
      closed = true;
      lifetime.abort();
    },
  });
}
