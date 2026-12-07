import { createHash } from 'node:crypto';
import { EvidenceRecordSchema, FindingSchema, type EvidenceRecord, type Finding } from '@ctr/core';
import { canonicalManifest } from './agent-manifest-canonical.js';
import type { TenantQueries } from './tenant-database.js';

export interface NormalizedFindingBinding {
  readonly tenantId: string;
  readonly runId: string;
  readonly runAgentId: string;
  readonly agentManifestId: string;
  /** Key validated with the pinned manifest by a trusted catalog capability. */
  readonly agentKey: string;
  readonly headSha: string;
  readonly commitSnapshotId: string;
}
export interface NormalizedFindingObservation {
  readonly finding: Finding;
  readonly evidence: readonly { readonly record: EvidenceRecord; readonly observedAt: string }[];
}
export interface NormalizedFindingReceipt {
  readonly findingId: string;
  readonly persistedFindingId: string;
  readonly evidenceIds: readonly string[];
}
export class NormalizedFindingStoreError extends Error {
  constructor(readonly reason: 'invalid_input' | 'binding_mismatch' | 'conflict') {
    super(`Normalized finding ${reason}`);
    this.name = 'NormalizedFindingStoreError';
  }
}
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?![\s\S])/;
const SHA = /^[0-9a-f]{40}(?![\s\S])/;
// Reuse the bounded plain-JSON codec, not its manifest-specific checksum/domain.
function canonical(value: unknown): string {
  return canonicalManifest(value).canonical;
}
function float8Hex(value: number): string {
  const bytes = Buffer.alloc(8);
  bytes.writeDoubleBE(value);
  return bytes.toString('hex');
}
function uuid(parts: readonly string[]): string {
  const hash = createHash('sha256')
    .update(JSON.stringify(['ctr-normalized-findings/v1', ...parts]))
    .digest('hex');
  return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-8${hash.slice(13, 16)}-a${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
}
interface StoredFinding {
  id: string;
  matches: unknown;
  [key: string]: unknown;
}

/**
 * Entire run batch, inside a checked tenant transaction owned by the caller. The
 * caller must let any error abort that transaction, and commit its execution
 * receipt/terminal state there too. No authority rows or evidence are synthesized.
 */
export async function persistNormalizedFindings(
  queries: TenantQueries,
  providedBinding: NormalizedFindingBinding,
  providedObservations: readonly NormalizedFindingObservation[],
): Promise<readonly NormalizedFindingReceipt[]> {
  return normalizedFindings(queries, providedBinding, providedObservations, 'persist');
}

/** Verify a retained nonempty batch without recreating missing rows on replay. */
export async function verifyNormalizedFindings(
  queries: TenantQueries,
  providedBinding: NormalizedFindingBinding,
  providedObservations: readonly NormalizedFindingObservation[],
): Promise<readonly NormalizedFindingReceipt[]> {
  return normalizedFindings(queries, providedBinding, providedObservations, 'verify');
}

async function normalizedFindings(
  queries: TenantQueries,
  providedBinding: NormalizedFindingBinding,
  providedObservations: readonly NormalizedFindingObservation[],
  mode: 'persist' | 'verify',
): Promise<readonly NormalizedFindingReceipt[]> {
  let binding: NormalizedFindingBinding;
  let observations: NormalizedFindingObservation[];
  try {
    // Reject accessors, cycles, unsupported JSON and PostgreSQL-invalid text before
    // parsers can invoke getters or silently strip unknown values. Limit: 1 MiB.
    const detached = JSON.parse(
      canonical({ binding: providedBinding, observations: providedObservations }),
    ) as {
      binding: NormalizedFindingBinding;
      observations: NormalizedFindingObservation[];
    };
    binding = detached.binding;
    observations = detached.observations;
    if (
      Object.keys(binding).length !== 7 ||
      ![
        binding.tenantId,
        binding.runId,
        binding.runAgentId,
        binding.agentManifestId,
        binding.commitSnapshotId,
      ].every((v) => typeof v === 'string' && UUID.test(v)) ||
      typeof binding.headSha !== 'string' ||
      !SHA.test(binding.headSha) ||
      typeof binding.agentKey !== 'string' ||
      !binding.agentKey.trim() ||
      !Array.isArray(observations) ||
      observations.length < 1 ||
      observations.length > 1000
    )
      throw new Error('invalid');
    const fingerprints = new Set<string>();
    const ids = new Set<string>();
    for (const observation of observations) {
      if (Object.keys(observation).length !== 2) throw new Error('invalid');
      const finding = FindingSchema.parse(observation.finding);
      if (
        canonical(finding) !== canonical(observation.finding) ||
        finding.headSha !== binding.headSha ||
        finding.agentId !== binding.agentKey ||
        finding.status !== 'open' ||
        (finding.line !== undefined && finding.line > 2147483647) ||
        fingerprints.has(finding.fingerprint) ||
        ids.has(finding.id) ||
        !Array.isArray(observation.evidence) ||
        observation.evidence.length < 1 ||
        observation.evidence.length > 100
      )
        throw new Error('invalid');
      fingerprints.add(finding.fingerprint);
      ids.add(finding.id);
      for (const evidence of observation.evidence) {
        if (
          Object.keys(evidence).length !== 2 ||
          canonical(EvidenceRecordSchema.parse(evidence.record)) !== canonical(evidence.record) ||
          typeof evidence.observedAt !== 'string' ||
          evidence.observedAt.startsWith('0000-') ||
          !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(evidence.observedAt) ||
          new Date(evidence.observedAt).toISOString() !== evidence.observedAt
        )
          throw new Error('invalid');
      }
      if (!observation.evidence.some((e) => e.record.evidenceLevel === finding.evidenceLevel))
        throw new Error('invalid');
    }
  } catch {
    throw new NormalizedFindingStoreError('invalid_input');
  }
  // Receipts, identities and replay comparison follow caller input order; only the
  // set-based insert payloads are sorted, for a deterministic write order.
  const requestedPaths = [...new Set(observations.map((o) => o.finding.file))];
  // Return only which requested paths are full-text, non-removed snapshot entries,
  // never file contents. `filename` wins whenever present (Object.hasOwn), matching
  // snapshotChangedPaths; legacy `path` is used only when `filename` is absent.
  const authority = await queries.query<{ paths: unknown }>(
    `SELECT ARRAY(
       SELECT p FROM unnest($7::text[]) AS p
       WHERE EXISTS (
         SELECT 1 FROM jsonb_array_elements(
           CASE WHEN jsonb_typeof(s.files)='array' THEN s.files ELSE '[]'::jsonb END) AS e(file)
         WHERE jsonb_typeof(e.file)='object'
           AND e.file->'status' IS DISTINCT FROM '"removed"'::jsonb
           AND jsonb_typeof(e.file->'content')='string'
           AND CASE WHEN e.file ? 'filename' THEN e.file->'filename' ELSE e.file->'path' END
             = to_jsonb(p))) AS paths
     FROM review_runs r
     JOIN commit_snapshots s ON s.id=r.commit_snapshot_id AND s.tenant_id=r.tenant_id
     JOIN review_run_agents a ON a.review_run_id=r.id AND a.tenant_id=r.tenant_id
     WHERE r.tenant_id=$1 AND r.id=$2 AND r.head_sha=$3 AND s.id=$4
       AND a.id=$5 AND a.agent_manifest_id=$6
     FOR UPDATE OF r FOR SHARE OF s,a`,
    [
      binding.tenantId,
      binding.runId,
      binding.headSha,
      binding.commitSnapshotId,
      binding.runAgentId,
      binding.agentManifestId,
      requestedPaths,
    ],
  );
  const present = authority.rows[0]?.paths;
  if (
    authority.rows.length !== 1 ||
    !Array.isArray(present) ||
    requestedPaths.some((path) => !present.includes(path))
  )
    throw new NormalizedFindingStoreError('binding_mismatch');
  const expected = observations.map(({ finding, evidence }) => {
    const id = uuid([binding.tenantId, binding.runId, finding.fingerprint, finding.id]);
    return {
      id,
      confidence: finding.confidence,
      document: {
        review_run_agent_id: binding.runAgentId,
        agent_manifest_id: binding.agentManifestId,
        fingerprint: finding.fingerprint,
        title: finding.title,
        body: finding.body,
        severity: finding.severity,
        evidence_level: finding.evidenceLevel,
        // Exact IEEE-754 bytes, so replay never depends on extra_float_digits.
        confidence: float8Hex(finding.confidence),
        file_path: finding.file,
        line: finding.line ?? null,
        status: finding.status,
        head_sha: binding.headSha,
        evidence: evidence.map(({ record, observedAt }, index) => ({
          id: uuid([id, String(index)]),
          source: record.source,
          evidence_level: record.evidenceLevel,
          evidence_tier: record.tier,
          summary: record.summary,
          details: record.details,
          observed_at: observedAt.replace(/Z$/, '000Z'),
        })),
      },
      findingId: finding.id,
    };
  });
  try {
    for (const row of expected) canonical(row.document);
  } catch {
    throw new NormalizedFindingStoreError('invalid_input');
  }
  const replayDocuments = expected.map((row) => ({
    id: row.id,
    document: {
      ...row.document,
      evidence: [...row.document.evidence].sort((a, b) => (a.id < b.id ? -1 : 1)),
    },
  }));
  // Compare JSONB inside PostgreSQL. Decoding a stored document in Node first
  // would round arbitrary-precision JSONB numbers in evidence details, allowing
  // e.g. retained 0.100000000000000001 to replay as caller-supplied 0.1.
  const stored = await queries.query<StoredFinding>(
    `SELECT f.id, jsonb_build_object(
       'review_run_agent_id',f.review_run_agent_id,'agent_manifest_id',f.agent_manifest_id,
       'fingerprint',f.fingerprint,'title',f.title,'body',f.body,'severity',f.severity,
       'evidence_level',f.evidence_level,'confidence',encode(float8send(f.confidence),'hex'),
       'file_path',f.file_path,'line',f.line,'status',f.status,'head_sha',f.head_sha,
       'evidence',COALESCE((SELECT jsonb_agg(jsonb_build_object(
         'id',e.id,'source',e.source,'evidence_level',e.evidence_level,'evidence_tier',e.evidence_tier,
         'summary',e.summary,'details',e.details,
         'observed_at',to_char(e.observed_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"')) ORDER BY e.id)
         FROM finding_evidence e WHERE e.tenant_id=f.tenant_id AND e.finding_id=f.id),'[]'::jsonb)
       ) = requested.document AS matches FROM findings f
       LEFT JOIN jsonb_to_recordset($3::jsonb) AS requested(id uuid, document jsonb)
         ON requested.id=f.id
       WHERE f.tenant_id=$1 AND f.review_run_id=$2`,
    [binding.tenantId, binding.runId, JSON.stringify(replayDocuments)],
  );
  if (stored.rows.length) {
    // Replay is a read-only comparison and stays valid after the run is sealed.
    const byId = new Map(stored.rows.map((row) => [row.id, row.matches]));
    if (stored.rows.length !== expected.length || expected.some((row) => byId.get(row.id) !== true))
      throw new NormalizedFindingStoreError('conflict');
  } else {
    if (mode === 'verify') throw new NormalizedFindingStoreError('conflict');
    // A fresh statement after the locks above: the run row lock conflicts with the
    // receipt's foreign-key lock and the run-agent row is share-locked, so neither a
    // seal nor a status change can commit between this check and the inserts.
    const open = await queries.query<{ status: unknown; sealed: unknown }>(
      `SELECT a.status, EXISTS (
         SELECT 1 FROM review_execution_evidence x WHERE x.tenant_id=$1 AND x.review_run_id=$2
       ) AS sealed
       FROM review_run_agents a WHERE a.tenant_id=$1 AND a.review_run_id=$2 AND a.id=$3`,
      [binding.tenantId, binding.runId, binding.runAgentId],
    );
    if (
      open.rows.length !== 1 ||
      open.rows[0]?.status !== 'running' ||
      open.rows[0]?.sealed !== false
    )
      throw new NormalizedFindingStoreError('conflict');
    // One set-based statement per table keeps the maximum batch within the checked
    // transaction deadline. Column types come from the record definitions, and each
    // inserted row still fires every FK, CHECK, RLS and (deferred) trigger.
    const ordered = [...expected].sort((a, b) =>
      a.document.fingerprint < b.document.fingerprint ? -1 : 1,
    );
    await queries.query(
      `INSERT INTO findings(id,tenant_id,review_run_id,review_run_agent_id,agent_manifest_id,
         fingerprint,title,body,severity,evidence_level,confidence,file_path,line,status,head_sha)
       SELECT r.id,$2,$3,$4,$5,r.fingerprint,r.title,r.body,r.severity,r.evidence_level,
         r.confidence,r.file_path,r.line,r.status,$6
       FROM jsonb_to_recordset($1::jsonb) AS r(id uuid, fingerprint text, title text, body text,
         severity text, evidence_level text, confidence double precision, file_path text,
         line integer, status text)`,
      [
        JSON.stringify(
          ordered.map(({ id, confidence, document: f }) => ({
            id,
            fingerprint: f.fingerprint,
            title: f.title,
            body: f.body,
            severity: f.severity,
            evidence_level: f.evidence_level,
            confidence,
            file_path: f.file_path,
            line: f.line,
            status: f.status,
          })),
        ),
        binding.tenantId,
        binding.runId,
        binding.runAgentId,
        binding.agentManifestId,
        binding.headSha,
      ],
    );
    await queries.query(
      `INSERT INTO finding_evidence(id,tenant_id,finding_id,source,evidence_level,evidence_tier,
         summary,details,observed_at)
       SELECT e.id,$2,e.finding_id,e.source,e.evidence_level,e.evidence_tier,e.summary,e.details,
         e.observed_at
       FROM jsonb_to_recordset($1::jsonb) AS e(id uuid, finding_id uuid, source text,
         evidence_level text, evidence_tier smallint, summary text, details jsonb,
         observed_at timestamptz)`,
      [
        JSON.stringify(
          ordered.flatMap(({ id, document }) =>
            document.evidence.map((e) => ({ ...e, finding_id: id })),
          ),
        ),
        binding.tenantId,
      ],
    );
  }
  return Object.freeze(
    expected.map((row) =>
      Object.freeze({
        findingId: row.findingId,
        persistedFindingId: row.id,
        evidenceIds: Object.freeze(row.document.evidence.map((e) => e.id)),
      }),
    ),
  );
}
