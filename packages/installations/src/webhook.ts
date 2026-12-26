import { createHmac, timingSafeEqual } from 'node:crypto';
import type { LifecycleControlResult } from '@ctr/db';
import type { InstallationConfiguration } from './configuration.js';
import { reconcileInstallation, InstallationReconciliationError } from './runtime.js';
import type { InstallationAcquisition, InstallationControl } from './runtime.js';

/**
 * Verify an exact GitHub body before using it as a trigger. The secret and
 * configuration must belong to the same server-selected App; neither is taken
 * from the delivery. The event header and delivery UUID are transport metadata,
 * not authenticated by GitHub's body HMAC.
 */
export async function reconcileSignedInstallationWebhook(
  control: InstallationControl,
  acquire: InstallationAcquisition,
  configuration: Pick<InstallationConfiguration, 'app'>,
  input: Readonly<{
    body: Buffer;
    signature: string;
    secret: Buffer;
    deliveryId: string;
    event: string;
  }>,
  signal?: AbortSignal,
): Promise<LifecycleControlResult> {
  const invalid = () => new InstallationReconciliationError('configuration');
  if (
    !Buffer.isBuffer(input.body) ||
    input.body.length === 0 ||
    input.body.length > 25_000_000 ||
    !Buffer.isBuffer(input.secret) ||
    input.secret.length === 0 ||
    input.secret.length > 4096 ||
    typeof input.signature !== 'string' ||
    !/^sha256=[0-9a-f]{64}$/.test(input.signature) ||
    !['installation', 'installation_repositories', 'repository'].includes(input.event)
  )
    throw invalid();
  const expected = createHmac('sha256', input.secret).update(input.body).digest();
  const supplied = Buffer.from(input.signature.slice(7), 'hex');
  if (!timingSafeEqual(expected, supplied)) throw invalid();
  let payload: unknown;
  try {
    payload = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(input.body));
  } catch {
    throw invalid();
  }
  const object = (value: unknown): value is Record<string, unknown> =>
    value !== null && typeof value === 'object' && !Array.isArray(value);
  const id = (value: unknown): string | undefined =>
    typeof value === 'number' && Number.isSafeInteger(value) && value > 0
      ? String(value)
      : undefined;
  if (!object(payload) || typeof payload.action !== 'string' || !object(payload.installation))
    throw invalid();
  const installationId = id(payload.installation.id);
  if (!installationId) throw invalid();
  if (input.event === 'repository') {
    if (
      !['renamed', 'transferred', 'deleted'].includes(payload.action) ||
      !object(payload.repository) ||
      !id(payload.repository.id)
    )
      throw invalid();
    return reconcileInstallation(
      control,
      async (binding, acquireSignal) => {
        if (binding.githubInstallationId !== installationId) throw invalid();
        return acquire(binding, acquireSignal);
      },
      configuration,
      { deliveryId: input.deliveryId },
      signal,
    );
  }
  if (!object(payload.installation.account)) throw invalid();
  if (input.event === 'installation') {
    if (!['created', 'deleted', 'suspend', 'unsuspend'].includes(payload.action)) throw invalid();
  } else {
    // Selection changes may have empty deltas. Never infer membership from them.
    const validRepositories = (value: unknown) =>
      Array.isArray(value) &&
      value.every((repo: unknown) => object(repo) && id(repo.id) !== undefined);
    if (
      (payload.action !== 'added' && payload.action !== 'removed') ||
      (payload.repository_selection !== 'all' && payload.repository_selection !== 'selected') ||
      !validRepositories(payload.repositories_added) ||
      !validRepositories(payload.repositories_removed)
    )
      throw invalid();
  }
  const accountId = id(payload.installation.account.id);
  const appId = id(payload.installation.app_id);
  if (!installationId || !accountId || !appId) throw invalid();
  return reconcileInstallation(
    control,
    async (binding, acquireSignal) => {
      if (
        binding.githubAppId !== appId ||
        binding.githubInstallationId !== installationId ||
        binding.organizationGithubId !== accountId
      )
        throw invalid();
      // A delivery is only a trigger: current GitHub state, never the action,
      // determines the observation that the database commits.
      return acquire(binding, acquireSignal);
    },
    configuration,
    { deliveryId: input.deliveryId },
    signal,
  );
}
