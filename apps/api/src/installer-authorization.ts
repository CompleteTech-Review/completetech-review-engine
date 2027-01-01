import type { GitHubUserClient } from './github-user-client.js';

export interface PendingInstallerSetup {
  readonly appId: string;
  readonly installationId: string;
  readonly expiresAt: number;
}

/** claim must atomically bind the browser, reject expiry, and remove a pending setup once. */
export interface PendingInstallerSetupStore {
  claim(input: {
    readonly setupId: string;
    readonly browserBinding: string;
    readonly now: number;
  }): Promise<PendingInstallerSetup | null>;
}

export type InstallerAuthorizationResult =
  | { readonly ok: true; readonly githubUserId: string; readonly installationId: string }
  | { readonly ok: false; readonly reason: 'invalid' | 'denied' | 'unavailable' };

const id = (value: unknown): value is string =>
  typeof value === 'string' && /^[1-9][0-9]{0,18}$/.test(value);
const opaque = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length >= 32 &&
  value.length <= 256 &&
  /^[\x21-\x7e]+$/.test(value);

/** Completes internal installer setup from a consumed, browser-bound pending authorization. */
export async function completeInstallerAuthorization(input: {
  readonly setupId: string;
  readonly browserBinding: string;
  readonly accessToken: string;
  /** GitHub's setup query value is informational and never supplies an authority binding. */
  readonly setupInstallationHint?: string;
  readonly client: GitHubUserClient;
  readonly store: PendingInstallerSetupStore;
  readonly now?: number;
}): Promise<InstallerAuthorizationResult> {
  if (
    !input ||
    !opaque(input.setupId) ||
    !opaque(input.browserBinding) ||
    typeof input.accessToken !== 'string' ||
    input.accessToken.length < 16 ||
    !input.client ||
    !input.store ||
    (input.now !== undefined && (!Number.isSafeInteger(input.now) || input.now < 0))
  )
    return { ok: false, reason: 'invalid' };

  try {
    const now = input.now ?? Date.now();
    const pending = await input.store.claim({
      setupId: input.setupId,
      browserBinding: input.browserBinding,
      now,
    });
    if (!pending) return { ok: false, reason: 'denied' };
    if (
      !id(pending.appId) ||
      !id(pending.installationId) ||
      !Number.isSafeInteger(pending.expiresAt) ||
      pending.expiresAt <= now
    )
      return { ok: false, reason: 'denied' };

    const user = await input.client.user(input.accessToken);
    if (!user || !id(user.id)) return { ok: false, reason: 'denied' };
    if (typeof input.client.accessibleRepositories !== 'function')
      return { ok: false, reason: 'unavailable' };
    const repositories = await input.client.accessibleRepositories(
      input.accessToken,
      pending.appId,
      [pending.installationId],
    );
    if (
      !repositories.some((repository) => repository.githubInstallationId === pending.installationId)
    )
      return { ok: false, reason: 'denied' };
    return {
      ok: true,
      githubUserId: user.id,
      installationId: pending.installationId,
    };
  } catch {
    // Provider errors can carry request material. Keep callback diagnostics value-free.
    return { ok: false, reason: 'unavailable' };
  }
}
