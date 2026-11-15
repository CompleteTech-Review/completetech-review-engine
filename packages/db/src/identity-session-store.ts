import { createHash } from 'node:crypto';
import { openTenantDatabase, type TenantQueries } from './tenant-database.js';

export interface IdentitySessionStoreOptions {
  readonly connectionString: string;
  readonly schema?: string;
  readonly appNamespace: 'review' | 'planner';
  readonly githubAppId: string;
}
export interface IdentityOAuthState {
  readonly encryptedVerifier: string;
  readonly expiresAt: number;
}
export interface IdentityMembership {
  readonly memberId: string;
  readonly organizationId: string;
  readonly roleKeys: readonly string[];
  readonly fingerprint: string;
  readonly repository?: {
    readonly id: string;
    readonly githubRepoId: string;
    readonly fullName: string;
    readonly installationId: string;
  };
}
export interface IdentitySessionRecord {
  readonly id: string;
  readonly tenantId: string;
  readonly sessionHash: string;
  readonly csrfHash: string;
  readonly memberId: string;
  readonly githubUserId: string;
  readonly login: string;
  readonly encryptedToken: string;
  readonly privilegeFingerprint: string;
  readonly tokenExpiresAt: number;
  readonly absoluteExpiresAt: number;
  readonly lastSeenAt: number;
}
export interface IdentityCreateSession {
  readonly id: string;
  readonly tenantId: string;
  readonly sessionHash: string;
  readonly csrfHash: string;
  readonly memberId: string;
  readonly githubUserId: string;
  readonly login: string;
  readonly encryptedToken: string;
  readonly privilegeFingerprint: string;
  readonly tokenExpiresAt: number;
  readonly absoluteExpiresAt: number;
}
export interface IdentitySessionStore {
  putState(
    input: {
      readonly tenantId: string;
      readonly stateHash: string;
      readonly encryptedVerifier: string;
      readonly expiresAt: number;
    },
    signal?: AbortSignal,
  ): Promise<boolean>;
  consumeState(
    tenantId: string,
    stateHash: string,
    signal?: AbortSignal,
  ): Promise<IdentityOAuthState | null>;
  member(
    input: {
      readonly tenantId: string;
      readonly githubUserId: string;
      readonly repositoryId?: string;
    },
    signal?: AbortSignal,
  ): Promise<IdentityMembership | null>;
  createSession(input: IdentityCreateSession, signal?: AbortSignal): Promise<boolean>;
  session(
    tenantId: string,
    sessionHash: string,
    signal?: AbortSignal,
  ): Promise<IdentitySessionRecord | null>;
  refreshSession(
    input: {
      readonly tenantId: string;
      readonly sessionHash: string;
      readonly newSessionHash: string;
      readonly newCsrfHash: string;
      readonly expectedPrivilegeFingerprint: string;
      readonly privilegeFingerprint: string;
    },
    signal?: AbortSignal,
  ): Promise<boolean>;
  revokeSession(tenantId: string, sessionHash: string, signal?: AbortSignal): Promise<void>;
  reviews(
    input: {
      readonly tenantId: string;
      readonly sessionHash: string;
      readonly githubUserId: string;
      readonly repositoryId: string;
      readonly githubRepoId: string;
      readonly fullName: string;
    },
    signal?: AbortSignal,
  ): Promise<{
    readonly allowed: boolean;
    readonly reviews: readonly {
      readonly id: string;
      readonly headSha: string;
      readonly status: string;
      readonly decision: string | null;
    }[];
  }>;
  close(): Promise<void>;
}
/** Operator-only, tenant/app-scoped retention operation on the existing checked role. */
export interface IdentityCleanupStore extends IdentitySessionStore {
  cleanupExpired(
    tenantId: string,
    batchLimit: number,
    signal?: AbortSignal,
  ): Promise<{ sessions: number; states: number }>;
}

export class IdentitySessionStoreError extends Error {
  constructor(readonly reason: 'invalid_input' | 'unavailable') {
    super(`Identity session ${reason}`);
    this.name = 'IdentitySessionStoreError';
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const HASH = /^[0-9a-f]{64}$/;
const SCHEMA = /^[a-z_][a-z0-9_]{0,62}$/;
const READ_TABLES = [
  'tenants',
  'organizations',
  'members',
  'roles',
  'member_roles',
  'repositories',
  'installations',
  'repository_installation_bindings',
  'review_runs',
];
const OWN_TABLES = ['identity_oauth_states', 'identity_sessions'];
const MUTABLE_COLUMNS = ['session_hash', 'csrf_hash', 'privilege_fingerprint', 'last_seen_at'];
const REVIEW_ROLES = [
  'platform_operator',
  'org_owner_admin',
  'repo_admin',
  'contributor_reviewer',
  'read_only_observer',
  'owner',
  'admin',
  'member',
];
const validId = (value: unknown): value is string => typeof value === 'string' && UUID.test(value);
const validHash = (value: unknown): value is string =>
  typeof value === 'string' && HASH.test(value);
const validNumberId = (value: unknown): value is string =>
  typeof value === 'string' &&
  /^[1-9][0-9]{0,18}$/.test(value) &&
  BigInt(value) <= 9223372036854775807n;
const validTime = (value: unknown): value is number =>
  typeof value === 'number' &&
  Number.isSafeInteger(value) &&
  value > 0 &&
  value <= 8_640_000_000_000_000;
const validEncrypted = (value: unknown): value is string =>
  typeof value === 'string' &&
  Buffer.byteLength(value) > 0 &&
  Buffer.byteLength(value) <= 16_384 &&
  /^v1\.[A-Za-z0-9_-]{1,32}\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{22}$/.test(value);
const validRepositoryName = (value: unknown): value is string => {
  if (typeof value !== 'string') return false;
  const parts = value.split('/');
  return (
    parts.length === 2 &&
    /^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/.test(parts[0]!) &&
    /^[A-Za-z0-9_.-]{1,100}$/.test(parts[1]!) &&
    !['.', '..'].includes(parts[1]!)
  );
};
const invalid = () => new IdentitySessionStoreError('invalid_input');
const unavailable = () => new IdentitySessionStoreError('unavailable');
const date = (value: unknown): number => {
  if (!(value instanceof Date) || !Number.isFinite(value.getTime())) throw unavailable();
  return value.getTime();
};

/** Additional least-privilege boundary: this credential cannot provision members or grants. */
async function assertSessionRole(queries: TenantQueries, schema: string): Promise<void> {
  const result = await queries.query<{ safe: boolean }>(
    `SELECT
      (SELECT count(*) = 2 FROM pg_catalog.pg_class c
        JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
        WHERE n.nspname=$1 AND c.relkind='r' AND c.relname=ANY($3::text[])
          AND pg_catalog.has_table_privilege(current_user,c.oid,'SELECT')
          AND pg_catalog.has_table_privilege(current_user,c.oid,'INSERT')
          AND pg_catalog.has_table_privilege(current_user,c.oid,'DELETE'))
      AND NOT EXISTS (
        SELECT 1 FROM pg_catalog.pg_class c
        JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
        WHERE n.nspname NOT IN ('pg_catalog','information_schema')
          AND n.nspname !~ '^pg_(toast|temp)' AND c.relkind IN ('r','p','v','m','f')
          AND (
            ((n.nspname<>$1 OR NOT c.relname=ANY($2::text[] || $3::text[])) AND
              (pg_catalog.has_table_privilege(current_user,c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
                OR pg_catalog.has_any_column_privilege(current_user,c.oid,'SELECT,INSERT,UPDATE,REFERENCES')))
            OR (n.nspname=$1 AND c.relname=ANY($2::text[]) AND
              (pg_catalog.has_table_privilege(current_user,c.oid,'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
                OR pg_catalog.has_any_column_privilege(current_user,c.oid,'INSERT,UPDATE,REFERENCES')))
            OR (n.nspname=$1 AND c.relname='identity_oauth_states' AND
              (pg_catalog.has_table_privilege(current_user,c.oid,'UPDATE,TRUNCATE,REFERENCES,TRIGGER')
                OR pg_catalog.has_any_column_privilege(current_user,c.oid,'UPDATE,REFERENCES')))
            OR (n.nspname=$1 AND c.relname='identity_sessions' AND
              (pg_catalog.has_table_privilege(current_user,c.oid,'UPDATE,TRUNCATE,REFERENCES,TRIGGER')
                OR pg_catalog.has_any_column_privilege(current_user,c.oid,'REFERENCES')
                OR EXISTS (SELECT 1 FROM pg_catalog.pg_attribute a WHERE a.attrelid=c.oid
                  AND a.attnum>0 AND NOT a.attisdropped AND NOT a.attname=ANY($4::text[])
                  AND pg_catalog.has_column_privilege(current_user,c.oid,a.attnum,'UPDATE'))))
          )) AS safe`,
    [schema, READ_TABLES, OWN_TABLES, MUTABLE_COLUMNS],
  );
  if (!result.rows[0]?.safe) throw unavailable();
}

const CURRENT_SESSION = `token_expires_at > statement_timestamp()
  AND absolute_expires_at > statement_timestamp()
  AND last_seen_at > statement_timestamp() - interval '30 minutes'`;

/** Separate configured pool; there is intentionally no DATABASE_URL fallback. */
export function openIdentitySessionStore(
  options: IdentitySessionStoreOptions,
): IdentityCleanupStore {
  if (
    !options ||
    typeof options !== 'object' ||
    typeof options.connectionString !== 'string' ||
    !options.connectionString ||
    !['review', 'planner'].includes(options.appNamespace) ||
    !validNumberId(options.githubAppId)
  )
    throw invalid();
  const schema = options.schema ?? 'public';
  if (!SCHEMA.test(schema)) throw invalid();
  let connectionString: string;
  try {
    const url = new URL(options.connectionString);
    if (
      !['postgres:', 'postgresql:'].includes(url.protocol) ||
      !url.username ||
      !url.password ||
      !url.hostname ||
      !url.pathname.startsWith('/') ||
      !decodeURIComponent(url.pathname.slice(1))
    )
      throw invalid();
    // Never permit PGUSER/PGPASSWORD/PGDATABASE to supply a missing credential,
    // including through a query override. Host/port/options support the owned local
    // Unix-socket fixture; production file parsing applies the stricter TLS policy.
    decodeURIComponent(url.username);
    decodeURIComponent(url.password);
    const seen = new Set<string>();
    for (const [name, value] of url.searchParams) {
      if (
        seen.has(name) ||
        ['user', 'password', 'database', 'dbname'].includes(name) ||
        ((name === 'host' || name === 'port') && !value)
      )
        throw invalid();
      seen.add(name);
    }
    const port = url.searchParams.get('port') ?? url.port;
    if (port && (!/^[1-9][0-9]{0,4}$/.test(port) || Number(port) > 65535)) throw invalid();
    if (!port) url.port = '5432';
    connectionString = url.toString();
  } catch {
    throw invalid();
  }
  const appNamespace = options.appNamespace;
  const githubAppId = options.githubAppId;
  const database = openTenantDatabase({
    connectionString,
    schema,
    maxConnections: 4,
    transactionTimeoutMs: 4000,
  });
  const run = async <T>(
    tenantId: string,
    operation: (queries: TenantQueries) => Promise<T>,
    signal?: AbortSignal,
  ): Promise<T> => {
    if (!validId(tenantId)) throw invalid();
    try {
      return await database.transaction(
        tenantId,
        async (queries) => {
          await assertSessionRole(queries, schema);
          await queries.query("SET LOCAL lock_timeout = '1000ms'");
          return operation(queries);
        },
        signal,
      );
    } catch {
      throw unavailable();
    }
  };
  let closing: Promise<void> | undefined;
  const store: IdentityCleanupStore = {
    async putState(input, signal) {
      if (!input || typeof input !== 'object') throw invalid();
      const { tenantId, stateHash, encryptedVerifier, expiresAt } = input;
      if (
        !validId(tenantId) ||
        !validHash(stateHash) ||
        !validEncrypted(encryptedVerifier) ||
        !validTime(expiresAt)
      )
        throw invalid();
      return run(
        tenantId,
        async (queries) => {
          // Serialize the fixed per-tenant/app state budget, including concurrent logins.
          await queries.query(
            'SELECT pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended($1,0))',
            [`identity-state:${tenantId}:${appNamespace}:${githubAppId}`],
          );
          await queries.query(
            'DELETE FROM identity_oauth_states WHERE tenant_id=$1 AND app_namespace=$2 AND github_app_id=$3 AND expires_at<=statement_timestamp()',
            [tenantId, appNamespace, githubAppId],
          );
          await queries.query(
            `INSERT INTO identity_oauth_states (tenant_id,app_namespace,github_app_id,state_hash,encrypted_verifier,expires_at)
          SELECT $1,$2,$3,$4,$5,$6 WHERE $6::timestamptz > statement_timestamp()
          AND $6::timestamptz <= statement_timestamp()+interval '10 minutes'
          AND (SELECT count(*) FROM identity_oauth_states WHERE tenant_id=$1 AND app_namespace=$2 AND github_app_id=$3)<128
          ON CONFLICT DO NOTHING`,
            [
              tenantId,
              appNamespace,
              githubAppId,
              stateHash,
              encryptedVerifier,
              new Date(expiresAt),
            ],
          );
          const result = await queries.query<{ matches: boolean }>(
            'SELECT encrypted_verifier=$5 AND expires_at=$6::timestamptz AS matches FROM identity_oauth_states WHERE tenant_id=$1 AND app_namespace=$2 AND github_app_id=$3 AND state_hash=$4',
            [
              tenantId,
              appNamespace,
              githubAppId,
              stateHash,
              encryptedVerifier,
              new Date(expiresAt),
            ],
          );
          return result.rows[0]?.matches === true;
        },
        signal,
      );
    },
    async consumeState(tenantId, stateHash, signal) {
      if (!validId(tenantId) || !validHash(stateHash)) throw invalid();
      return run(
        tenantId,
        async (queries) => {
          const result = await queries.query<{ encrypted_verifier: string; expires_at: Date }>(
            `DELETE FROM identity_oauth_states WHERE tenant_id=$1 AND app_namespace=$2 AND github_app_id=$3 AND state_hash=$4
          RETURNING encrypted_verifier, CASE WHEN expires_at>statement_timestamp() THEN expires_at ELSE NULL END AS expires_at`,
            [tenantId, appNamespace, githubAppId, stateHash],
          );
          const row = result.rows[0];
          return row?.expires_at
            ? { encryptedVerifier: row.encrypted_verifier, expiresAt: date(row.expires_at) }
            : null;
        },
        signal,
      );
    },
    async member(input, signal) {
      if (!input || typeof input !== 'object') throw invalid();
      const { tenantId, githubUserId, repositoryId } = input;
      if (
        !validId(tenantId) ||
        !validNumberId(githubUserId) ||
        (repositoryId !== undefined && !validId(repositoryId))
      )
        throw invalid();
      return run(
        tenantId,
        async (queries) => {
          const result = await queries.query<{
            id: string;
            organization_id: string;
            grants: [string, string, string][];
            repository_id: string | null;
            github_repo_id: string | null;
            full_name: string | null;
            installation_id: string | null;
          }>(
            `SELECT m.id,m.organization_id,
          COALESCE((SELECT jsonb_agg(jsonb_build_array(r.id::text,r.key,extract(epoch FROM mr.granted_at)::text) ORDER BY r.key,r.id)
            FROM member_roles mr JOIN roles r ON r.id=mr.role_id AND r.tenant_id=mr.tenant_id
            WHERE mr.tenant_id=m.tenant_id AND mr.member_id=m.id),'[]'::jsonb) AS grants,
          CASE WHEN installation.id IS NOT NULL THEN repo.id END AS repository_id,repo.github_repo_id::text,repo.full_name,installation.id AS installation_id
          FROM members m
          LEFT JOIN repositories repo ON repo.tenant_id=m.tenant_id AND repo.organization_id=m.organization_id AND repo.id=$3 AND NOT repo.archived
          LEFT JOIN repository_installation_bindings binding ON binding.tenant_id=m.tenant_id AND binding.repository_id=repo.id AND binding.organization_id=m.organization_id AND binding.app_namespace=$4 AND binding.github_app_id=$5
          LEFT JOIN installations installation ON installation.id=binding.installation_id AND installation.tenant_id=m.tenant_id AND installation.suspended_at IS NULL AND installation.app_namespace=$4 AND installation.github_app_id=$5
          WHERE m.tenant_id=$1 AND m.github_user_id=$2`,
            [tenantId, githubUserId, repositoryId ?? null, appNamespace, githubAppId],
          );
          const row = result.rows[0];
          if (!row) return null;
          const grants = row.grants;
          if (
            !Array.isArray(grants) ||
            grants.some(
              (grant) =>
                !Array.isArray(grant) ||
                grant.length !== 3 ||
                grant.some((value) => typeof value !== 'string'),
            )
          )
            throw unavailable();
          const fingerprint = createHash('sha256')
            .update(JSON.stringify([row.id, row.organization_id, githubUserId, grants]))
            .digest('hex');
          return {
            memberId: row.id,
            organizationId: row.organization_id,
            roleKeys: Object.freeze(grants.map((grant) => grant[1])),
            fingerprint,
            ...(row.repository_id !== null
              ? {
                  repository: {
                    id: row.repository_id!,
                    githubRepoId: row.github_repo_id!,
                    fullName: row.full_name!,
                    installationId: row.installation_id!,
                  },
                }
              : {}),
          };
        },
        signal,
      );
    },
    async createSession(input, signal) {
      if (!input || typeof input !== 'object') throw invalid();
      const {
        id,
        tenantId,
        sessionHash,
        csrfHash,
        memberId,
        githubUserId,
        login,
        encryptedToken,
        privilegeFingerprint,
        tokenExpiresAt,
        absoluteExpiresAt,
      } = input;
      if (
        !validId(id) ||
        !validId(tenantId) ||
        !validId(memberId) ||
        !validHash(sessionHash) ||
        !validHash(csrfHash) ||
        !validHash(privilegeFingerprint) ||
        !validNumberId(githubUserId) ||
        typeof login !== 'string' ||
        Buffer.byteLength(login) < 1 ||
        Buffer.byteLength(login) > 128 ||
        !/^[A-Za-z0-9-]{1,100}$/.test(login) ||
        !validEncrypted(encryptedToken) ||
        !validTime(tokenExpiresAt) ||
        !validTime(absoluteExpiresAt) ||
        absoluteExpiresAt > tokenExpiresAt
      )
        throw invalid();
      const values = [
        id,
        tenantId,
        appNamespace,
        githubAppId,
        sessionHash,
        csrfHash,
        memberId,
        githubUserId,
        login,
        encryptedToken,
        privilegeFingerprint,
        new Date(tokenExpiresAt),
        new Date(absoluteExpiresAt),
      ];
      return run(
        tenantId,
        async (queries) => {
          await queries.query(
            'SELECT pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended($1,0))',
            [`identity-session:${tenantId}:${appNamespace}:${githubAppId}:${memberId}`],
          );
          await queries.query(
            `DELETE FROM identity_sessions WHERE tenant_id=$1 AND app_namespace=$2
              AND github_app_id=$3 AND member_id=$4
              AND (token_expires_at<=statement_timestamp() OR absolute_expires_at<=statement_timestamp()
                OR last_seen_at<=statement_timestamp()-interval '30 minutes')`,
            [tenantId, appNamespace, githubAppId, memberId],
          );
          await queries.query(
            `INSERT INTO identity_sessions (id,tenant_id,app_namespace,github_app_id,session_hash,csrf_hash,member_id,github_user_id,login,encrypted_token,privilege_fingerprint,token_expires_at,absolute_expires_at)
          SELECT $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13 FROM members m
          WHERE m.id=$7 AND m.tenant_id=$2 AND m.github_user_id=$8
            AND $12::timestamptz>statement_timestamp() AND $13::timestamptz>statement_timestamp()
            AND $13::timestamptz<=statement_timestamp()+interval '8 hours'
            AND (SELECT count(*) FROM identity_sessions WHERE tenant_id=$2 AND app_namespace=$3 AND github_app_id=$4 AND member_id=$7)<16
          ON CONFLICT DO NOTHING`,
            values,
          );
          const result = await queries.query<{ matches: boolean }>(
            `SELECT id=$1 AND csrf_hash=$6 AND member_id=$7 AND github_user_id=$8 AND login=$9 AND encrypted_token=$10
          AND privilege_fingerprint=$11 AND token_expires_at=$12::timestamptz AND absolute_expires_at=$13::timestamptz AS matches
          FROM identity_sessions WHERE tenant_id=$2 AND app_namespace=$3 AND github_app_id=$4 AND session_hash=$5`,
            values,
          );
          return result.rows[0]?.matches === true;
        },
        signal,
      );
    },
    async session(tenantId, sessionHash, signal) {
      if (!validId(tenantId) || !validHash(sessionHash)) throw invalid();
      return run(
        tenantId,
        async (queries) => {
          const result = await queries.query<{
            id: string;
            tenant_id: string;
            session_hash: string;
            csrf_hash: string;
            member_id: string;
            github_user_id: string;
            login: string;
            encrypted_token: string;
            privilege_fingerprint: string;
            token_expires_at: Date;
            absolute_expires_at: Date;
            last_seen_at: Date;
          }>(
            `SELECT s.id,s.tenant_id,s.session_hash,s.csrf_hash,s.member_id,s.github_user_id::text,s.login,s.encrypted_token,s.privilege_fingerprint,s.token_expires_at,s.absolute_expires_at,s.last_seen_at
          FROM identity_sessions s JOIN members m ON m.id=s.member_id AND m.tenant_id=s.tenant_id AND m.github_user_id=s.github_user_id
          WHERE s.tenant_id=$1 AND s.app_namespace=$2 AND s.github_app_id=$3 AND s.session_hash=$4
            AND s.token_expires_at>statement_timestamp() AND s.absolute_expires_at>statement_timestamp() AND s.last_seen_at>statement_timestamp()-interval '30 minutes'`,
            [tenantId, appNamespace, githubAppId, sessionHash],
          );
          const row = result.rows[0];
          return row
            ? {
                id: row.id,
                tenantId: row.tenant_id,
                sessionHash: row.session_hash,
                csrfHash: row.csrf_hash,
                memberId: row.member_id,
                githubUserId: row.github_user_id,
                login: row.login,
                encryptedToken: row.encrypted_token,
                privilegeFingerprint: row.privilege_fingerprint,
                tokenExpiresAt: date(row.token_expires_at),
                absoluteExpiresAt: date(row.absolute_expires_at),
                lastSeenAt: date(row.last_seen_at),
              }
            : null;
        },
        signal,
      );
    },
    async refreshSession(input, signal) {
      if (!input || typeof input !== 'object') throw invalid();
      const {
        tenantId,
        sessionHash,
        newSessionHash,
        newCsrfHash,
        expectedPrivilegeFingerprint,
        privilegeFingerprint,
      } = input;
      if (
        !validId(tenantId) ||
        ![
          sessionHash,
          newSessionHash,
          newCsrfHash,
          expectedPrivilegeFingerprint,
          privilegeFingerprint,
        ].every(validHash)
      )
        throw invalid();
      return run(
        tenantId,
        async (queries) => {
          const result = await queries.query(
            `UPDATE identity_sessions SET session_hash=$5,csrf_hash=$6,privilege_fingerprint=$8,last_seen_at=statement_timestamp()
          WHERE tenant_id=$1 AND app_namespace=$2 AND github_app_id=$3 AND session_hash=$4 AND privilege_fingerprint=$7 AND ${CURRENT_SESSION}
          AND EXISTS (SELECT 1 FROM members m WHERE m.id=identity_sessions.member_id AND m.tenant_id=$1 AND m.github_user_id=identity_sessions.github_user_id)`,
            [
              tenantId,
              appNamespace,
              githubAppId,
              sessionHash,
              newSessionHash,
              newCsrfHash,
              expectedPrivilegeFingerprint,
              privilegeFingerprint,
            ],
          );
          return result.rowCount === 1;
        },
        signal,
      );
    },
    async revokeSession(tenantId, sessionHash, signal) {
      if (!validId(tenantId) || !validHash(sessionHash)) throw invalid();
      await run(
        tenantId,
        async (queries) => {
          await queries.query(
            'DELETE FROM identity_sessions WHERE tenant_id=$1 AND app_namespace=$2 AND github_app_id=$3 AND session_hash=$4',
            [tenantId, appNamespace, githubAppId, sessionHash],
          );
        },
        signal,
      );
    },
    async cleanupExpired(tenantId, batchLimit, signal) {
      if (!validId(tenantId) || !Number.isInteger(batchLimit) || batchLimit < 1 || batchLimit > 100)
        throw invalid();
      return run(
        tenantId,
        async (queries) => {
          // DELETE rechecks the target predicate after waiting for a concurrent update.
          // A bounded lock timeout makes contention fail safely for an operator retry.
          const sessions = await queries.query(
            `WITH expired AS (
              SELECT id FROM identity_sessions
              WHERE tenant_id=$1 AND app_namespace=$2 AND github_app_id=$3
                AND (token_expires_at<=statement_timestamp() OR absolute_expires_at<=statement_timestamp()
                  OR last_seen_at<=statement_timestamp()-interval '30 minutes')
              ORDER BY id LIMIT $4
            ) DELETE FROM identity_sessions s USING expired e
              WHERE s.id=e.id AND s.tenant_id=$1 AND s.app_namespace=$2 AND s.github_app_id=$3
                AND (s.token_expires_at<=statement_timestamp() OR s.absolute_expires_at<=statement_timestamp()
                  OR s.last_seen_at<=statement_timestamp()-interval '30 minutes')`,
            [tenantId, appNamespace, githubAppId, batchLimit],
          );
          const states = await queries.query(
            `WITH expired AS (
              SELECT state_hash FROM identity_oauth_states
              WHERE tenant_id=$1 AND app_namespace=$2 AND github_app_id=$3
                AND expires_at<=statement_timestamp()
              ORDER BY state_hash LIMIT $4
            ) DELETE FROM identity_oauth_states s USING expired e
              WHERE s.state_hash=e.state_hash AND s.tenant_id=$1 AND s.app_namespace=$2 AND s.github_app_id=$3
                AND s.expires_at<=statement_timestamp()`,
            [tenantId, appNamespace, githubAppId, batchLimit],
          );
          if (sessions.rowCount === null || states.rowCount === null) throw unavailable();
          return { sessions: sessions.rowCount, states: states.rowCount };
        },
        signal,
      );
    },
    async reviews(input, signal) {
      if (!input || typeof input !== 'object') throw invalid();
      const { tenantId, sessionHash, githubUserId, repositoryId, githubRepoId, fullName } = input;
      if (
        !validId(tenantId) ||
        !validHash(sessionHash) ||
        !validNumberId(githubUserId) ||
        !validId(repositoryId) ||
        !validNumberId(githubRepoId) ||
        !validRepositoryName(fullName)
      )
        throw invalid();
      return run(
        tenantId,
        async (queries) => {
          const result = await queries.query<{
            allowed: boolean;
            reviews: { id: string; headSha: string; status: string; decision: string | null }[];
          }>(
            `WITH authorized AS (
          SELECT s.id FROM identity_sessions s
          JOIN members m ON m.id=s.member_id AND m.tenant_id=s.tenant_id AND m.github_user_id=s.github_user_id
          JOIN repositories r ON r.tenant_id=m.tenant_id AND r.organization_id=m.organization_id AND r.id=$6 AND NOT r.archived AND r.github_repo_id=$7 AND r.full_name=$8
          JOIN repository_installation_bindings b ON b.tenant_id=r.tenant_id AND b.repository_id=r.id AND b.organization_id=r.organization_id AND b.app_namespace=$2 AND b.github_app_id=$3
          JOIN installations i ON i.id=b.installation_id AND i.tenant_id=r.tenant_id AND i.suspended_at IS NULL AND i.app_namespace=$2 AND i.github_app_id=$3
          WHERE s.tenant_id=$1 AND s.app_namespace=$2 AND s.github_app_id=$3 AND s.session_hash=$4 AND s.github_user_id=$5
            AND s.token_expires_at>statement_timestamp() AND s.absolute_expires_at>statement_timestamp() AND s.last_seen_at>statement_timestamp()-interval '30 minutes'
            AND EXISTS (SELECT 1 FROM member_roles mr JOIN roles role ON role.id=mr.role_id AND role.tenant_id=mr.tenant_id WHERE mr.tenant_id=m.tenant_id AND mr.member_id=m.id AND role.key=ANY($9::text[]))
        ) SELECT EXISTS(SELECT 1 FROM authorized) AS allowed,
          COALESCE((SELECT jsonb_agg(jsonb_build_object('id',rr.id,'headSha',rr.head_sha,'status',rr.status,'decision',rr.decision) ORDER BY rr.created_at DESC,rr.id)
            FROM (SELECT id,head_sha,status,decision,created_at FROM review_runs WHERE tenant_id=$1 AND repository_id=$6 AND EXISTS(SELECT 1 FROM authorized) ORDER BY created_at DESC,id LIMIT 50) rr),'[]'::jsonb) AS reviews`,
            [
              tenantId,
              appNamespace,
              githubAppId,
              sessionHash,
              githubUserId,
              repositoryId,
              githubRepoId,
              fullName,
              REVIEW_ROLES,
            ],
          );
          return result.rows[0] ?? { allowed: false, reviews: [] };
        },
        signal,
      );
    },
    close: () =>
      (closing ??= database.close().catch(() => {
        throw unavailable();
      })),
  };
  return Object.freeze(store);
}
