export const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

type Session = { tenantId: string; user: { id: string; login: string }; csrf: string };
export type Snapshot = {
  deadline: number;
  wallDeadline: number;
  expiresAtMs: number;
  repositories: { repositoryId: string; fullName: string }[];
};
const object = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export function parseSession(value: unknown, tenantId: string): Session | null {
  if (!uuid.test(tenantId) || !object(value) || value.tenantId !== tenantId || !object(value.user))
    return null;
  const { id, login } = value.user;
  if (
    typeof id !== 'string' ||
    !/^[1-9][0-9]{0,18}$/.test(id) ||
    typeof login !== 'string' ||
    !/^[a-zA-Z0-9-]{1,100}$/.test(login) ||
    typeof value.csrf !== 'string' ||
    !/^[A-Za-z0-9_-]{43}$/.test(value.csrf)
  )
    return null;
  return { tenantId, user: { id, login }, csrf: value.csrf };
}

// Some monotonic clocks pause during sleep. An elapsed wall-clock check
// can shorten the lifetime, but a clock adjustment can never extend it.
export function remainingLifetime(
  snapshot: Snapshot,
  monotonic = performance.now(),
  wall = Date.now(),
) {
  const remaining = Math.min(snapshot.deadline - monotonic, snapshot.wallDeadline - wall);
  return Number.isFinite(remaining) && remaining > 0 ? remaining : 0;
}

// Count request time against the lifetime. Neither clock is compared
// directly to a server timestamp.
export function parseSnapshot(
  value: unknown,
  requestStart: number,
  wallStart = Date.now(),
): Snapshot | null {
  if (
    !object(value) ||
    value.state !== 'ready' ||
    !Number.isFinite(requestStart) ||
    !Number.isSafeInteger(wallStart) ||
    requestStart < 0 ||
    typeof value.servedAtMs !== 'number' ||
    !Number.isSafeInteger(value.servedAtMs) ||
    !Number.isSafeInteger(value.observedAtMs) ||
    !Number.isSafeInteger(value.expiresAtMs) ||
    typeof value.observedAtMs !== 'number' ||
    typeof value.expiresAtMs !== 'number' ||
    value.observedAtMs < 0 ||
    value.observedAtMs > value.servedAtMs ||
    value.expiresAtMs <= value.servedAtMs ||
    value.expiresAtMs <= value.observedAtMs ||
    value.expiresAtMs - value.observedAtMs > 300_000 ||
    !Array.isArray(value.repositories) ||
    value.repositories.length > 1000
  )
    return null;
  const repositories: Snapshot['repositories'] = [];
  const ids = new Set<string>();
  const names = new Set<string>();
  for (const repo of value.repositories) {
    if (
      !object(repo) ||
      typeof repo.repositoryId !== 'string' ||
      !uuid.test(repo.repositoryId) ||
      ids.has(repo.repositoryId) ||
      typeof repo.fullName !== 'string' ||
      !/^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9_.-]{1,100}$/.test(repo.fullName) ||
      repo.fullName.endsWith('/.') ||
      repo.fullName.endsWith('/..') ||
      names.has(repo.fullName.toLowerCase())
    )
      return null;
    ids.add(repo.repositoryId);
    names.add(repo.fullName.toLowerCase());
    repositories.push({ repositoryId: repo.repositoryId, fullName: repo.fullName });
  }
  return {
    deadline: requestStart + (value.expiresAtMs - value.servedAtMs),
    wallDeadline: wallStart + (value.expiresAtMs - value.servedAtMs),
    expiresAtMs: value.expiresAtMs,
    repositories,
  };
}
