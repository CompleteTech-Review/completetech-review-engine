import { createHash } from 'node:crypto';
import { lstatSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { scoreDiffRisk, selectReviewFiles, type ReviewFileSelection } from '@ctr/core';
import { assertLocalFixtureDatabase } from './fixtures/load-args.js';
import { openTenantDatabase, type TenantDatabase, type TenantQueries } from './tenant-database.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SHA = /^[0-9a-f]{40}$/;
const DIGEST = /^[0-9a-f]{64}$/;
const MAX_BYTES = 8 * 1024 * 1024;
export interface FileAnalysisKey {
  readonly tenantId: string;
  readonly runId: string;
  readonly snapshotId: string;
  readonly headSha: string;
  readonly inputDigest: string;
}
export interface FileAnalysisRecord {
  readonly baseSha: string;
  readonly snapshotHash: string;
  readonly attributesHash: string;
  readonly gitVersion: string;
  readonly policyDigest: string;
  readonly selection: ReviewFileSelection;
  readonly risk: ReturnType<typeof scoreDiffRisk>;
}
export interface FileAnalysisStore {
  read(key: FileAnalysisKey, signal?: AbortSignal): Promise<FileAnalysisRecord | null>;
  record(
    key: FileAnalysisKey,
    record: FileAnalysisRecord,
    signal?: AbortSignal,
  ): Promise<FileAnalysisRecord>;
}
export class FileAnalysisStoreError extends Error {
  constructor(readonly reason: 'invalid_input' | 'conflict') {
    super(`File analysis ${reason}`);
    this.name = 'FileAnalysisStoreError';
  }
}

type FixtureTarget = Readonly<{ connectionString: string; schema: string }>;
const fixtureTargets = new WeakMap<TenantDatabase, FixtureTarget>();

// Only the disposable PostgreSQL supervisor's socket layout and generated
// schema are supported. Never infer fixture ownership from a loopback URL.
function checkFixtureTarget({ connectionString, schema }: FixtureTarget): void {
  try {
    if (process.env['CTR_FIXTURE_TESTS'] !== '1' && process.env['DB_TESTS_REQUIRED'] !== '1')
      throw new Error();
    if (
      typeof connectionString !== 'string' ||
      typeof schema !== 'string' ||
      !/^ctr_fixture_[a-f0-9]{32}$/.test(schema)
    )
      throw new Error();
    assertLocalFixtureDatabase(connectionString, process.env);
    const url = new URL(connectionString);
    const socket = url.searchParams.get('host');
    if (
      !socket ||
      url.hostname !== 'localhost' ||
      url.pathname !== '/postgres' ||
      url.searchParams.size !== 2 ||
      url.searchParams.get('port') !== '5432' ||
      !['snapshot_admission_service', 'file_analysis_fixture'].includes(url.username)
    )
      throw new Error();
    const root = dirname(socket);
    if (
      socket !== join(tmpdir(), basename(root), 'socket') ||
      !/^ctrpg-[A-Za-z0-9]+$/.test(basename(root)) ||
      !lstatSync(root).isDirectory() ||
      !lstatSync(socket).isDirectory() ||
      !lstatSync(join(socket, '.s.PGSQL.5432')).isSocket()
    )
      throw new Error();
  } catch {
    // Neither credentials nor platform-specific filesystem errors can escape.
    throw new FileAnalysisStoreError('invalid_input');
  }
}

/** Create and bind the actual pool. The caller owns its close and cluster cleanup. */
export function openFileAnalysisFixtureDatabase(options: FixtureTarget): TenantDatabase {
  const target = Object.freeze({
    connectionString: options.connectionString,
    schema: options.schema,
  });
  checkFixtureTarget(target);
  const database = Object.freeze(openTenantDatabase(target));
  fixtureTargets.set(database, target);
  return database;
}

export function assertFileAnalysisFixtureDatabase(
  database: TenantDatabase,
  expected?: FixtureTarget,
): void {
  const target = fixtureTargets.get(database);
  if (
    !target ||
    (expected &&
      (target.connectionString !== expected.connectionString || target.schema !== expected.schema))
  )
    throw new FileAnalysisStoreError('invalid_input');
  checkFixtureTarget(target);
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const v = value as Record<string, unknown>;
    return `{${Object.keys(v)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}
function keyOf(key: FileAnalysisKey): FileAnalysisKey {
  if (
    !key ||
    ![key.tenantId, key.runId, key.snapshotId, key.headSha, key.inputDigest].every(
      (s) => typeof s === 'string',
    ) ||
    !UUID.test(key.tenantId) ||
    !UUID.test(key.runId) ||
    !UUID.test(key.snapshotId) ||
    !SHA.test(key.headSha) ||
    !DIGEST.test(key.inputDigest)
  )
    throw new FileAnalysisStoreError('invalid_input');
  return {
    tenantId: key.tenantId,
    runId: key.runId,
    snapshotId: key.snapshotId,
    headSha: key.headSha,
    inputDigest: key.inputDigest,
  };
}
function parse(
  value: FileAnalysisRecord,
  key: FileAnalysisKey,
  reason: 'invalid_input' | 'conflict',
): FileAnalysisRecord {
  try {
    if (
      !value ||
      Object.keys(value).sort().join(',') !==
        'attributesHash,baseSha,gitVersion,policyDigest,risk,selection,snapshotHash' ||
      ![value.baseSha, value.snapshotHash, value.attributesHash, value.policyDigest].every(
        (s) => typeof s === 'string',
      ) ||
      !SHA.test(value.baseSha) ||
      !DIGEST.test(value.snapshotHash) ||
      !DIGEST.test(value.attributesHash) ||
      !DIGEST.test(value.policyDigest) ||
      typeof value.gitVersion !== 'string' ||
      !/^git version [0-9][a-zA-Z0-9.+_() -]{0,127}$/.test(value.gitVersion)
    )
      throw 0;
    const s = value.selection;
    if (
      !s ||
      !Array.isArray(s.routingPaths) ||
      s.routingPaths.length > 600 ||
      !Array.isArray(s.excludedFiles)
    )
      throw 0;
    // The retained view is a sorted set. Pair it only to satisfy the selector's
    // 300-file input bound when every admitted file has a previous path.
    const files = [] as { path: string; previousPath?: string }[];
    for (let i = 0; i < s.routingPaths.length; i += 2)
      files.push({
        path: s.routingPaths[i]!,
        ...(s.routingPaths[i + 1] === undefined ? {} : { previousPath: s.routingPaths[i + 1] }),
      });
    const excluded = new Map(s.excludedFiles.map((e) => [e.path, e.reasons]));
    const output = s.routingPaths
      .flatMap((p) =>
        ['linguist-generated', 'linguist-vendored'].map(
          (a) =>
            `${p}\0${a}\0${excluded.get(p)?.includes(a as 'linguist-generated' | 'linguist-vendored') ? 'set' : 'unset'}\0`,
        ),
      )
      .join('');
    // The selector accepts two independent sets of 64 agents, then adds the
    // lockfile requirement itself. Validate their union without halving its limit.
    const agents = s.requiredAgents.filter(
      (agent) => agent !== 'supply-shield' || s.lockfilePaths.length === 0,
    );
    const checked = selectReviewFiles({
      baseSha: value.baseSha,
      headSha: key.headSha,
      attributeBaseSha: value.baseSha,
      files,
      attributeOutput: output,
      mandatoryAgents: agents.slice(0, 64),
      floorAgents: agents.slice(64),
    });
    const risk = scoreDiffRisk(value.risk.inputs, value.risk.rubric);
    if (
      canonical(checked) !== canonical(s) ||
      canonical(risk) !== canonical(value.risk) ||
      canonical(risk.inputs.paths) !== canonical(s.routingPaths)
    )
      throw 0;
    const encoded = canonical(value);
    if (Buffer.byteLength(encoded) > MAX_BYTES) throw 0;
    return JSON.parse(encoded) as FileAnalysisRecord;
  } catch {
    throw new FileAnalysisStoreError(reason);
  }
}
interface Row {
  snapshot_id: string;
  head_sha: string;
  input_digest: string;
  analysis: FileAnalysisRecord;
}
async function readRow(q: TenantQueries, key: FileAnalysisKey): Promise<FileAnalysisRecord | null> {
  const row = (
    await q.query<Row>(
      'SELECT snapshot_id, head_sha, input_digest, analysis FROM review_run_file_analysis WHERE tenant_id=$1 AND review_run_id=$2',
      [key.tenantId, key.runId],
    )
  ).rows[0];
  if (!row) return null;
  if (
    row.snapshot_id !== key.snapshotId ||
    row.head_sha !== key.headSha ||
    row.input_digest !== key.inputDigest
  )
    throw new FileAnalysisStoreError('conflict');
  return parse(row.analysis, key, 'conflict');
}
async function transact<T>(
  database: TenantDatabase,
  key: FileAnalysisKey,
  signal: AbortSignal | undefined,
  operation: (q: TenantQueries) => Promise<T>,
): Promise<T> {
  assertFileAnalysisFixtureDatabase(database);
  let business: FileAnalysisStoreError | undefined;
  try {
    return await database.transaction(
      key.tenantId,
      async (q) => {
        try {
          return await operation(q);
        } catch (e) {
          if (e instanceof FileAnalysisStoreError) business = e;
          throw e;
        }
      },
      signal,
    );
  } catch (e) {
    throw business ?? e;
  }
}
export function openFileAnalysisStore(database: TenantDatabase): FileAnalysisStore {
  assertFileAnalysisFixtureDatabase(database);
  return {
    async read(input, signal) {
      const key = keyOf(input);
      return transact(database, key, signal, (q) => readRow(q, key));
    },
    async record(input, value, signal) {
      const key = keyOf(input),
        record = parse(value, key, 'invalid_input');
      return transact(database, key, signal, async (q) => {
        const existing = await readRow(q, key);
        if (existing) {
          if (canonical(existing) !== canonical(record))
            throw new FileAnalysisStoreError('conflict');
          return existing;
        }
        const result = await q.query<{
          base_sha: string;
          capture_content_hash: string;
          capture_document: string;
        }>(
          `SELECT s.base_sha, s.capture_content_hash, s.capture_document FROM review_runs r JOIN commit_snapshots s ON (s.id,s.tenant_id,s.repository_id,s.pull_request_id,s.head_sha)=(r.commit_snapshot_id,r.tenant_id,r.repository_id,r.pull_request_id,r.head_sha) WHERE r.tenant_id=$1 AND r.id=$2 AND s.id=$3 AND r.head_sha=$4 AND s.capture_document IS NOT NULL`,
          [key.tenantId, key.runId, key.snapshotId, key.headSha],
        );
        const capture = result.rows[0];
        if (
          !capture ||
          capture.base_sha !== record.baseSha ||
          capture.capture_content_hash !== record.snapshotHash ||
          createHash('sha256').update(capture.capture_document).digest('hex') !==
            record.snapshotHash
        )
          throw new FileAnalysisStoreError('conflict');
        try {
          const document = JSON.parse(capture.capture_document) as {
            baseSha: string;
            headSha: string;
            files: { filename: string; previousFilename?: string; changes: number }[];
          };
          const paths = [
            ...new Set(
              document.files.flatMap((f) =>
                f.previousFilename === undefined ? [f.filename] : [f.filename, f.previousFilename],
              ),
            ),
          ].sort();
          const lines = document.files.reduce((sum, f) => sum + f.changes, 0);
          if (
            document.baseSha !== record.baseSha ||
            document.headSha !== key.headSha ||
            canonical(paths) !== canonical(record.selection.routingPaths) ||
            !Number.isSafeInteger(lines) ||
            lines !== record.risk.inputs.changedLines
          )
            throw 0;
        } catch {
          throw new FileAnalysisStoreError('conflict');
        }

        await q.query(
          `INSERT INTO review_run_file_analysis (tenant_id,review_run_id,snapshot_id,head_sha,input_digest,analysis) VALUES ($1,$2,$3,$4,$5,$6::jsonb) ON CONFLICT (tenant_id,review_run_id) DO NOTHING`,
          [
            key.tenantId,
            key.runId,
            key.snapshotId,
            key.headSha,
            key.inputDigest,
            canonical(record),
          ],
        );
        const stored = await readRow(q, key);
        if (!stored || canonical(stored) !== canonical(record))
          throw new FileAnalysisStoreError('conflict');
        return stored;
      });
    },
  };
}
