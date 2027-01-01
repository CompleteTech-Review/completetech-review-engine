import { constants } from 'node:fs';
import { open, realpath } from 'node:fs/promises';
import { isAbsolute, resolve } from 'node:path';
import { TextDecoder } from 'node:util';
import { createIdentityCipher, type IdentityKeyring } from './identity-crypto.js';

export interface IdentityServerConfiguration {
  readonly publicOrigin: string;
  readonly github: {
    readonly clientId: string;
    readonly clientSecret: string;
    readonly appId: string;
    readonly namespace: 'review' | 'planner';
  };
  readonly sessionKeys: IdentityKeyring;
  readonly database: {
    readonly identityUrl: string;
    readonly tenantAuditUrl: string;
    readonly securityAuditUrl: string;
    readonly schema: string;
    readonly includeRouting?: boolean;
    readonly includePullRequestNumber?: boolean;
  };
}

const MAX_FILE_BYTES = 65_536;
const unavailable = () => new Error('Identity configuration unavailable');

function record(value: unknown, fields?: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw unavailable();
  const keys = Object.keys(value);
  if (fields && (keys.length !== fields.length || keys.some((key) => !fields.includes(key))))
    throw unavailable();
  return value as Record<string, unknown>;
}

function text(value: unknown, max: number): string {
  if (
    typeof value !== 'string' ||
    value.length < 1 ||
    value.length > max ||
    Buffer.byteLength(value, 'utf8') > max ||
    Buffer.from(value, 'utf8').toString('utf8') !== value
  )
    throw unavailable();
  return value;
}

function hasControls(value: string): boolean {
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if (code <= 31 || (code >= 127 && code <= 159)) return true;
  }
  return false;
}

function origin(value: unknown): string {
  const input = text(value, 2048);
  if (!/^https:\/\/[^/?#\\]+\/?$/i.test(input) || hasControls(input) || /\s/u.test(input))
    throw unavailable();
  const parsed = new URL(input);
  if (
    parsed.protocol !== 'https:' ||
    !parsed.hostname ||
    parsed.username ||
    parsed.password ||
    parsed.pathname !== '/' ||
    parsed.search ||
    parsed.hash
  )
    throw unavailable();
  return parsed.origin;
}

function postgres(value: unknown): { url: string; identity: string } {
  const input = text(value, 8192);
  if (hasControls(input) || /\s/u.test(input) || input.includes('\\') || input.includes('#'))
    throw unavailable();
  const parsed = new URL(input);
  if (
    !['postgres:', 'postgresql:'].includes(parsed.protocol) ||
    !parsed.hostname ||
    !parsed.username ||
    !parsed.password ||
    !parsed.pathname.startsWith('/') ||
    parsed.pathname.length < 2 ||
    parsed.hash ||
    parsed.port === '0'
  )
    throw unavailable();
  const components = [parsed.username, parsed.password, parsed.pathname.slice(1)].map((part) =>
    decodeURIComponent(part),
  );
  if (components.some((part) => !part || hasControls(part))) throw unavailable();
  const parameters = [...parsed.searchParams];
  // Check the spelling before URL normalization so aliases like 127.1 cannot
  // acquire the plaintext exception by being rewritten to a loopback address.
  const authority = /^postgres(?:ql)?:\/\/([^/?#]+)/i.exec(input)?.[1] ?? '';
  const rawHost = authority.slice(authority.lastIndexOf('@') + 1);
  const local = /^(?:localhost|127\.0\.0\.1|\[::1\])(?::[0-9]+)?$/i.test(rawHost);
  if (
    (parameters.length === 0 && !local) ||
    (input.includes('?') && parameters.length === 0) ||
    parameters.some(([name]) => !['sslmode', 'sslrootcert'].includes(name)) ||
    parsed.searchParams.getAll('sslmode').length > 1 ||
    parsed.searchParams.getAll('sslrootcert').length > 1 ||
    (parameters.length > 0 && parsed.searchParams.get('sslmode') !== 'verify-full')
  )
    throw unavailable();
  const certificate = parsed.searchParams.get('sslrootcert');
  if (certificate !== null) {
    text(certificate, 4096);
    if (
      !isAbsolute(certificate) ||
      resolve(certificate) !== certificate ||
      hasControls(certificate)
    )
      throw unavailable();
  }
  // Rebuild only the allowlisted options so pg never receives an unreviewed URI option.
  parsed.search = '';
  if (parameters.length > 0) parsed.searchParams.set('sslmode', 'verify-full');
  if (certificate !== null) parsed.searchParams.set('sslrootcert', certificate);
  // Explicit user, password, database and port avoid pg's credential/port environment defaults.
  parsed.port ||= '5432';
  return {
    url: parsed.href,
    identity: JSON.stringify([parsed.hostname.toLowerCase(), parsed.port, ...components]),
  };
}

async function checkCertificate(path: string): Promise<void> {
  if ((await realpath(path)) !== path || typeof process.getuid !== 'function') throw unavailable();
  const certificate = await open(
    path,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const metadata = await certificate.stat({ bigint: true });
    // CA certificates are public data; trusted ownership and absence of write access matter.
    if (
      !metadata.isFile() ||
      (metadata.mode & 0o022n) !== 0n ||
      ![0n, BigInt(process.getuid())].includes(metadata.uid) ||
      metadata.size < 1n ||
      metadata.size > 1_048_576n
    )
      throw unavailable();
  } finally {
    await certificate.close();
  }
}

function parse(value: unknown): IdentityServerConfiguration {
  const root = record(value, ['publicOrigin', 'github', 'sessionKeys', 'database']);
  const github = record(root.github, ['clientId', 'clientSecret', 'appId', 'namespace']);
  const clientId = text(github.clientId, 128);
  const clientSecret = text(github.clientSecret, 4096);
  const appId = text(github.appId, 19);
  if (
    !/^[A-Za-z0-9_.-]{1,128}$/.test(clientId) ||
    !/^[\x21-\x7e]{16,4096}$/.test(clientSecret) ||
    !/^[1-9][0-9]{0,18}$/.test(appId) ||
    BigInt(appId) > 9_223_372_036_854_775_807n ||
    !['review', 'planner'].includes(github.namespace as string)
  )
    throw unavailable();
  const rawKeyring = record(root.sessionKeys, ['activeKeyId', 'keys']);
  const rawKeys = record(rawKeyring.keys);
  const keys: Record<string, string> = Object.create(null) as Record<string, string>;
  for (const [id, encoded] of Object.entries(rawKeys)) {
    if (['__proto__', 'constructor', 'prototype'].includes(id)) throw unavailable();
    keys[id] = text(encoded, 44);
  }
  const sessionKeys = Object.freeze({
    activeKeyId: text(rawKeyring.activeKeyId, 32),
    keys: Object.freeze(keys),
  });
  createIdentityCipher(sessionKeys);

  const database = record(root.database);
  const databaseFields = ['identityUrl', 'tenantAuditUrl', 'securityAuditUrl', 'schema'];
  if (
    Object.keys(database).some(
      (key) => ![...databaseFields, 'includeRouting', 'includePullRequestNumber'].includes(key),
    ) ||
    databaseFields.some((key) => !Object.hasOwn(database, key)) ||
    (Object.hasOwn(database, 'includeRouting') && typeof database.includeRouting !== 'boolean') ||
    (Object.hasOwn(database, 'includePullRequestNumber') &&
      typeof database.includePullRequestNumber !== 'boolean')
  )
    throw unavailable();
  const identity = postgres(database.identityUrl);
  const tenantAudit = postgres(database.tenantAuditUrl);
  const securityAudit = postgres(database.securityAuditUrl);
  const schema = text(database.schema, 63);
  if (
    !/^[a-z_][a-z0-9_]{0,62}$/.test(schema) ||
    new Set([identity.identity, tenantAudit.identity, securityAudit.identity]).size !== 3
  )
    throw unavailable();
  // Distinct URLs are only an early configuration check; actual pool role checks remain mandatory.
  return Object.freeze({
    publicOrigin: origin(root.publicOrigin),
    github: Object.freeze({
      clientId,
      clientSecret,
      appId,
      namespace: github.namespace as 'review' | 'planner',
    }),
    sessionKeys,
    database: Object.freeze({
      identityUrl: identity.url,
      tenantAuditUrl: tenantAudit.url,
      securityAuditUrl: securityAudit.url,
      schema,
      ...(database.includeRouting === undefined
        ? {}
        : { includeRouting: database.includeRouting as boolean }),
      ...(database.includePullRequestNumber === undefined
        ? {}
        : { includePullRequestNumber: database.includePullRequestNumber as boolean }),
    }),
  });
}

/**
 * Load a canonical, nonsymlinked, operator-owned private secret bundle (at most 64 KiB).
 * Explicit PostgreSQL credentials/database and the defaulted port never use PG environment
 * defaults. Non-loopback hosts require verify-full TLS; only exact localhost, 127.0.0.1
 * and [::1] permit an option-free local connection. URI options allow only verify-full
 * plus an optional owned, non-writable CA path; CA metadata checks are not a certificate-validity or live-TLS proof. Actual database
 * role checks are still required. The returned configuration is frozen at every object level.
 */
export async function loadIdentityConfiguration(
  path: string,
): Promise<IdentityServerConfiguration> {
  try {
    if (
      process.env['NODE_TLS_REJECT_UNAUTHORIZED'] === '0' ||
      typeof path !== 'string' ||
      path.length > 4096 ||
      !isAbsolute(path) ||
      resolve(path) !== path ||
      (await realpath(path)) !== path ||
      typeof process.getuid !== 'function'
    )
      throw unavailable();
    // NONBLOCK also prevents a substituted FIFO from blocking before the regular-file check.
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    let bytes: Buffer | undefined;
    try {
      const before = await file.stat({ bigint: true });
      if (
        !before.isFile() ||
        (before.mode & 0o077n) !== 0n ||
        ![0n, BigInt(process.getuid())].includes(before.uid) ||
        before.size < 1n ||
        before.size > BigInt(MAX_FILE_BYTES)
      )
        throw unavailable();
      bytes = Buffer.alloc(MAX_FILE_BYTES + 1);
      let count = 0;
      while (count < bytes.length) {
        const result = await file.read(bytes, count, bytes.length - count, count);
        if (result.bytesRead === 0) break;
        count += result.bytesRead;
      }
      const after = await file.stat({ bigint: true });
      if (
        count > MAX_FILE_BYTES ||
        before.size !== BigInt(count) ||
        before.size !== after.size ||
        before.mode !== after.mode ||
        before.uid !== after.uid ||
        before.gid !== after.gid ||
        before.mtimeNs !== after.mtimeNs ||
        before.ctimeNs !== after.ctimeNs
      )
        throw unavailable();
      const json = new TextDecoder('utf-8', {
        fatal: true,
        ignoreBOM: true,
      }).decode(bytes.subarray(0, count));
      const configuration = parse(JSON.parse(json) as unknown);
      const certificates = new Set(
        [
          configuration.database.identityUrl,
          configuration.database.tenantAuditUrl,
          configuration.database.securityAuditUrl,
        ].flatMap((url) => {
          const path = new URL(url).searchParams.get('sslrootcert');
          return path === null ? [] : [path];
        }),
      );
      for (const path of certificates) await checkCertificate(path);
      if (process.env['NODE_TLS_REJECT_UNAUTHORIZED'] === '0') throw unavailable();
      return configuration;
    } finally {
      bytes?.fill(0);
      await file.close();
    }
  } catch {
    throw unavailable();
  }
}
