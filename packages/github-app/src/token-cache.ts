/**
 * Process-local installation-token cache shared by every call path.
 *
 * Entries are keyed by the full minting scope: app, signing identity, installation,
 * the exact repository set and the exact permission set. Call paths therefore share
 * a token only when they would have minted an identical least-privilege token; a
 * broader or different scope is always a separate entry and a separate mint.
 *
 * The cache is partitioned by the transport function. Production callers all pass
 * native `fetch` and so share one partition; injected test transports are isolated.
 * The module is internal: it is not exported from the package entry points, and
 * nothing here logs or serialises a credential.
 */

export type TokenScope = Readonly<{
  app: 'review' | 'planner';
  clientId: unknown;
  keyPath: unknown;
  installationId: string | number;
  /** GitHub App ID a path verified before minting; part of the scope key when set. */
  appId?: string | number;
  /** Exact repository IDs, or 'all' for an installation-wide token. */
  repositories: readonly number[] | 'all';
  permissions: Readonly<Record<string, 'read' | 'write'>>;
}>;

type Entry = { readonly value: string; readonly expires: number; readonly installation: string };

/** Tokens are never handed out within this margin of their GitHub expiry. */
export const tokenSafetyMarginMs = 60_000;
const maxEntries = 256;
const partitions = new WeakMap<object, Map<string, Entry>>();

function installationKey(scope: TokenScope): string {
  return JSON.stringify([scope.app, scope.clientId, scope.keyPath, String(scope.installationId)]);
}

function scopeKey(scope: TokenScope): string {
  const repositories =
    scope.repositories === 'all' ? 'all' : [...new Set(scope.repositories)].sort((a, b) => a - b);
  const permissions = Object.entries(scope.permissions).sort(([a], [b]) => (a < b ? -1 : 1));
  const appId = scope.appId === undefined ? null : String(scope.appId);
  return JSON.stringify([installationKey(scope), appId, repositories, permissions]);
}

function partition(transport: object): Map<string, Entry> {
  let map = partitions.get(transport);
  if (!map) {
    map = new Map();
    partitions.set(transport, map);
  }
  return map;
}

/**
 * Returns a cached token for this exact scope only when its remaining lifetime
 * exceeds both the safety margin and `minimumValidityMs`. Otherwise returns undefined.
 */
export function cachedToken(
  transport: object,
  scope: TokenScope,
  minimumValidityMs = tokenSafetyMarginMs,
): string | undefined {
  const map = partitions.get(transport);
  if (!map) return undefined;
  const key = scopeKey(scope);
  const entry = map.get(key);
  if (!entry) return undefined;
  if (entry.expires - Math.max(tokenSafetyMarginMs, minimumValidityMs) <= Date.now()) {
    if (entry.expires - tokenSafetyMarginMs <= Date.now()) map.delete(key);
    return undefined;
  }
  return entry.value;
}

/** Stores a validated token. Callers must validate scope and expiry first. */
export function storeToken(
  transport: object,
  scope: TokenScope,
  token: Readonly<{ value: string; expires: number }>,
): void {
  const map = partition(transport);
  const now = Date.now();
  if (token.expires - tokenSafetyMarginMs <= now) return;
  for (const [key, entry] of map) if (entry.expires - tokenSafetyMarginMs <= now) map.delete(key);
  const key = scopeKey(scope);
  map.delete(key);
  while (map.size >= maxEntries) {
    const oldest = map.keys().next();
    if (oldest.done) break;
    map.delete(oldest.value);
  }
  map.set(key, {
    value: token.value,
    expires: token.expires,
    installation: installationKey(scope),
  });
}

/** Drops the entry for this scope only when it still holds the rejected credential. */
export function invalidateToken(transport: object, scope: TokenScope, value: string): void {
  const map = partitions.get(transport);
  const key = scopeKey(scope);
  if (map?.get(key)?.value === value) map.delete(key);
}

/** Drops every scope cached for one installation, e.g. after suspension or deletion. */
export function evictInstallation(transport: object, scope: TokenScope): void {
  const map = partitions.get(transport);
  if (!map) return;
  const installation = installationKey(scope);
  for (const [key, entry] of map) if (entry.installation === installation) map.delete(key);
}
