import { createAppJwt, type App } from './app-auth.js';

export interface CheckBinding {
  app: App;
  appId: number;
  installationId: number;
  repositoryId: number;
  owner: string;
  repo: string;
  pullRequestNumber: number;
  headSha: string;
}
export type CheckConclusion =
  'success' | 'failure' | 'neutral' | 'cancelled' | 'skipped' | 'timed_out' | 'action_required';
export interface CompletedCheck {
  name: 'CompleteTech Review';
  head_sha: string;
  status: 'completed';
  conclusion: CheckConclusion;
  external_id: string;
  details_url: string;
  output: { title: string; summary: string; text: string };
}
export interface CheckMetadata {
  id: number;
  appId: number;
  externalId: string;
  headSha: string;
  name: string;
  status: string;
  conclusion: string | null;
  detailsUrl: string;
  url: string;
  output: { title: string; summary: string; text: string };
}
export interface CheckClient {
  getHead(signal?: AbortSignal): Promise<string>;
  listChecks(externalId: string, signal?: AbortSignal): Promise<CheckMetadata[]>;
  createCheck(payload: CompletedCheck, signal?: AbortSignal): Promise<CheckMetadata>;
  getCheck(id: number, signal?: AbortSignal): Promise<CheckMetadata>;
}
export class CheckClientError extends Error {
  constructor(
    readonly reason:
      | 'uncertain'
      | 'rate_limited'
      | 'rejected'
      | 'unavailable'
      | 'cancelled'
      | 'stale'
      | 'conflict',
    readonly retryAfterMs?: number,
  ) {
    super(`GitHub check request ${reason}`);
    this.name = 'CheckClientError';
  }
}
const SHA = /^[0-9a-f]{40}$/;
const SEGMENT = /^[A-Za-z0-9_.-]{1,100}$/;
const NAME = 'CompleteTech Review';
const CONCLUSIONS = new Set([
  'success',
  'failure',
  'neutral',
  'cancelled',
  'skipped',
  'timed_out',
  'action_required',
]);
const positive = (value: unknown): value is number =>
  Number.isSafeInteger(value) && (value as number) > 0;
function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new CheckClientError('unavailable');
  return value as Record<string, unknown>;
}
function identifier(value: string): void {
  if (typeof value !== 'string' || !/^[A-Za-z0-9:_-]{1,255}$/.test(value))
    throw new CheckClientError('rejected');
}
function https(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 2048) return false;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password && !url.hash;
  } catch {
    return false;
  }
}
function text(value: unknown, required = false): value is string {
  return (
    typeof value === 'string' &&
    (!required || value.length > 0) &&
    Array.from(value).length <= 65535
  );
}
function bounded<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const abort = () => reject(new CheckClientError('cancelled'));
    signal.addEventListener('abort', abort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', abort);
        if (signal.aborted) abort();
        else resolve(value);
      },
      (error) => {
        signal.removeEventListener('abort', abort);
        reject(error);
      },
    );
  });
}
async function json(response: Response, signal: AbortSignal): Promise<unknown> {
  if (!response.body) throw new CheckClientError('unavailable');
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const item = await bounded(reader.read(), signal);
      if (item.done) break;
      size += item.value.byteLength;
      if (size > 2 * 1024 * 1024) throw new CheckClientError('unavailable');
      chunks.push(item.value);
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
  } finally {
    void reader.cancel().catch(() => {});
  }
}
function retryAfter(headers: Headers): number | undefined {
  const value = headers.get('retry-after');
  if (value === null) return undefined;
  if (/^\d{1,6}$/.test(value)) return Math.max(1000, Number(value) * 1000);
  if (
    /^(Mon|Tue|Wed|Thu|Fri|Sat|Sun), \d{2} (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) \d{4} \d{2}:\d{2}:\d{2} GMT$/.test(
      value,
    )
  ) {
    const timestamp = Date.parse(value);
    const delay = timestamp - Date.now();
    if (
      Number.isFinite(timestamp) &&
      new Date(timestamp).toUTCString() === value &&
      delay <= 1_000_000_000
    )
      return Math.max(1000, delay);
  }
  // Never replace an unsupported wait with an earlier automatic retry.
  throw new CheckClientError('rejected');
}
function remoteUrl(value: unknown, binding: CheckBinding, id: unknown): value is string {
  if (typeof value !== 'string' || value.length > 2048) return false;
  try {
    const url = new URL(value);
    return (
      url.origin === 'https://github.com' &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash &&
      url.pathname.toLowerCase() ===
        `/${binding.owner}/${binding.repo}/runs/${String(id)}`.toLowerCase()
    );
  } catch {
    return false;
  }
}
function metadata(value: unknown, binding: CheckBinding): CheckMetadata {
  const item = object(value),
    app = object(item.app),
    output = object(item.output);
  if (
    !positive(item.id) ||
    app.id !== binding.appId ||
    item.head_sha !== binding.headSha ||
    item.name !== NAME ||
    typeof item.external_id !== 'string' ||
    item.external_id.length > 255 ||
    !['queued', 'in_progress', 'completed', 'waiting', 'pending', 'requested'].includes(
      String(item.status),
    ) ||
    !(
      item.conclusion === null ||
      CONCLUSIONS.has(String(item.conclusion)) ||
      item.conclusion === 'stale'
    ) ||
    (item.status === 'completed' && item.conclusion === null) ||
    !https(item.details_url) ||
    !remoteUrl(item.html_url, binding, item.id) ||
    !text(output.title, true) ||
    !text(output.summary) ||
    !text(output.text)
  )
    throw new CheckClientError('unavailable');
  return {
    id: item.id,
    appId: binding.appId,
    externalId: item.external_id,
    headSha: binding.headSha,
    name: NAME,
    status: item.status as string,
    conclusion: item.conclusion as string | null,
    detailsUrl: item.details_url,
    url: item.html_url as string,
    output: { title: output.title, summary: output.summary, text: output.text },
  };
}
/** Production is pinned to GitHub; the injected transport is only an internal test seam. */
export function createCheckClientInternal(
  source: CheckBinding,
  sourceEnv: NodeJS.ProcessEnv,
  transport: typeof fetch,
): CheckClient {
  if (
    !source ||
    !['review', 'planner'].includes(source.app) ||
    !positive(source.appId) ||
    !positive(source.installationId) ||
    !positive(source.repositoryId) ||
    !positive(source.pullRequestNumber) ||
    typeof source.owner !== 'string' ||
    typeof source.repo !== 'string' ||
    typeof source.headSha !== 'string' ||
    !SEGMENT.test(source.owner) ||
    !SEGMENT.test(source.repo) ||
    ['.', '..'].includes(source.owner) ||
    ['.', '..'].includes(source.repo) ||
    !SHA.test(source.headSha)
  )
    throw new CheckClientError('rejected');
  const binding = { ...source },
    env = { ...sourceEnv };
  const base = `/repos/${binding.owner}/${binding.repo}`;
  async function operation<T>(
    signal: AbortSignal | undefined,
    execute: (token: string, signal: AbortSignal) => Promise<T>,
  ): Promise<T> {
    const deadline = AbortSignal.timeout(10000);
    const combined = signal ? AbortSignal.any([signal, deadline]) : deadline;
    try {
      combined.throwIfAborted();
      const jwt = await bounded(createAppJwt(binding.app, env), combined);
      const signedApp = object(await request('/app', 'GET', jwt, undefined, combined, false));
      if (signedApp.id !== binding.appId) throw new CheckClientError('rejected');
      const tokenData = object(
        await request(
          `/app/installations/${binding.installationId}/access_tokens`,
          'POST',
          jwt,
          {
            repository_ids: [binding.repositoryId],
            permissions: { checks: 'write', pull_requests: 'read' },
          },
          combined,
          false,
        ),
      );
      const permissions = object(tokenData.permissions);
      if (
        typeof tokenData.token !== 'string' ||
        // Credentials are opaque, including GitHub's stateless format. Bound the
        // complete header-safe value without interpreting an alphabet or JWT shape.
        !/^[\x21-\x7e]{1,4096}$/.test(tokenData.token) ||
        typeof tokenData.expires_at !== 'string' ||
        Date.parse(tokenData.expires_at) < Date.now() + 30000 ||
        !Number.isFinite(Date.parse(tokenData.expires_at)) ||
        permissions.checks !== 'write' ||
        permissions.pull_requests !== 'read' ||
        Object.entries(permissions).some(
          ([key, value]) =>
            !['checks', 'pull_requests', 'metadata'].includes(key) ||
            (key === 'metadata' && value !== 'read'),
        ) ||
        !Array.isArray(tokenData.repositories) ||
        tokenData.repositories.length !== 1 ||
        object(tokenData.repositories[0]).id !== binding.repositoryId
      )
        throw new CheckClientError('unavailable');
      combined.throwIfAborted();
      return await execute(tokenData.token, combined);
    } catch (error) {
      if (error instanceof CheckClientError && error.reason === 'uncertain') throw error;
      if (signal?.aborted) throw new CheckClientError('cancelled');
      if (deadline.aborted) throw new CheckClientError('unavailable');
      if (error instanceof CheckClientError) throw error;
      throw new CheckClientError('unavailable');
    }
  }
  async function request(
    path: string,
    method: 'GET' | 'POST',
    token: string,
    payload: unknown,
    signal: AbortSignal,
    write: boolean,
  ): Promise<unknown> {
    signal.throwIfAborted();
    try {
      const headers: Record<string, string> = {
        Accept: 'application/vnd.github+json',
        'User-Agent': 'ctr-check-publisher',
        Authorization: `Bearer ${token}`,
        'X-GitHub-Api-Version': '2026-03-10',
      };
      const init: RequestInit = { method, headers, redirect: 'manual', signal };
      if (payload !== undefined) {
        headers['Content-Type'] = 'application/json';
        init.body = JSON.stringify(payload);
      }
      const response = await bounded(
        transport(new URL(`https://api.github.com${path}`), init),
        signal,
      );
      const expected = method === 'POST' ? 201 : 200;
      if (response.status !== expected) {
        void response.body?.cancel().catch(() => {});
        const delay =
          response.status === 429 || response.status === 403
            ? retryAfter(response.headers)
            : undefined;
        if (response.status === 429 || (response.status === 403 && delay !== undefined))
          throw new CheckClientError('rate_limited', delay ?? 60000);
        if (response.status >= 400 && response.status < 500) throw new CheckClientError('rejected');
        throw new CheckClientError(write ? 'uncertain' : 'unavailable');
      }
      const result = await json(response, signal);
      signal.throwIfAborted();
      return result;
    } catch (error) {
      if (error instanceof CheckClientError && ['rejected', 'rate_limited'].includes(error.reason))
        throw error;
      if (write) throw new CheckClientError('uncertain');
      if (error instanceof CheckClientError) throw error;
      throw new CheckClientError('unavailable');
    }
  }
  return {
    getHead: (signal) =>
      operation(signal, async (token, active) => {
        const item = object(
          await request(
            `${base}/pulls/${binding.pullRequestNumber}`,
            'GET',
            token,
            undefined,
            active,
            false,
          ),
        );
        const head = object(item.head),
          repository = object(object(item.base).repo);
        if (
          item.number !== binding.pullRequestNumber ||
          repository.id !== binding.repositoryId ||
          typeof head.sha !== 'string' ||
          !SHA.test(head.sha)
        )
          throw new CheckClientError('unavailable');
        if (item.state === 'closed') throw new CheckClientError('stale');
        if (item.state !== 'open') throw new CheckClientError('unavailable');
        return head.sha;
      }),
    listChecks: (externalId, signal) => {
      identifier(externalId);
      return operation(signal, async (token, active) => {
        const matches: CheckMetadata[] = [];
        let expectedTotal: number | undefined;
        let seen = 0;
        const ids = new Set<number>();
        for (let page = 1; page <= 100; page++) {
          const item = object(
            await request(
              `${base}/commits/${binding.headSha}/check-runs?filter=all&per_page=100&page=${page}`,
              'GET',
              token,
              undefined,
              active,
              false,
            ),
          );
          if (
            !Number.isSafeInteger(item.total_count) ||
            (item.total_count as number) < 0 ||
            !Array.isArray(item.check_runs) ||
            item.check_runs.length > 100
          )
            throw new CheckClientError('unavailable');
          if (expectedTotal === undefined) expectedTotal = item.total_count as number;
          if (item.total_count !== expectedTotal) throw new CheckClientError('unavailable');
          for (const raw of item.check_runs) {
            const check = object(raw);
            if (!positive(check.id) || ids.has(check.id)) throw new CheckClientError('unavailable');
            ids.add(check.id);
            if (check.external_id === externalId && object(check.app).id === binding.appId)
              matches.push(metadata(check, binding));
          }
          seen += item.check_runs.length;
          if (seen > expectedTotal) throw new CheckClientError('unavailable');
          if (matches.length > 1) throw new CheckClientError('conflict');
          if (seen === expectedTotal) return matches;
          if (item.check_runs.length < 100) throw new CheckClientError('unavailable');
        }
        throw new CheckClientError('unavailable');
      });
    },
    getCheck: (id, signal) => {
      if (!positive(id)) throw new CheckClientError('rejected');
      return operation(signal, async (token, active) => {
        const check = metadata(
          await request(`${base}/check-runs/${id}`, 'GET', token, undefined, active, false),
          binding,
        );
        if (check.id !== id) throw new CheckClientError('unavailable');
        return check;
      });
    },
    createCheck: (sourcePayload, signal) => {
      let payload: CompletedCheck;
      try {
        payload = JSON.parse(JSON.stringify(sourcePayload)) as CompletedCheck;
        if (!payload || typeof payload !== 'object') throw new Error();
      } catch {
        throw new CheckClientError('rejected');
      }
      identifier(payload.external_id);
      if (
        payload.name !== NAME ||
        payload.head_sha !== binding.headSha ||
        payload.status !== 'completed' ||
        !CONCLUSIONS.has(payload.conclusion) ||
        !https(payload.details_url) ||
        !payload.output ||
        !text(payload.output.title, true) ||
        !text(payload.output.summary) ||
        !text(payload.output.text) ||
        Object.keys(payload).some(
          (key) =>
            ![
              'name',
              'head_sha',
              'status',
              'conclusion',
              'external_id',
              'details_url',
              'output',
            ].includes(key),
        ) ||
        Object.keys(payload.output).some((key) => !['title', 'summary', 'text'].includes(key))
      )
        throw new CheckClientError('rejected');
      return operation(signal, async (token, active) => {
        try {
          const check = metadata(
            await request(`${base}/check-runs`, 'POST', token, payload, active, true),
            binding,
          );
          if (
            check.externalId !== payload.external_id ||
            check.status !== 'completed' ||
            check.conclusion !== payload.conclusion ||
            check.detailsUrl !== payload.details_url ||
            check.output.title !== payload.output.title ||
            check.output.summary !== payload.output.summary ||
            check.output.text !== payload.output.text
          )
            throw new CheckClientError('uncertain');
          return check;
        } catch (error) {
          if (
            error instanceof CheckClientError &&
            ['rate_limited', 'rejected'].includes(error.reason)
          )
            throw error;
          throw new CheckClientError('uncertain');
        }
      });
    },
  };
}
export function openCheckClient(
  binding: CheckBinding,
  options: { env?: NodeJS.ProcessEnv } = {},
): CheckClient {
  return createCheckClientInternal(binding, options.env ?? process.env, fetch);
}
