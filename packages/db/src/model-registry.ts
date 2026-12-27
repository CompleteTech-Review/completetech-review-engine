import { createHash } from 'node:crypto';
import type {
  TenantDatabase,
  TenantQueries,
  TrackTransactionCompletion,
} from './tenant-database.js';

export type RegistryProviderId = 'mock' | 'openai' | 'anthropic';
export interface RegistryConnectionInput {
  readonly id: string;
  readonly version: number;
  readonly providerId: RegistryProviderId;
  readonly endpointOrigin: string;
  readonly vaultReference: string;
}
export interface RegistryModelInput {
  readonly id: string;
  readonly version: number;
  readonly connectionId: string;
  readonly connectionVersion: number;
  readonly modelAlias: string;
  readonly capabilities: { readonly streaming: boolean; readonly structuredOutput: boolean };
  readonly contextWindow: number;
  readonly maxOutputTokens: number;
  readonly promptCompatibility: 'ctr-review/v1' | 'plain-text/v1';
}
export interface RegistryConnectionRecord extends RegistryConnectionInput {
  readonly providerFingerprint: string;
  readonly enabled: boolean;
  readonly revoked: boolean;
}
export interface RegistryModelRecord extends RegistryModelInput {
  readonly enabled: boolean;
  readonly health: {
    readonly status: 'unknown' | 'healthy' | 'unhealthy';
    readonly checkedAt: string | null;
    readonly validUntil: string | null;
  };
}
export interface RegistryModelReference {
  readonly modelId: string;
  readonly modelVersion: number;
}
export interface RegistryVersionState {
  readonly id: string;
  readonly version: number;
  readonly enabled: boolean;
}
export interface RegistryHealthInput extends RegistryModelReference {
  readonly status: 'healthy' | 'unhealthy';
  readonly checkedAt: string;
  readonly validUntil: string;
}
/** Only the fixed bounded profile is recorded; transport and terms are not attested. */
export interface RegistryProbeInput extends RegistryModelReference {
  readonly id: string;
  readonly checkedAt: string;
  readonly outcome: 'passed' | 'failed';
  readonly usage: { readonly inputTokens: number; readonly outputTokens: number } | null;
}
export interface RegistryProbeReceipt extends RegistryProbeInput {
  readonly profile: 'ctr-provider-text-json/v1';
  readonly evidence: 'adapter-invocation';
  readonly transportProvenance: 'unattested';
  /** A failed run does not assert which checks completed. */
  readonly checks: readonly string[];
  readonly unsupported: readonly ['tool_calls'];
  readonly notExercised: readonly [
    'live_error_conditions',
    'cache_hit',
    'terms_eligibility',
    'retention',
  ];
}
/** Persisted owner evidence; its presence is not a synthetic or human approval claim. */
export interface RegistryActivationReview {
  readonly id: string;
  readonly tenantId: string;
  readonly connectionId: string;
  readonly connectionVersion: number;
  readonly providerFingerprint: string;
  readonly contractVersion: string;
  readonly contractSha256: string;
  readonly documentUrl: string;
  readonly reviewedBy: string;
  readonly reviewedAt: string;
  readonly expiresAt: string;
  readonly decision: 'approved' | 'rejected';
  readonly revokedAt: string | null;
}
export interface RegistrySelection {
  readonly connection: RegistryConnectionRecord;
  readonly model: RegistryModelRecord;
  readonly activationReview: RegistryActivationReview | null;
}
export type RegistryStoreErrorReason =
  'invalid_input' | 'conflict' | 'not_found' | 'revoked' | 'unavailable';
export class RegistryStoreError extends Error {
  constructor(readonly reason: RegistryStoreErrorReason) {
    super(`Model registry ${reason}`);
    this.name = 'RegistryStoreError';
  }
}
export interface ModelRegistryStore {
  registerConnection(
    tenantId: string,
    input: RegistryConnectionInput,
    signal?: AbortSignal,
  ): Promise<RegistryConnectionRecord>;
  registerModel(
    tenantId: string,
    input: RegistryModelInput,
    signal?: AbortSignal,
  ): Promise<RegistryModelRecord>;
  getSelection(
    tenantId: string,
    reference: RegistryModelReference,
    signal?: AbortSignal,
    trackCompletion?: TrackTransactionCompletion,
  ): Promise<RegistrySelection | undefined>;
  setConnectionEnabled(
    tenantId: string,
    input: RegistryVersionState,
    signal?: AbortSignal,
  ): Promise<void>;
  revokeConnection(
    tenantId: string,
    reference: { readonly id: string; readonly version: number },
    signal?: AbortSignal,
  ): Promise<void>;
  setModelEnabled(
    tenantId: string,
    input: RegistryVersionState,
    signal?: AbortSignal,
  ): Promise<void>;
  recordHealth(tenantId: string, input: RegistryHealthInput, signal?: AbortSignal): Promise<void>;
  /** Atomically record a probe and its corresponding short-lived health observation. */
  recordProbe(
    tenantId: string,
    input: RegistryProbeInput,
    signal?: AbortSignal,
    trackCompletion?: TrackTransactionCompletion,
  ): Promise<void>;
  listProbes(
    tenantId: string,
    reference: RegistryModelReference,
    signal?: AbortSignal,
  ): Promise<RegistryProbeReceipt[]>;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const ENDPOINTS: Readonly<Record<RegistryProviderId, string>> = Object.freeze({
  mock: 'mock://local',
  openai: 'https://api.openai.com',
  anthropic: 'https://api.anthropic.com',
});
const integer = (value: unknown, maximum = 2_147_483_647): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value <= maximum;
const uuid = (value: unknown): value is string => typeof value === 'string' && UUID.test(value);
function object(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    Object.keys(value).length === keys.length &&
    Object.keys(value).every((key) => keys.includes(key))
  );
}
function invalid(): never {
  throw new RegistryStoreError('invalid_input');
}

/** Fixed vendor identity, never an endpoint, account, model alias or claimed independent vote. */
export function registryProviderFingerprint(providerId: RegistryProviderId): string {
  if (!Object.hasOwn(ENDPOINTS, providerId)) invalid();
  return `sha256:${createHash('sha256').update(`ctr-independent-provider/v1:${providerId}`).digest('hex')}`;
}
function connectionInput(input: RegistryConnectionInput): RegistryConnectionInput {
  if (
    !object(input, ['id', 'version', 'providerId', 'endpointOrigin', 'vaultReference']) ||
    !uuid(input.id) ||
    !integer(input.version) ||
    typeof input.providerId !== 'string' ||
    !Object.hasOwn(ENDPOINTS, input.providerId) ||
    input.endpointOrigin !== ENDPOINTS[input.providerId as RegistryProviderId] ||
    typeof input.vaultReference !== 'string' ||
    !/^vault:\/\/[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/.test(input.vaultReference)
  )
    invalid();
  return Object.freeze({ ...input });
}
function modelInput(input: RegistryModelInput): RegistryModelInput {
  if (
    !object(input, [
      'id',
      'version',
      'connectionId',
      'connectionVersion',
      'modelAlias',
      'capabilities',
      'contextWindow',
      'maxOutputTokens',
      'promptCompatibility',
    ]) ||
    !uuid(input.id) ||
    !integer(input.version) ||
    !uuid(input.connectionId) ||
    !integer(input.connectionVersion) ||
    typeof input.modelAlias !== 'string' ||
    !input.modelAlias ||
    input.modelAlias.length > 200 ||
    input.modelAlias !== input.modelAlias.trim() ||
    Array.from(input.modelAlias).some((character) => {
      const code = character.codePointAt(0)!;
      return code < 32 || (code >= 127 && code <= 159);
    }) ||
    !object(input.capabilities, ['streaming', 'structuredOutput']) ||
    typeof input.capabilities.streaming !== 'boolean' ||
    typeof input.capabilities.structuredOutput !== 'boolean' ||
    !integer(input.contextWindow, 10_000_000) ||
    !integer(input.maxOutputTokens, 1_000_000) ||
    input.maxOutputTokens > input.contextWindow ||
    !['ctr-review/v1', 'plain-text/v1'].includes(input.promptCompatibility)
  )
    invalid();
  return Object.freeze({ ...input, capabilities: Object.freeze({ ...input.capabilities }) });
}
function reference(input: RegistryModelReference): RegistryModelReference {
  if (
    !object(input, ['modelId', 'modelVersion']) ||
    !uuid(input.modelId) ||
    !integer(input.modelVersion)
  )
    invalid();
  return { ...input };
}
function versionState(input: RegistryVersionState): RegistryVersionState {
  if (
    !object(input, ['id', 'version', 'enabled']) ||
    !uuid(input.id) ||
    !integer(input.version) ||
    typeof input.enabled !== 'boolean'
  )
    invalid();
  return { ...input };
}
function canonicalTime(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) && new Date(parsed).toISOString() === value;
}
function healthInput(input: RegistryHealthInput): RegistryHealthInput {
  if (
    !object(input, ['modelId', 'modelVersion', 'status', 'checkedAt', 'validUntil']) ||
    !uuid(input.modelId) ||
    !integer(input.modelVersion) ||
    !['healthy', 'unhealthy'].includes(input.status) ||
    !canonicalTime(input.checkedAt) ||
    !canonicalTime(input.validUntil)
  )
    invalid();
  const checked = Date.parse(input.checkedAt);
  const until = Date.parse(input.validUntil);
  if (until <= checked || until > checked + 300_000 || checked > Date.now() + 5_000) invalid();
  return { ...input };
}

function probeInput(input: RegistryProbeInput): RegistryProbeInput {
  if (
    !object(input, ['id', 'modelId', 'modelVersion', 'checkedAt', 'outcome', 'usage']) ||
    !uuid(input.id) ||
    !uuid(input.modelId) ||
    !integer(input.modelVersion) ||
    !canonicalTime(input.checkedAt) ||
    Date.parse(input.checkedAt) > Date.now() + 5000 ||
    (input.outcome !== 'passed' && input.outcome !== 'failed')
  )
    invalid();
  if (input.outcome === 'failed') {
    if (input.usage !== null) invalid();
  } else if (
    !object(input.usage, ['inputTokens', 'outputTokens']) ||
    !Number.isSafeInteger(input.usage.inputTokens) ||
    input.usage.inputTokens < 0 ||
    !Number.isSafeInteger(input.usage.outputTokens) ||
    input.usage.outputTokens < 0 ||
    input.usage.outputTokens > 128
  )
    invalid();
  return { ...input, usage: input.usage === null ? null : { ...input.usage } };
}

type ConnectionRow = {
  id: string;
  version: number;
  provider_id: RegistryProviderId;
  endpoint_origin: string;
  vault_reference: string;
  provider_fingerprint: string;
  enabled: boolean;
  revoked: boolean;
};
type ModelRow = {
  id: string;
  version: number;
  connection_id: string;
  connection_version: number;
  model_alias: string;
  streaming: boolean;
  structured_output: boolean;
  context_window: number;
  max_output_tokens: number;
  prompt_compatibility: RegistryModelInput['promptCompatibility'];
  enabled: boolean;
  health_status: RegistryModelRecord['health']['status'];
  checked_at: Date | null;
  valid_until: Date | null;
};
type ActivationReviewRow = {
  id: string;
  tenant_id: string;
  connection_id: string;
  connection_version: number;
  provider_fingerprint: string;
  contract_version: string;
  contract_sha256: string;
  document_url: string;
  reviewed_by: string;
  reviewed_at: string;
  expires_at: string;
  decision: 'approved' | 'rejected';
  revoked_at: string | null;
};
function activationRecord(row: ActivationReviewRow): RegistryActivationReview {
  return Object.freeze({
    id: row.id,
    tenantId: row.tenant_id,
    connectionId: row.connection_id,
    connectionVersion: row.connection_version,
    providerFingerprint: row.provider_fingerprint,
    contractVersion: row.contract_version,
    contractSha256: row.contract_sha256,
    documentUrl: row.document_url,
    reviewedBy: row.reviewed_by,
    reviewedAt: new Date(row.reviewed_at).toISOString(),
    expiresAt: new Date(row.expires_at).toISOString(),
    decision: row.decision,
    revokedAt: row.revoked_at === null ? null : new Date(row.revoked_at).toISOString(),
  });
}
const connectionColumns = `c.id,c.version,c.provider_id,c.endpoint_origin,c.vault_reference,c.provider_fingerprint,s.enabled,s.revoked`;
const modelColumns = `m.id,m.version,m.connection_id,m.connection_version,m.model_alias,m.streaming,m.structured_output,
 m.context_window,m.max_output_tokens,m.prompt_compatibility,s.enabled,s.health_status,s.checked_at,s.valid_until`;
function connectionRecord(row: ConnectionRow): RegistryConnectionRecord {
  return Object.freeze({
    id: row.id,
    version: row.version,
    providerId: row.provider_id,
    endpointOrigin: row.endpoint_origin,
    vaultReference: row.vault_reference,
    providerFingerprint: row.provider_fingerprint,
    enabled: row.enabled,
    revoked: row.revoked,
  });
}
function modelRecord(row: ModelRow): RegistryModelRecord {
  return Object.freeze({
    id: row.id,
    version: row.version,
    connectionId: row.connection_id,
    connectionVersion: row.connection_version,
    modelAlias: row.model_alias,
    capabilities: Object.freeze({
      streaming: row.streaming,
      structuredOutput: row.structured_output,
    }),
    contextWindow: row.context_window,
    maxOutputTokens: row.max_output_tokens,
    promptCompatibility: row.prompt_compatibility,
    enabled: row.enabled,
    health: Object.freeze({
      status: row.health_status,
      checkedAt: row.checked_at?.toISOString() ?? null,
      validUntil: row.valid_until?.toISOString() ?? null,
    }),
  });
}
async function readConnection(
  q: TenantQueries,
  tenantId: string,
  id: string,
  version: number,
): Promise<RegistryConnectionRecord | undefined> {
  const result = await q.query<ConnectionRow>(
    `SELECT ${connectionColumns} FROM provider_connection_versions c
    JOIN provider_connection_states s USING (tenant_id,id,version) WHERE c.tenant_id=$1 AND c.id=$2 AND c.version=$3`,
    [tenantId, id, version],
  );
  return result.rows[0] ? connectionRecord(result.rows[0]) : undefined;
}
async function readModel(
  q: TenantQueries,
  tenantId: string,
  id: string,
  version: number,
): Promise<RegistryModelRecord | undefined> {
  const result = await q.query<ModelRow>(
    `SELECT ${modelColumns} FROM model_registry_versions m
    JOIN model_registry_states s USING (tenant_id,id,version) WHERE m.tenant_id=$1 AND m.id=$2 AND m.version=$3`,
    [tenantId, id, version],
  );
  return result.rows[0] ? modelRecord(result.rows[0]) : undefined;
}
function sameConnection(a: RegistryConnectionRecord, b: RegistryConnectionInput): boolean {
  return (
    a.id === b.id &&
    a.version === b.version &&
    a.providerId === b.providerId &&
    a.endpointOrigin === b.endpointOrigin &&
    a.vaultReference === b.vaultReference
  );
}
function sameModel(a: RegistryModelRecord, b: RegistryModelInput): boolean {
  return (
    a.id === b.id &&
    a.version === b.version &&
    a.connectionId === b.connectionId &&
    a.connectionVersion === b.connectionVersion &&
    a.modelAlias === b.modelAlias &&
    a.capabilities.streaming === b.capabilities.streaming &&
    a.capabilities.structuredOutput === b.capabilities.structuredOutput &&
    a.contextWindow === b.contextWindow &&
    a.maxOutputTokens === b.maxOutputTokens &&
    a.promptCompatibility === b.promptCompatibility
  );
}

/**
 * Server/operator callers supply verified tenant attribution. Administrative methods
 * require separately provisioned credentials; no public authorization is inferred here.
 * Only checked transactions are used and raw SQL/credential errors are discarded.
 */
export function createModelRegistryStore(database: TenantDatabase): ModelRegistryStore {
  const transaction = async <T>(
    tenantId: string,
    use: (q: TenantQueries) => Promise<T>,
    signal?: AbortSignal,
    ...tracking: [trackCompletion?: TrackTransactionCompletion]
  ): Promise<T> => {
    if (!uuid(tenantId)) invalid();
    let disposition: RegistryStoreError | undefined;
    try {
      return await database.transaction(
        tenantId,
        async (q) => {
          try {
            return await use(q);
          } catch (error) {
            // The checked factory intentionally redacts callback exceptions. Preserve
            // only our bounded business disposition, while still throwing to force
            // rollback of tentative writes. Never preserve raw database diagnostics.
            if (
              error instanceof RegistryStoreError &&
              ['conflict', 'not_found', 'revoked'].includes(error.reason)
            ) {
              disposition = new RegistryStoreError(error.reason);
            }
            throw error;
          }
        },
        signal,
        ...tracking,
      );
    } catch {
      if (disposition) throw disposition;
      throw new RegistryStoreError('unavailable');
    }
  };
  return Object.freeze({
    async registerConnection(
      tenantId: string,
      value: RegistryConnectionInput,
      signal?: AbortSignal,
    ) {
      const input = connectionInput(value);
      return transaction(
        tenantId,
        async (q) => {
          // Both the primary key and its fingerprint identity extension can
          // arbitrate equal speculative inserts. Read back and compare the full
          // immutable payload after either conflict; never overwrite a version.
          await q.query(
            `INSERT INTO provider_connection_versions
          (tenant_id,id,version,provider_id,endpoint_origin,vault_reference) VALUES ($1,$2,$3,$4,$5,$6)
          ON CONFLICT DO NOTHING`,
            [
              tenantId,
              input.id,
              input.version,
              input.providerId,
              input.endpointOrigin,
              input.vaultReference,
            ],
          );
          await q.query(
            `INSERT INTO provider_connection_states (tenant_id,id,version) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`,
            [tenantId, input.id, input.version],
          );
          const record = await readConnection(q, tenantId, input.id, input.version);
          if (!record || !sameConnection(record, input)) throw new RegistryStoreError('conflict');
          return record;
        },
        signal,
      );
    },
    async registerModel(tenantId: string, value: RegistryModelInput, signal?: AbortSignal) {
      const input = modelInput(value);
      return transaction(
        tenantId,
        async (q) => {
          const connection = await readConnection(
            q,
            tenantId,
            input.connectionId,
            input.connectionVersion,
          );
          if (!connection) throw new RegistryStoreError('not_found');
          if (connection.revoked) throw new RegistryStoreError('revoked');
          await q.query(
            `INSERT INTO model_registry_versions
          (tenant_id,id,version,connection_id,connection_version,model_alias,streaming,structured_output,context_window,max_output_tokens,prompt_compatibility)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) ON CONFLICT (tenant_id,id,version) DO NOTHING`,
            [
              tenantId,
              input.id,
              input.version,
              input.connectionId,
              input.connectionVersion,
              input.modelAlias,
              input.capabilities.streaming,
              input.capabilities.structuredOutput,
              input.contextWindow,
              input.maxOutputTokens,
              input.promptCompatibility,
            ],
          );
          await q.query(
            `INSERT INTO model_registry_states (tenant_id,id,version) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`,
            [tenantId, input.id, input.version],
          );
          const record = await readModel(q, tenantId, input.id, input.version);
          if (!record || !sameModel(record, input)) throw new RegistryStoreError('conflict');
          return record;
        },
        signal,
      );
    },
    async getSelection(
      tenantId: string,
      value: RegistryModelReference,
      signal?: AbortSignal,
      ...tracking: [trackCompletion?: TrackTransactionCompletion]
    ) {
      const ref = reference(value);
      return transaction(
        tenantId,
        async (q) => {
          // A single statement gives both definitions and mutable state one MVCC snapshot.
          const result = await q.query<{
            connection: ConnectionRow;
            activation_review: ActivationReviewRow | null;
            model: Omit<ModelRow, 'checked_at' | 'valid_until'> & {
              checked_at: string | null;
              valid_until: string | null;
            };
          }>(
            `SELECT
          json_build_object('id',c.id,'version',c.version,'provider_id',c.provider_id,'endpoint_origin',c.endpoint_origin,
            'vault_reference',c.vault_reference,'provider_fingerprint',c.provider_fingerprint,'enabled',cs.enabled,'revoked',cs.revoked) AS connection,
          json_build_object('id',m.id,'version',m.version,'connection_id',m.connection_id,'connection_version',m.connection_version,
            'model_alias',m.model_alias,'streaming',m.streaming,'structured_output',m.structured_output,'context_window',m.context_window,
            'max_output_tokens',m.max_output_tokens,'prompt_compatibility',m.prompt_compatibility,'enabled',ms.enabled,
            'health_status',ms.health_status,'checked_at',ms.checked_at,'valid_until',ms.valid_until) AS model, ar.activation_review
          FROM model_registry_versions m JOIN model_registry_states ms USING (tenant_id,id,version)
          JOIN provider_connection_versions c ON c.tenant_id=m.tenant_id AND c.id=m.connection_id AND c.version=m.connection_version
          JOIN provider_connection_states cs ON cs.tenant_id=c.tenant_id AND cs.id=c.id AND cs.version=c.version
          LEFT JOIN LATERAL (
            SELECT json_build_object('id',r.id,'tenant_id',r.tenant_id,'connection_id',r.connection_id,'connection_version',r.connection_version,
              'provider_fingerprint',r.provider_fingerprint,'contract_version',r.contract_version,'contract_sha256',r.contract_sha256,
              'document_url',r.document_url,'reviewed_by',r.reviewed_by,'reviewed_at',r.reviewed_at,'expires_at',r.expires_at,
              'decision',r.decision,'revoked_at',r.revoked_at) AS activation_review
            FROM provider_activation_reviews r WHERE r.tenant_id=c.tenant_id AND r.connection_id=c.id AND r.connection_version=c.version
            ORDER BY r.reviewed_at DESC,(r.decision <> 'approved' OR r.revoked_at IS NOT NULL) DESC,r.id DESC LIMIT 1
          ) ar ON true
          WHERE m.tenant_id=$1 AND m.id=$2 AND m.version=$3`,
            [tenantId, ref.modelId, ref.modelVersion],
          );
          const row = result.rows[0];
          if (!row) return undefined;
          // JSON timestamps bypass pg's timestamptz parser.
          return Object.freeze({
            connection: connectionRecord(row.connection),
            activationReview:
              row.activation_review === null ? null : activationRecord(row.activation_review),
            model: modelRecord({
              ...row.model,
              checked_at: row.model.checked_at === null ? null : new Date(row.model.checked_at),
              valid_until: row.model.valid_until === null ? null : new Date(row.model.valid_until),
            }),
          });
        },
        signal,
        ...tracking,
      );
    },
    async setConnectionEnabled(
      tenantId: string,
      value: RegistryVersionState,
      signal?: AbortSignal,
    ) {
      const input = versionState(value);
      return transaction(
        tenantId,
        async (q) => {
          const result = await q.query<{ revoked: boolean }>(
            `SELECT revoked FROM provider_connection_states WHERE tenant_id=$1 AND id=$2 AND version=$3 FOR UPDATE`,
            [tenantId, input.id, input.version],
          );
          if (!result.rows[0]) throw new RegistryStoreError('not_found');
          if (input.enabled && result.rows[0].revoked) throw new RegistryStoreError('revoked');
          await q.query(
            `UPDATE provider_connection_states SET enabled=$4 WHERE tenant_id=$1 AND id=$2 AND version=$3`,
            [tenantId, input.id, input.version, input.enabled],
          );
        },
        signal,
      );
    },
    async revokeConnection(
      tenantId: string,
      value: { readonly id: string; readonly version: number },
      signal?: AbortSignal,
    ) {
      if (!object(value, ['id', 'version']) || !uuid(value.id) || !integer(value.version))
        invalid();
      const input = { ...value };
      return transaction(
        tenantId,
        async (q) => {
          const result = await q.query(
            `UPDATE provider_connection_states SET enabled=false,revoked=true WHERE tenant_id=$1 AND id=$2 AND version=$3`,
            [tenantId, input.id, input.version],
          );
          if (result.rowCount !== 1) throw new RegistryStoreError('not_found');
        },
        signal,
      );
    },
    async setModelEnabled(tenantId: string, value: RegistryVersionState, signal?: AbortSignal) {
      const input = versionState(value);
      return transaction(
        tenantId,
        async (q) => {
          const result = await q.query(
            `UPDATE model_registry_states SET enabled=$4 WHERE tenant_id=$1 AND id=$2 AND version=$3`,
            [tenantId, input.id, input.version, input.enabled],
          );
          if (result.rowCount !== 1) throw new RegistryStoreError('not_found');
        },
        signal,
      );
    },
    async recordProbe(
      tenantId: string,
      value: RegistryProbeInput,
      signal?: AbortSignal,
      ...tracking: [trackCompletion?: TrackTransactionCompletion]
    ) {
      const input = probeInput(value);
      const validUntil = new Date(Date.parse(input.checkedAt) + 300_000).toISOString();
      return transaction(
        tenantId,
        async (q) => {
          const state = await q.query(
            `SELECT 1 FROM model_registry_states WHERE tenant_id=$1 AND id=$2 AND version=$3 FOR UPDATE`,
            [tenantId, input.modelId, input.modelVersion],
          );
          if (state.rowCount !== 1) throw new RegistryStoreError('conflict');
          await q.query(
            `UPDATE model_registry_states SET health_status=$4,checked_at=$5,valid_until=$6
           WHERE tenant_id=$1 AND id=$2 AND version=$3 AND (checked_at IS NULL OR checked_at < $5::timestamptz OR
             (checked_at = $5::timestamptz AND NOT (health_status = 'unhealthy' AND $4 = 'healthy')))`,
            [
              tenantId,
              input.modelId,
              input.modelVersion,
              input.outcome === 'passed' ? 'healthy' : 'unhealthy',
              input.checkedAt,
              validUntil,
            ],
          );
          const inserted = await q.query(
            `INSERT INTO model_probe_receipts (tenant_id,id,model_id,model_version,checked_at,outcome,profile,evidence,transport_provenance,input_tokens,output_tokens)
           VALUES ($1,$2,$3,$4,$5,$6,'ctr-provider-text-json/v1','adapter-invocation','unattested',$7,$8) ON CONFLICT DO NOTHING`,
            [
              tenantId,
              input.id,
              input.modelId,
              input.modelVersion,
              input.checkedAt,
              input.outcome,
              input.usage?.inputTokens ?? null,
              input.usage?.outputTokens ?? null,
            ],
          );
          if (inserted.rowCount !== 1) throw new RegistryStoreError('conflict');
        },
        signal,
        ...tracking,
      );
    },
    async listProbes(tenantId: string, reference: RegistryModelReference, signal?: AbortSignal) {
      if (
        !object(reference, ['modelId', 'modelVersion']) ||
        !uuid(reference.modelId) ||
        !integer(reference.modelVersion)
      )
        invalid();
      return transaction(
        tenantId,
        async (q) => {
          const result = await q.query<{
            id: string;
            checked_at: Date;
            outcome: 'passed' | 'failed';
            input_tokens: string | null;
            output_tokens: string | null;
          }>(
            `SELECT id,checked_at,outcome,input_tokens,output_tokens FROM model_probe_receipts
           WHERE tenant_id=$1 AND model_id=$2 AND model_version=$3 ORDER BY checked_at DESC,id DESC LIMIT 100`,
            [tenantId, reference.modelId, reference.modelVersion],
          );
          return result.rows.map((row): RegistryProbeReceipt => ({
            ...reference,
            id: row.id,
            checkedAt: row.checked_at.toISOString(),
            outcome: row.outcome,
            profile: 'ctr-provider-text-json/v1',
            evidence: 'adapter-invocation',
            transportProvenance: 'unattested',
            checks:
              row.outcome === 'passed'
                ? [
                    'invalid_request_rejection',
                    'pre_cancel_rejection',
                    'structured_invoke',
                    'stream_completion',
                  ]
                : [],
            unsupported: ['tool_calls'],
            notExercised: ['live_error_conditions', 'cache_hit', 'terms_eligibility', 'retention'],
            usage:
              row.outcome === 'failed'
                ? null
                : {
                    inputTokens: Number(row.input_tokens),
                    outputTokens: Number(row.output_tokens),
                  },
          }));
        },
        signal,
      );
    },
    async recordHealth(tenantId: string, value: RegistryHealthInput, signal?: AbortSignal) {
      const input = healthInput(value);
      return transaction(
        tenantId,
        async (q) => {
          const record = await readModel(q, tenantId, input.modelId, input.modelVersion);
          if (!record) throw new RegistryStoreError('not_found');
          const result = await q.query(
            `UPDATE model_registry_states SET health_status=$4,checked_at=$5,valid_until=$6
          WHERE tenant_id=$1 AND id=$2 AND version=$3 AND (checked_at IS NULL OR checked_at < $5::timestamptz OR
            (checked_at = $5::timestamptz AND NOT (health_status = 'unhealthy' AND $4 = 'healthy'))) `,
            [
              tenantId,
              input.modelId,
              input.modelVersion,
              input.status,
              input.checkedAt,
              input.validUntil,
            ],
          );
          if (result.rowCount !== 1) throw new RegistryStoreError('conflict');
        },
        signal,
      );
    },
  });
}
