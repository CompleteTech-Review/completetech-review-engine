import { isDeepStrictEqual } from 'node:util';
import { types } from 'pg';
import { describe, expect, it, vi } from 'vitest';
import {
  persistNormalizedFindings,
  verifyNormalizedFindings,
  type NormalizedFindingBinding,
  type NormalizedFindingObservation,
} from '../src/normalized-findings.js';
import type { TenantQueries } from '../src/tenant-database.js';
import {
  maximumNormalizedFindingBatch,
  NORMALIZED_FINDINGS_MAX_BYTES,
} from './support/normalized-findings-batch.js';

const binding: NormalizedFindingBinding = {
  tenantId: '10000000-0000-4000-8000-000000000001',
  runId: '20000000-0000-4000-8000-000000000001',
  runAgentId: '30000000-0000-4000-8000-000000000001',
  agentManifestId: '40000000-0000-4000-8000-000000000001',
  commitSnapshotId: '50000000-0000-4000-8000-000000000001',
  agentKey: 'mock-reviewer',
  headSha: 'a'.repeat(40),
};
function observation(): NormalizedFindingObservation {
  return {
    finding: {
      id: 'producer-finding',
      fingerprint: 'fingerprint',
      agentId: 'mock-reviewer',
      title: 'Coverage note',
      body: 'No adjacent test was supplied.',
      severity: 'medium',
      evidenceLevel: 'model_inferred',
      confidence: 0.6,
      file: 'src/a.ts',
      status: 'open',
      headSha: binding.headSha,
    },
    evidence: [
      {
        record: {
          source: 'model',
          evidenceLevel: 'model_inferred',
          tier: 0,
          summary: 'Mock coverage observation',
          details: { producer: 'offline-mock' },
        },
        observedAt: '2026-11-18T00:00:00.123Z',
      },
    ],
  };
}
function float8Hex(value: unknown): string {
  const bytes = Buffer.alloc(8);
  bytes.writeDoubleBE(Number(value));
  return bytes.toString('hex');
}
// Query-boundary double only: actual FK/RLS/COMMIT behavior belongs to the PG suite.
function database() {
  const rows: { id: string; document: Record<string, unknown> }[] = [];
  let files: unknown = [{ path: 'src/a.ts', content: 'const a = 1;' }];
  let authority = true;
  let runAgentStatus = 'running';
  let sealed = false;
  function addFinding(record: Record<string, unknown>) {
    rows.push({
      id: String(record['id']),
      document: {
        review_run_agent_id: record['review_run_agent_id'],
        agent_manifest_id: record['agent_manifest_id'],
        fingerprint: record['fingerprint'],
        title: record['title'],
        body: record['body'],
        severity: record['severity'],
        evidence_level: record['evidence_level'],
        confidence: float8Hex(record['confidence']),
        file_path: record['file_path'],
        line: record['line'],
        status: record['status'],
        head_sha: record['head_sha'],
        evidence: [],
      },
    });
  }
  function addEvidence(record: Record<string, unknown>) {
    const row = rows.find((r) => r.id === record['finding_id'])!;
    const evidence = row.document['evidence'] as Record<string, unknown>[];
    evidence.push({
      id: record['id'],
      source: record['source'],
      evidence_level: record['evidence_level'],
      evidence_tier: record['evidence_tier'],
      summary: record['summary'],
      details: record['details'],
      observed_at: record['observed_at'],
    });
    evidence.sort((a, b) => String(a['id']).localeCompare(String(b['id'])));
  }
  const query = vi.fn(async (sql: string, values: unknown[] = []) => {
    if (sql.startsWith('SELECT ARRAY(')) {
      // Mirrors the SQL path projection: full-text, non-removed, `filename` first.
      const present = (Array.isArray(files) ? files : []).flatMap((file: unknown) => {
        if (typeof file !== 'object' || file === null || Array.isArray(file)) return [];
        const entry = file as Record<string, unknown>;
        if (entry['status'] === 'removed' || typeof entry['content'] !== 'string') return [];
        return [Object.hasOwn(entry, 'filename') ? entry['filename'] : entry['path']];
      });
      const paths = (values[6] as string[]).filter((p) => present.includes(p));
      return { rows: authority ? [{ paths }] : [], rowCount: authority ? 1 : 0 };
    }
    if (sql.startsWith('SELECT f.id')) {
      // A compatibility branch also lets the new regression demonstrate failure
      // against the historical adapter, before it supplied expected SQL documents.
      if (values[2] === undefined) return { rows: structuredClone(rows), rowCount: rows.length };
      const expected = JSON.parse(String(values[2])) as typeof rows;
      return {
        rows: rows.map((row) => ({
          ...structuredClone(row),
          matches: isDeepStrictEqual(row.document, expected.find((e) => e.id === row.id)?.document),
        })),
        rowCount: rows.length,
      };
    }
    if (sql.startsWith('SELECT a.status'))
      return { rows: [{ status: runAgentStatus, sealed }], rowCount: 1 };
    if (sql.startsWith('INSERT INTO findings')) {
      const [payload, tenant, run, runAgent, manifest, head] = values;
      expect([tenant, run, runAgent, manifest, head]).toEqual([
        binding.tenantId,
        binding.runId,
        binding.runAgentId,
        binding.agentManifestId,
        binding.headSha,
      ]);
      for (const record of JSON.parse(String(payload)) as Record<string, unknown>[])
        addFinding({
          ...record,
          review_run_agent_id: runAgent,
          agent_manifest_id: manifest,
          head_sha: head,
        });
    } else if (sql.startsWith('INSERT INTO finding_evidence')) {
      const [payload, tenant] = values;
      expect(tenant).toBe(binding.tenantId);
      for (const record of JSON.parse(String(payload)) as Record<string, unknown>[])
        addEvidence(record);
    } else throw new Error('unexpected query');
    return { rows: [], rowCount: 1 };
  });
  return {
    queries: { query } as unknown as TenantQueries,
    query,
    rows,
    setFiles(value: unknown) {
      files = value;
    },
    deny() {
      authority = false;
    },
    setRunAgentStatus(value: string) {
      runAgentStatus = value;
    },
    seal() {
      sealed = true;
    },
  };
}
const sqlOf = (db: ReturnType<typeof database>) => db.query.mock.calls.map(([sql]) => sql);

describe('explicit normalized finding persistence query boundary', () => {
  it('verifies the exact retained batch without issuing writes', async () => {
    const db = database();
    const receipt = await persistNormalizedFindings(db.queries, binding, [observation()]);
    db.query.mockClear();
    expect(await verifyNormalizedFindings(db.queries, binding, [observation()])).toEqual(receipt);
    expect(db.query).toHaveBeenCalledTimes(2);
    expect(db.query.mock.calls.every(([sql]) => sql.startsWith('SELECT'))).toBe(true);
  });

  it.each(['absent', 'deleted', 'changed', 'extra'])(
    'rejects %s rows during verification without repair',
    async (change) => {
      const db = database();
      if (change !== 'absent') {
        await persistNormalizedFindings(db.queries, binding, [observation()]);
        if (change === 'deleted') db.rows.splice(0);
        if (change === 'changed') db.rows[0]!.document['title'] = 'Changed retained finding';
        if (change === 'extra') db.rows.push({ ...db.rows[0]!, id: 'extra' });
      }
      const before = structuredClone(db.rows);
      db.query.mockClear();
      await expect(
        verifyNormalizedFindings(db.queries, binding, [observation()]),
      ).rejects.toMatchObject({ reason: 'conflict' });
      expect(db.rows).toEqual(before);
      expect(db.query.mock.calls.every(([sql]) => sql.startsWith('SELECT'))).toBe(true);
    },
  );

  it('rejects a database-side numeric mismatch even when the decoded document rounds identically', async () => {
    const db = database();
    const input = observation();
    input.evidence[0]!.record.details = { nested: { amount: 0.1 } };
    await persistNormalizedFindings(db.queries, binding, [input]);
    const wire = JSON.stringify(db.rows[0]!.document);
    const precise = wire.replace('"amount":0.1', '"amount":0.100000000000000001');
    expect(precise).not.toBe(wire);
    const decoded = types.getTypeParser(3802, 'text')(precise);
    expect(decoded).toEqual(db.rows[0]!.document);
    const query = db.query.getMockImplementation()!;
    db.query.mockImplementation(async (sql, values) => {
      const result = await query(sql, values);
      if (sql.startsWith('SELECT f.id'))
        // SQL sees a distinct retained decimal; a driver-decoded JSONB document
        // could still look identical to this input. Its false result must govern.
        return {
          ...result,
          rows: db.rows.map((row) => ({ ...row, document: decoded, matches: false })),
        };
      return result;
    });
    db.query.mockClear();
    for (const operation of [persistNormalizedFindings, verifyNormalizedFindings])
      await expect(operation(db.queries, binding, [input])).rejects.toMatchObject({
        reason: 'conflict',
      });
    expect(sqlOf(db).some((sql) => sql.startsWith('INSERT'))).toBe(false);
  });

  it('preserves trusted tuple, explicit observation time and model evidence; replay writes nothing', async () => {
    const db = database();
    const first = await persistNormalizedFindings(db.queries, binding, [observation()]);
    expect(first[0]).toMatchObject({
      findingId: 'producer-finding',
      persistedFindingId: expect.stringMatching(/^[0-9a-f-]{36}$/),
    });
    expect(first[0]?.persistedFindingId).not.toBe('producer-finding');
    expect(db.rows[0]?.document['evidence']).toEqual([
      {
        id: first[0]?.evidenceIds[0],
        source: 'model',
        evidence_level: 'model_inferred',
        evidence_tier: 0,
        summary: 'Mock coverage observation',
        details: { producer: 'offline-mock' },
        observed_at: '2026-11-18T00:00:00.123000Z',
      },
    ]);
    const inserts = db.query.mock.calls.filter(([sql]) => sql.startsWith('INSERT')).length;
    expect(await persistNormalizedFindings(db.queries, binding, [observation()])).toEqual(first);
    expect(db.query.mock.calls.filter(([sql]) => sql.startsWith('INSERT'))).toHaveLength(inserts);
    expect(db.query.mock.calls[0]?.[1]).toEqual([
      binding.tenantId,
      binding.runId,
      binding.headSha,
      binding.commitSnapshotId,
      binding.runAgentId,
      binding.agentManifestId,
      ['src/a.ts'],
    ]);
    expect(db.query.mock.calls.every(([sql]) => !sql.includes('JOIN agent_manifests'))).toBe(true);
    expect(db.query.mock.calls[0]?.[0]).not.toMatch(/SELECT\s+s\.files/);
    expect(Object.isFrozen(first[0]?.evidenceIds)).toBe(true);
  });

  it('accepts explicit matching tool observations without converting model observations', async () => {
    const db = database();
    const input = observation();
    input.finding.evidenceLevel = 'static_tool';
    const tool = {
      record: {
        ...input.evidence[0]!.record,
        source: 'static_tool' as const,
        evidenceLevel: 'static_tool' as const,
      },
      observedAt: input.evidence[0]!.observedAt,
    };
    const receipt = await persistNormalizedFindings(db.queries, binding, [
      { ...input, evidence: [...input.evidence, tool] },
    ]);
    expect(receipt[0]?.evidenceIds).toHaveLength(2);
    expect(
      (db.rows[0]!.document['evidence'] as { source: string }[]).map((e) => e.source).sort(),
    ).toEqual(['model', 'static_tool']);
  });

  it.each([
    [
      'head mismatch',
      (o: NormalizedFindingObservation) => {
        o.finding.headSha = 'b'.repeat(40);
      },
    ],
    [
      'agent mismatch',
      (o: NormalizedFindingObservation) => {
        o.finding.agentId = 'other';
      },
    ],
    [
      'oversize title',
      (o: NormalizedFindingObservation) => {
        o.finding.title = 'x'.repeat(201);
      },
    ],
    [
      'line overflow',
      (o: NormalizedFindingObservation) => {
        o.finding.line = 2147483648;
      },
    ],
    [
      'NUL body',
      (o: NormalizedFindingObservation) => {
        o.finding.body = 'bad\0text';
      },
    ],
    [
      'surrogate',
      (o: NormalizedFindingObservation) => {
        o.finding.body = '\ud800';
      },
    ],
    [
      'source upgrade',
      (o: NormalizedFindingObservation) => {
        o.evidence[0]!.record.evidenceLevel = 'static_tool';
      },
    ],
    [
      'missing matching level',
      (o: NormalizedFindingObservation) => {
        o.finding.evidenceLevel = 'runtime_verified';
      },
    ],
    [
      'summary bound',
      (o: NormalizedFindingObservation) => {
        o.evidence[0]!.record.summary = 'x'.repeat(2001);
      },
    ],
    [
      'summary whitespace',
      (o: NormalizedFindingObservation) => {
        o.evidence[0]!.record.summary = ' ';
      },
    ],
    [
      'nested JSON NUL',
      (o: NormalizedFindingObservation) => {
        o.evidence[0]!.record.details = { 'bad\0key': true };
      },
    ],
    [
      'nested JSON limit',
      (o: NormalizedFindingObservation) => {
        o.evidence[0]!.record.details = { value: 'x'.repeat(1048576) };
      },
    ],
  ])('rejects %s before SQL', async (_label, mutate) => {
    const db = database();
    const input = observation();
    mutate(input);
    await expect(persistNormalizedFindings(db.queries, binding, [input])).rejects.toMatchObject({
      reason: 'invalid_input',
    });
    expect(db.query).not.toHaveBeenCalled();
  });

  it.each([
    '',
    '2026-02-30T00:00:00.000Z',
    '0000-01-01T00:00:00.000Z',
    '2026-11-18T00:00:00Z',
    '2026-11-18T00:00:00.000+00:00',
  ])('rejects noncanonical observation time %s', async (observedAt) => {
    const db = database();
    const input = observation();
    await expect(
      persistNormalizedFindings(db.queries, binding, [
        { ...input, evidence: [{ ...input.evidence[0]!, observedAt }] },
      ]),
    ).rejects.toMatchObject({ reason: 'invalid_input' });
    expect(db.query).not.toHaveBeenCalled();
  });

  it('does not invoke accessors and rejects duplicate or empty batches and malformed identity', async () => {
    const db = database();
    const getter = vi.fn(() => 'value');
    const input = observation();
    Object.defineProperty(input.finding, 'title', { enumerable: true, get: getter });
    for (const observations of [[input], [observation(), observation()], []]) {
      await expect(
        persistNormalizedFindings(db.queries, binding, observations),
      ).rejects.toMatchObject({ reason: 'invalid_input' });
    }
    await expect(
      persistNormalizedFindings(db.queries, { ...binding, runId: `${binding.runId}\n` }, [
        observation(),
      ]),
    ).rejects.toMatchObject({ reason: 'invalid_input' });
    expect(getter).not.toHaveBeenCalled();
    expect(db.query).not.toHaveBeenCalled();
  });

  it('rejects absent tenant/run/manifest authority and paths outside the locked snapshot', async () => {
    for (const files of [[], [{ path: 'src/a.ts', content: null, status: 'removed' }]]) {
      const db = database();
      db.setFiles(files);
      await expect(
        persistNormalizedFindings(db.queries, binding, [observation()]),
      ).rejects.toMatchObject({ reason: 'binding_mismatch' });
      expect(db.query).toHaveBeenCalledTimes(1);
    }
    const db = database();
    db.deny();
    await expect(
      persistNormalizedFindings(db.queries, binding, [observation()]),
    ).rejects.toMatchObject({ reason: 'binding_mismatch' });
    expect(db.query).toHaveBeenCalledTimes(1);
  });

  it.each(['title', 'observed_at', 'extra_evidence', 'missing_evidence', 'extra_finding'])(
    'rejects conflicting replay: %s',
    async (change) => {
      const db = database();
      await persistNormalizedFindings(db.queries, binding, [observation()]);
      const row = db.rows[0]!;
      const evidence = row.document['evidence'] as Record<string, unknown>[];
      if (change === 'title') row.document['title'] = 'changed';
      if (change === 'observed_at') evidence[0]!['observed_at'] = '2026-11-18T00:00:00.123001Z';
      if (change === 'extra_evidence') evidence.push({ ...evidence[0], id: 'unexpected' });
      if (change === 'missing_evidence') evidence.pop();
      if (change === 'extra_finding') db.rows.push({ ...row, id: 'extra' });
      db.query.mockClear();
      await expect(
        persistNormalizedFindings(db.queries, binding, [observation()]),
      ).rejects.toMatchObject({ reason: 'conflict' });
      expect(db.query.mock.calls.some(([sql]) => sql.startsWith('INSERT'))).toBe(false);
    },
  );

  it('propagates write failure so the caller can roll back its transaction', async () => {
    const db = database();
    const query = db.queries.query.bind(db.queries);
    db.queries.query = async (sql, values) => {
      if (sql.startsWith('INSERT INTO finding_evidence'))
        throw new Error('synthetic write failure');
      return query(sql, values);
    };
    await expect(persistNormalizedFindings(db.queries, binding, [observation()])).rejects.toThrow(
      'synthetic write failure',
    );
    // No COMMIT, rollback, or ownership bypass is issued by this composable adapter.
    expect(db.query.mock.calls.some(([sql]) => /COMMIT|ROLLBACK|SET ROLE/.test(sql))).toBe(false);
  });

  it.each([
    [1000, 5000],
    [75, 7000],
  ])(
    'writes a documented-maximum batch of %i findings with one statement per table',
    async (findings, minimumEvidence) => {
      const db = database();
      const batch = maximumNormalizedFindingBatch(binding, findings);
      const evidence = batch.reduce((n, o) => n + o.evidence.length, 0);
      expect(evidence).toBeGreaterThan(minimumEvidence);
      expect(Buffer.byteLength(JSON.stringify({ binding, observations: batch }))).toBeGreaterThan(
        NORMALIZED_FINDINGS_MAX_BYTES - 256,
      );
      const receipt = await persistNormalizedFindings(db.queries, binding, batch);
      expect(sqlOf(db).map((sql) => /^(SELECT \S+|INSERT INTO \w+)/.exec(sql)?.[0])).toEqual([
        'SELECT ARRAY(',
        'SELECT f.id,',
        'SELECT a.status,',
        'INSERT INTO findings',
        'INSERT INTO finding_evidence',
      ]);
      expect(receipt).toHaveLength(findings);
      expect(db.rows).toHaveLength(findings);
      expect(db.rows.reduce((n, r) => n + (r.document['evidence'] as unknown[]).length, 0)).toBe(
        evidence,
      );
      db.query.mockClear();
      expect(await verifyNormalizedFindings(db.queries, binding, batch)).toEqual(receipt);
      expect(db.query).toHaveBeenCalledTimes(2);
      // The batch really is at the bound: one more observation is rejected before SQL.
      const fewest = batch.reduce((a, b) => (b.evidence.length < a.evidence.length ? b : a));
      (fewest.evidence as unknown[]).push(fewest.evidence[0]);
      const fresh = database();
      await expect(persistNormalizedFindings(fresh.queries, binding, batch)).rejects.toMatchObject({
        reason: 'invalid_input',
      });
      expect(fresh.query).not.toHaveBeenCalled();
    },
  );

  it('returns receipts in caller input order, not fingerprint order', async () => {
    const db = database();
    const batch = ['c', 'a', 'b'].map((key) => {
      const o = observation();
      o.finding.id = `producer-${key}`;
      o.finding.fingerprint = `fingerprint-${key}`;
      return o;
    });
    const receipt = await persistNormalizedFindings(db.queries, binding, batch);
    expect(receipt.map((r) => r.findingId)).toEqual(['producer-c', 'producer-a', 'producer-b']);
    expect(await persistNormalizedFindings(db.queries, binding, batch)).toEqual(receipt);
    const permuted = [batch[1]!, batch[2]!, batch[0]!];
    expect(await verifyNormalizedFindings(db.queries, binding, permuted)).toEqual([
      receipt[1],
      receipt[2],
      receipt[0],
    ]);
  });

  it.each(['sealed', 'pending', 'completed', 'failed', 'skipped'])(
    'rejects writing a new batch when the run is %s, without inserts',
    async (state) => {
      const db = database();
      if (state === 'sealed') db.seal();
      else db.setRunAgentStatus(state);
      await expect(
        persistNormalizedFindings(db.queries, binding, [observation()]),
      ).rejects.toMatchObject({ reason: 'conflict' });
      expect(sqlOf(db).some((sql) => sql.startsWith('INSERT'))).toBe(false);
      expect(db.rows).toEqual([]);
    },
  );

  it('still allows read-only replay of a retained batch after the run is sealed', async () => {
    const db = database();
    const receipt = await persistNormalizedFindings(db.queries, binding, [observation()]);
    db.seal();
    db.setRunAgentStatus('completed');
    db.query.mockClear();
    expect(await persistNormalizedFindings(db.queries, binding, [observation()])).toEqual(receipt);
    expect(await verifyNormalizedFindings(db.queries, binding, [observation()])).toEqual(receipt);
    expect(
      sqlOf(db).every((sql) => sql.startsWith('SELECT ARRAY(') || sql.startsWith('SELECT f.id')),
    ).toBe(true);
  });
});
