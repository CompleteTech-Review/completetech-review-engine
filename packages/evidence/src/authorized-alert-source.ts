import { type AlertPage, type AlertScope, type AlertSource } from './head-scanning-alerts.js';

export type SecurityPermission = AlertScope & {
  readonly security: 'read' | 'write' | 'none';
};

export type SingleRepositoryPermissionReader = (
  scope: AlertScope,
  signal?: AbortSignal,
) => Promise<SecurityPermission | null>;

/** Raised when a fresh permission observation no longer authorizes the captured scope. */
export class AlertPermissionUnavailableError extends Error {
  constructor() {
    super('Code-scanning permission is unavailable for the captured scope');
    this.name = 'AlertPermissionUnavailableError';
  }
}

const matchesScope = (candidate: AlertScope, captured: AlertScope): boolean =>
  candidate.installationId === captured.installationId &&
  candidate.repositoryId === captured.repositoryId &&
  candidate.headSha === captured.headSha;

const isAuthorized = (permission: SecurityPermission | null, captured: AlertScope): boolean =>
  permission !== null &&
  matchesScope(permission, captured) &&
  (permission.security === 'read' || permission.security === 'write');

const throwIfAborted = (signal?: AbortSignal): void => {
  if (signal?.aborted) {
    throw signal.reason ?? new DOMException('The operation was aborted', 'AbortError');
  }
};

/** Rechecks trusted single-repository permission around every paginated source read. */
export function createAuthorizedAlertSource(input: {
  readonly scope: AlertScope;
  readonly permissions: SingleRepositoryPermissionReader;
  readonly source: AlertSource;
}): AlertSource {
  const captured = Object.freeze({
    installationId: input.scope.installationId,
    repositoryId: input.scope.repositoryId,
    headSha: input.scope.headSha,
  });

  return {
    async read(_requestedScope, cursor, signal): Promise<AlertPage> {
      throwIfAborted(signal);
      const before = await input.permissions(captured, signal);
      throwIfAborted(signal);
      if (!isAuthorized(before, captured)) throw new AlertPermissionUnavailableError();

      const page = await input.source.read(captured, cursor, signal);
      throwIfAborted(signal);
      const after = await input.permissions(captured, signal);
      throwIfAborted(signal);
      if (!isAuthorized(after, captured)) throw new AlertPermissionUnavailableError();
      return page;
    },
  };
}
