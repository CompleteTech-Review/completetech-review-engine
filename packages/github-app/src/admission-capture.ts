import {
  createInstallationClient,
  SnapshotTransportError,
  type InstallationBinding,
} from './installation-client.js';
import {
  createSnapshotClientInternal,
  SnapshotError,
  type PullRequestSnapshot,
  type SnapshotRequest,
} from './snapshot.js';

export type AdmissionBinding = InstallationBinding & Readonly<{ githubAppId: number }>;
export type AdmissionPullRequest = Readonly<{
  title: string;
  authorLogin: string;
  baseRef: string;
  headRef: string;
  state: 'open';
}>;
export type AdmissionCapture = Readonly<{
  snapshot: PullRequestSnapshot;
  pullRequest: AdmissionPullRequest;
}>;
export type AdmissionCaptureClient = Readonly<{
  capture(request: SnapshotRequest, signal?: AbortSignal): Promise<AdmissionCapture>;
  close(): void;
}>;

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new SnapshotError('response');
  return value as Record<string, unknown>;
}

function text(value: unknown, maximumBytes: number, allowWhitespace = false): string {
  if (
    typeof value !== 'string' ||
    !value.length ||
    (!allowWhitespace && !value.trim()) ||
    Buffer.byteLength(value) > maximumBytes ||
    value.includes('\0') ||
    /[\ud800-\udfff]/u.test(value)
  )
    throw new SnapshotError('response');
  return value;
}

function reference(value: unknown): string {
  const result = text(value, 1024, true);
  if (
    Array.from(result).some((character) => {
      const code = character.codePointAt(0)!;
      return code <= 32 || code === 127;
    }) ||
    /[~^:?*[\\]/u.test(result) ||
    result.startsWith('-') ||
    result === 'HEAD' ||
    result.includes('..') ||
    result.includes('@{') ||
    result.endsWith('.') ||
    result
      .split('/')
      .some((segment) => !segment || segment.startsWith('.') || segment.endsWith('.lock'))
  )
    throw new SnapshotError('response');
  return result;
}

function metadata(value: unknown, binding: AdmissionBinding, pullNumber: number) {
  const pr = record(value);
  const base = record(pr.base);
  const head = record(pr.head);
  if (
    pr.number !== pullNumber ||
    record(base.repo).id !== binding.repositoryId ||
    typeof base.sha !== 'string' ||
    !/^[0-9a-f]{40}$/.test(base.sha) ||
    typeof head.sha !== 'string' ||
    !/^[0-9a-f]{40}$/.test(head.sha) ||
    !Number.isSafeInteger(pr.changed_files) ||
    (pr.changed_files as number) < 0 ||
    (pr.changed_files as number) > 300
  )
    throw new SnapshotError('response');
  if (pr.state !== 'open' || pr.merged !== false) throw new SnapshotError('stale');
  // A delayed ready event can still name the current head after a conversion.
  // Require explicit review eligibility on both sides of capture.
  if (binding.app === 'review') {
    if (typeof pr.draft !== 'boolean') throw new SnapshotError('response');
    if (pr.draft) throw new SnapshotError('stale');
  }
  const authorLogin = text(record(pr.user).login, 256);
  if (/[\p{Cc}\s]/u.test(authorLogin)) throw new SnapshotError('response');
  return {
    headSha: head.sha,
    baseSha: base.sha,
    changedFiles: pr.changed_files as number,
    pullRequest: Object.freeze({
      title: text(pr.title, 4096),
      authorLogin,
      baseRef: reference(base.ref),
      headRef: reference(head.ref),
      state: 'open' as const,
    }),
  };
}

/** Internal synthetic transport seam; the public wrapper supplies process.env and fetch. */
export function createAdmissionCaptureClientInternal(
  input: AdmissionBinding,
  environment: NodeJS.ProcessEnv,
  transport: typeof fetch = fetch,
): AdmissionCaptureClient {
  const binding = Object.freeze({ ...input });
  if (!Number.isSafeInteger(binding.githubAppId) || binding.githubAppId < 1)
    throw new SnapshotError('configuration');
  let metadataClient: ReturnType<typeof createInstallationClient>;
  let snapshotClient: ReturnType<typeof createSnapshotClientInternal>;
  try {
    metadataClient = createInstallationClient(binding, environment, transport);
    snapshotClient = createSnapshotClientInternal(binding, environment, transport);
  } catch {
    throw new SnapshotError('configuration');
  }
  let active: AbortController | undefined;
  let closed = false;
  return Object.freeze({
    async capture(request: SnapshotRequest, signal?: AbortSignal): Promise<AdmissionCapture> {
      if (closed) throw new SnapshotError('closed');
      if (active) throw new SnapshotError('busy');
      const { pullNumber, expectedHeadSha } = { ...request };
      if (
        !Number.isSafeInteger(pullNumber) ||
        pullNumber < 1 ||
        typeof expectedHeadSha !== 'string' ||
        !/^[0-9a-f]{40}$/.test(expectedHeadSha)
      )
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
      }, 45000);
      const check = () => {
        if (closed) throw new SnapshotError('closed');
        if (timedOut) throw new SnapshotError('timeout');
        if (signal?.aborted) throw new SnapshotError('cancelled');
      };
      try {
        check();
        const app = record(await metadataClient.request({ kind: 'app' }, controller.signal));
        if (app.id !== binding.githubAppId) throw new SnapshotError('configuration');
        const initial = metadata(
          await metadataClient.request({ kind: 'pull', number: pullNumber }, controller.signal),
          binding,
          pullNumber,
        );
        if (initial.headSha !== expectedHeadSha) throw new SnapshotError('stale');
        const snapshot = await snapshotClient.capture(
          { pullNumber, expectedHeadSha },
          controller.signal,
        );
        if (snapshot.baseSha !== initial.baseSha) throw new SnapshotError('stale');
        const final = metadata(
          await metadataClient.request({ kind: 'pull', number: pullNumber }, controller.signal),
          binding,
          pullNumber,
        );
        if (
          final.headSha !== snapshot.headSha ||
          final.baseSha !== snapshot.baseSha ||
          final.changedFiles !== snapshot.files.length ||
          final.pullRequest.baseRef !== initial.pullRequest.baseRef ||
          final.pullRequest.headRef !== initial.pullRequest.headRef
        )
          throw new SnapshotError('stale');
        check();
        return Object.freeze({ snapshot, pullRequest: final.pullRequest });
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
    close(): void {
      closed = true;
      active?.abort();
      metadataClient.close();
      snapshotClient.close();
    },
  });
}
