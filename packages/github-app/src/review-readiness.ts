import type { AdmissionBinding } from './admission-capture.js';
import { createInstallationClient, SnapshotTransportError } from './installation-client.js';
import { SnapshotError } from './snapshot.js';

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new SnapshotError('response');
  return value as Record<string, unknown>;
}

/** Internal synthetic transport seam; the public wrapper supplies process.env and fetch. */
export async function readReviewReadinessInternal(
  input: AdmissionBinding,
  pullNumber: number,
  signal: AbortSignal | undefined,
  environment: NodeJS.ProcessEnv,
  transport: typeof fetch = fetch,
): Promise<{ draft: boolean; headSha: string }> {
  const binding = Object.freeze({ ...input });
  if (
    binding.app !== 'review' ||
    !Number.isSafeInteger(binding.githubAppId) ||
    binding.githubAppId < 1 ||
    !Number.isSafeInteger(pullNumber) ||
    pullNumber < 1
  )
    throw new SnapshotError('configuration');
  let client: ReturnType<typeof createInstallationClient>;
  try {
    client = createInstallationClient(binding, environment, transport);
  } catch {
    throw new SnapshotError('configuration');
  }
  const controller = new AbortController();
  const abort = () => controller.abort();
  signal?.addEventListener('abort', abort, { once: true });
  if (signal?.aborted) controller.abort();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, 10000);
  const check = () => {
    if (timedOut) throw new SnapshotError('timeout');
    if (signal?.aborted) throw new SnapshotError('cancelled');
  };
  try {
    check();
    const app = record(await client.request({ kind: 'app' }, controller.signal));
    check();
    if (app.id !== binding.githubAppId) throw new SnapshotError('configuration');
    const pr = record(
      await client.request({ kind: 'pull', number: pullNumber }, controller.signal),
    );
    check();
    const base = record(pr.base);
    const head = record(pr.head);
    if (
      pr.number !== pullNumber ||
      record(base.repo).id !== binding.repositoryId ||
      typeof pr.draft !== 'boolean' ||
      typeof head.sha !== 'string' ||
      !/^[0-9a-f]{40}$/.test(head.sha) ||
      (pr.state !== 'open' && pr.state !== 'closed') ||
      typeof pr.merged !== 'boolean'
    )
      throw new SnapshotError('response');
    if (pr.state !== 'open' || pr.merged) throw new SnapshotError('stale');
    return Object.freeze({ draft: pr.draft, headSha: head.sha });
  } catch (error) {
    check();
    if (error instanceof SnapshotError) throw error;
    if (error instanceof SnapshotTransportError)
      throw new SnapshotError(error.reason, error.status);
    throw new SnapshotError('transport');
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
    client.close();
  }
}

export function readReviewReadiness(
  binding: AdmissionBinding,
  pullNumber: number,
  signal?: AbortSignal,
): Promise<{ draft: boolean; headSha: string }> {
  return readReviewReadinessInternal(binding, pullNumber, signal, process.env, fetch);
}
