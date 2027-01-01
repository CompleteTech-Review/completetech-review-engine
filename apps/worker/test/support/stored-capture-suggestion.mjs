import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { createHash, randomUUID } from 'node:crypto';
import process from 'node:process';
import { URL } from 'node:url';
import { openAdmittedCaptureReader } from '../../../../packages/db/src/admitted-capture-reader.ts';
import { openCommitSnapshotStore } from '../../../../packages/db/src/commit-snapshot-store.ts';
import { createDiffPositionResolver, runMockReview } from '@ctr/review';
import { previewAdmittedSuggestions } from '../../src/admitted-suggestion-preview.ts';
import { startSnapshotAdmissionFixture } from '../../../../packages/db/test/support/snapshot-admission-fixture.ts';

const sha256 = (value) => createHash('sha256').update(value).digest('hex');
const blob = (value) =>
  createHash('sha1')
    .update(`blob ${Buffer.byteLength(value)}\0`)
    .update(value)
    .digest('hex');
const fixture = await startSnapshotAdmissionFixture();
let reader;
try {
  const seed = await fixture.seedBinding();
  const tenantId = seed.tenantId;
  const headSha = 'a'.repeat(40);
  const baseSha = 'b'.repeat(40);
  const path = 'src/value.ts';
  const firstLine = 'const label = "café";';
  const expected = 'const value = 1;';
  const content = `${firstLine}\n${expected}\n`;
  const previous = `${firstLine}\nconst value = 0;\n`;
  const diff = `diff --git a/${path} b/${path}\nindex ${blob(previous).slice(0, 7)}..${blob(content).slice(0, 7)} 100644\n--- a/${path}\n+++ b/${path}\n@@ -1,2 +1,2 @@\n ${firstLine}\n-const value = 0;\n+${expected}\n`;
  const capture = {
    schemaVersion: 1,
    app: 'review',
    installationId: seed.githubInstallationId,
    repositoryId: seed.githubRepositoryId,
    owner: seed.owner,
    repo: seed.repo,
    pullNumber: 7,
    headSha,
    baseSha,
    mergeBaseSha: baseSha,
    files: [
      {
        filename: path,
        status: 'modified',
        sha: blob(content),
        additions: 1,
        deletions: 1,
        changes: 2,
        content,
      },
    ],
    diff,
  };
  const captureHash = sha256(JSON.stringify(capture));
  const receipt = await openCommitSnapshotStore(fixture.database).admit(
    {
      tenantId,
      repositoryId: seed.repositoryId,
      app: 'review',
      pullNumber: 7,
      expectedHeadSha: headSha,
    },
    async () => ({
      snapshot: { ...capture, contentHash: captureHash },
      pullRequest: {
        title: 'Stored suggestion fixture',
        authorLogin: 'author',
        baseRef: 'main',
        headRef: 'topic',
        state: 'open',
      },
    }),
  );

  const password = randomUUID();
  await fixture.postgres.admin.query(`CREATE ROLE suggestion_reader LOGIN PASSWORD '${password}'`);
  await fixture.postgres.admin.query(
    `GRANT USAGE ON SCHEMA "${fixture.schema}" TO suggestion_reader`,
  );
  for (const table of [
    'review_runs',
    'commit_snapshots',
    'pull_requests',
    'repositories',
    'repository_installation_bindings',
    'installations',
    'review_execution_evidence',
    'shared_context_artifacts',
    'github_publications',
  ])
    await fixture.postgres.admin.query(
      `GRANT SELECT ON ${fixture.table(table)} TO suggestion_reader`,
    );
  const url = new URL('postgresql://localhost/postgres');
  url.username = 'suggestion_reader';
  url.password = password;
  url.searchParams.set('host', String(fixture.postgres.worker.options.host));
  url.searchParams.set('port', String(fixture.postgres.worker.options.port));
  reader = await openAdmittedCaptureReader({
    connectionString: url.toString(),
    schema: fixture.schema,
  });

  const review = await runMockReview({
    tenantId,
    repository: `${seed.owner}/${seed.repo}`,
    pullRequestNumber: 7,
    headSha,
    files: [{ path, content }],
  });
  const request = {
    tenantId,
    runId: receipt.runId,
    expectedRepository: `${seed.owner}/${seed.repo}`,
    expectedPullRequestNumber: 7,
    expectedHeadSha: headSha,
  };
  const reviewed = {
    ...review,
    runId: receipt.runId,
    policy: {
      ...review.policy,
      values: {
        ...review.policy.values,
        maxInlineComments: 10,
        minimumSeverity: 'low',
        minimumEvidenceLevel: 'static_tool',
        minimumConfidence: 0.5,
      },
    },
    findings: [
      {
        id: 'stored-candidate',
        fingerprint: 'stored-candidate',
        agentId: 'mock-reviewer',
        title: 'Update value',
        body: 'This value should be updated.',
        severity: 'high',
        evidenceLevel: 'static_tool',
        confidence: 1,
        status: 'open',
        file: path,
        line: 2,
        headSha,
      },
    ],
  };
  const candidate = { findingIndex: 0, expected, replacement: 'const value = 3;' };
  const range = { findingIndex: 0, side: 'RIGHT' };
  const position = createDiffPositionResolver(
    { owner: seed.owner, repo: seed.repo, pullNumber: 7, headSha, ...capture },
    reviewed,
  )({ file: path, headSha, line: 2, side: 'RIGHT' });
  assert.deepEqual(position, { path, line: 2, side: 'RIGHT' });

  const payload = await previewAdmittedSuggestions(reader, request, reviewed, [candidate], [range]);
  assert.equal(payload.review.commit_id, headSha);
  assert.equal(payload.review.comments.length, 1);
  assert.deepEqual(
    {
      path: payload.review.comments[0].path,
      line: payload.review.comments[0].line,
      start_line: payload.review.comments[0].start_line,
      side: payload.review.comments[0].side,
    },
    { path, line: 2, start_line: undefined, side: 'RIGHT' },
  );
  assert.match(payload.review.comments[0].body, /```suggestion\nconst value = 3;\n```/);
  assert.deepEqual(payload.writes, []);

  const mismatchedRunId = randomUUID();
  await assert.rejects(
    previewAdmittedSuggestions(
      reader,
      { ...request, runId: mismatchedRunId },
      { ...reviewed, runId: mismatchedRunId },
      [candidate],
      [range],
    ),
  );
  const wrongLine = await previewAdmittedSuggestions(
    reader,
    request,
    reviewed,
    [{ findingIndex: 0, expected: 'const value = 0;', replacement: 'const value = 3;' }],
    [range],
  );
  assert.equal(wrongLine.review.comments.length, 1);
  assert.doesNotMatch(wrongLine.review.comments[0].body, /```suggestion/);
  assert.deepEqual(wrongLine.writes, []);

  let reads = 0;
  const revokingReader = {
    read: async (...args) => {
      reads += 1;
      const result = await reader.read(...args);
      if (reads === 1)
        await fixture.postgres.admin.query(
          `UPDATE ${fixture.table('installations')} SET suspended_at=now() WHERE id=$1`,
          [seed.installationId],
        );
      return result;
    },
    close: () => reader.close(),
  };
  await assert.rejects(
    previewAdmittedSuggestions(revokingReader, request, reviewed, [candidate], [range]),
  );
  assert.equal(reads, 2);
  await fixture.postgres.admin.query(
    `UPDATE ${fixture.table('installations')} SET suspended_at=NULL WHERE id=$1`,
    [seed.installationId],
  );

  for (const table of ['github_publications', 'review_execution_evidence']) {
    const rows = await fixture.postgres.admin.query(
      `SELECT count(*)::int AS count FROM ${fixture.table(table)}`,
    );
    assert.equal(rows.rows[0].count, 0, `${table} remains empty`);
  }
} finally {
  try {
    await reader?.close();
  } finally {
    await fixture.close();
  }
}
process.stdout.write('stored capture suggestion preview passed\n');
