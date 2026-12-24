import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, rename, rm } from 'node:fs/promises';
import { devNull, tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';
import { URL } from 'node:url';
import { CHANGED_AREAS, scoreDiffRisk } from '@ctr/core';
import { openAdmittedCaptureReader } from '../../../../packages/db/src/admitted-capture-reader.ts';
import { createSnapshotAdmissionServiceInternal } from '../../src/admit-snapshot.ts';
import { openFileAnalysisFixtureDatabase } from '@ctr/db';
import { startSnapshotAdmissionFixture } from '../../../../packages/db/test/support/snapshot-admission-fixture.ts';
import { captureBaseReviewFileAttributes } from '../../../../packages/github-app/src/base-review-file-attributes.ts';
import { createAdmittedFileAnalysis } from '../../src/admitted-file-analysis.ts';

const digest = (value) => createHash('sha256').update(value).digest('hex');
const canonical = (value) => {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  return `{${Object.keys(value)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`)
    .join(',')}}`;
};
const directory = await mkdtemp(join(tmpdir(), 'ctr-file-analysis-'));
let fixture;
let database;
let admissionDatabase;
let reader;
try {
  // A bare repository built entirely from synthetic Git objects; no checkout or hooks.
  const git = (args, input) =>
    execFileSync('git', args, {
      cwd: directory,
      env: {
        PATH: process.env.PATH,
        LC_ALL: 'C',
        GIT_ATTR_NOSYSTEM: '1',
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_CONFIG_GLOBAL: devNull,
        GIT_AUTHOR_NAME: 'Fixture',
        GIT_AUTHOR_EMAIL: 'fixture@example.invalid',
        GIT_COMMITTER_NAME: 'Fixture',
        GIT_COMMITTER_EMAIL: 'fixture@example.invalid',
      },
      input,
      encoding: 'utf8',
      timeout: 5000,
    }).trim();
  git(['init', '--bare', '--quiet', '--template=', '--object-format=sha1', 'repo.git']);
  const gitDir = join(directory, 'repo.git');
  const runGit = (args, input) => git(['--git-dir', gitDir, ...args], input);
  const blob = runGit(
    ['hash-object', '-w', '--stdin'],
    'gen/** linguist-generated\nvendor/** linguist-vendored\n',
  );
  const tree = runGit(['mktree'], `100644 blob ${blob}\t.gitattributes\n`);
  const baseSha = runGit(['commit-tree', tree, '-m', 'Synthetic base']);
  const objectDirectory = join(gitDir, 'objects');

  fixture = await startSnapshotAdmissionFixture();
  const seed = await fixture.seedBinding();
  const headSha = 'a'.repeat(40);
  const makeFile = (filename, previousFilename) => {
    const content = `synthetic ${filename}\n`;
    const bytes = Buffer.from(content);
    return {
      filename,
      status: previousFilename ? 'renamed' : 'modified',
      sha: createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex'),
      ...(previousFilename ? { previousFilename } : {}),
      additions: 2,
      deletions: 1,
      changes: 3,
      content,
    };
  };
  const files = [
    makeFile('docs/history.md', 'vendor/pnpm-lock.yaml'),
    makeFile('gen/build.ts'),
    makeFile('src/main.ts'),
    makeFile('vendor/lib.ts'),
  ];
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
    files,
    diff: 'synthetic diff\n',
  };
  const snapshotHash = digest(JSON.stringify(capture));
  const request = {
    repositoryId: seed.repositoryId,
    app: 'review',
    pullNumber: 7,
    expectedHeadSha: headSha,
  };
  const captureFactory = () => ({
    capture: async () => ({
      snapshot: { ...capture, contentHash: snapshotHash },
      pullRequest: {
        title: 'Fixture',
        authorLogin: 'author',
        baseRef: 'main',
        headRef: 'topic',
        state: 'open',
      },
    }),
    close() {},
  });
  await fixture.postgres.admin.query(
    `GRANT SELECT, INSERT ON ${fixture.table('review_run_file_analysis')} TO snapshot_admission_service`,
  );

  const password = randomUUID();
  await fixture.postgres.admin.query(
    `CREATE ROLE file_analysis_fixture LOGIN PASSWORD '${password}'`,
  );
  await fixture.postgres.admin.query(
    `GRANT USAGE ON SCHEMA "${fixture.schema}" TO file_analysis_fixture`,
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
  ]) {
    await fixture.postgres.admin.query(
      `GRANT SELECT ON ${fixture.table(table)} TO file_analysis_fixture`,
    );
  }
  await fixture.postgres.admin.query(
    `GRANT SELECT, INSERT ON ${fixture.table('review_run_file_analysis')} TO file_analysis_fixture`,
  );
  const privileges = await fixture.postgres.admin.query(
    `SELECT has_table_privilege('file_analysis_fixture', $1, 'SELECT') AS can_read,
      has_table_privilege('file_analysis_fixture', $1, 'INSERT') AS can_insert,
      has_table_privilege('file_analysis_fixture', $1, 'UPDATE,DELETE,TRUNCATE') AS can_mutate`,
    [fixture.table('review_run_file_analysis')],
  );
  assert.deepEqual(privileges.rows[0], { can_read: true, can_insert: true, can_mutate: false });
  const url = new URL('postgresql://localhost/postgres');
  url.username = 'file_analysis_fixture';
  url.password = password;
  url.searchParams.set('host', String(fixture.postgres.worker.options.host));
  url.searchParams.set('port', String(fixture.postgres.worker.options.port));
  const options = { connectionString: url.toString(), schema: fixture.schema };
  database = openFileAnalysisFixtureDatabase(options);
  reader = await openAdmittedCaptureReader(options);
  const service = createAdmittedFileAnalysis(database, reader, objectDirectory);
  const rubric = {
    method: 'weighted-sum-v1',
    version: 'fixture-1',
    areaWeights: CHANGED_AREAS.map((area) => ({ area, weight: 1 })),
    perChangedLine: 2,
    sensitivityWeights: [{ key: 'ordinary', weight: 3 }],
  };
  const policy = {
    baseSha,
    policyDigest: 'b'.repeat(64),
    mandatoryAgents: ['policy-required'],
    floorAgents: ['floor-agent'],
    sensitivity: 'ordinary',
    rubric,
  };
  const configuration = {
    tenantId: seed.tenantId,
    schema: fixture.schema,
    connectionString: fixture.serviceConnectionString,
  };
  admissionDatabase = openFileAnalysisFixtureDatabase(configuration);
  const admission = createSnapshotAdmissionServiceInternal(
    configuration,
    admissionDatabase,
    captureFactory,
  );
  const facts = {
    context: { risk: 'low' },
    conditions: { 'generated-reviewer': { paths: ['gen/**'] } },
  };
  // A different valid pool, a plain database and a mismatched schema all fail before admission.
  for (const [target, pool] of [
    [configuration, database],
    [configuration, fixture.database],
    [{ ...configuration, schema: 'public' }, admissionDatabase],
  ]) {
    await assert.rejects(
      createSnapshotAdmissionServiceInternal(target, pool, captureFactory).admitAndPlanReview(
        request,
        { reader, objectDirectory, policy, facts },
      ),
      { reason: 'configuration' },
    );
  }
  assert.throws(() => createAdmittedFileAnalysis(fixture.database, reader, objectDirectory), {
    reason: 'invalid_input',
  });
  const plan = await admission.admitAndPlanReview(request, {
    reader,
    objectDirectory,
    policy,
    facts,
  });
  const { admission: receipt, analysis: result, floor } = plan;
  const key = { tenantId: seed.tenantId, runId: receipt.runId, expectedHeadSha: headSha };
  assert.deepEqual(plan.optionalPaths, ['docs/history.md', 'src/main.ts']);
  assert.deepEqual(
    plan.required.map(({ agent }) => agent),
    floor.mandatoryAgents,
  );
  assert.deepEqual(
    plan.required.find(({ agent }) => agent === 'supply-shield'),
    {
      agent: 'supply-shield',
      snapshotId: receipt.snapshotId,
      headSha,
      paths: result.selection.routingPaths,
    },
  );
  await assert.rejects(
    admission.admitAndPlanReview(
      { ...request, app: 'planner' },
      { reader, objectDirectory, policy, facts },
    ),
  );
  for (const agent of ['floor-agent', 'policy-required', 'supply-shield', 'generated-reviewer'])
    assert.ok(floor.mandatoryAgents.includes(agent));
  const attributes = await captureBaseReviewFileAttributes(objectDirectory, {
    repositoryId: seed.githubRepositoryId,
    baseSha,
    headSha,
    contentHash: snapshotHash,
    files,
  });
  const { contentHash: attributesHash, ...attributesRecord } = attributes;
  assert.equal(attributesHash, digest(JSON.stringify(attributesRecord)));
  assert.equal(result.baseSha, baseSha);
  assert.equal(result.snapshotHash, snapshotHash);
  assert.equal(result.attributesHash, attributesHash);
  assert.equal(result.gitVersion, runGit(['--version']));
  assert.equal(result.policyDigest, policy.policyDigest);
  assert.deepEqual(result.selection.optionalPaths, ['docs/history.md', 'src/main.ts']);
  assert.deepEqual(result.selection.excludedFiles, [
    { path: 'gen/build.ts', reasons: ['linguist-generated'] },
    { path: 'vendor/lib.ts', reasons: ['linguist-vendored'] },
    { path: 'vendor/pnpm-lock.yaml', reasons: ['linguist-vendored'] },
  ]);
  assert.deepEqual(result.selection.lockfilePaths, ['vendor/pnpm-lock.yaml']);
  assert.deepEqual(result.selection.requiredAgents, [
    'floor-agent',
    'policy-required',
    'supply-shield',
  ]);
  const paths = [
    'docs/history.md',
    'gen/build.ts',
    'src/main.ts',
    'vendor/lib.ts',
    'vendor/pnpm-lock.yaml',
  ];
  assert.deepEqual(result.selection.routingPaths, paths);
  assert.deepEqual(
    result.risk,
    scoreDiffRisk({ paths, changedLines: 12, sensitivity: 'ordinary' }, rubric),
  );
  const rows = await database.transaction(seed.tenantId, (tx) =>
    tx.query(
      'SELECT snapshot_id, head_sha, input_digest, analysis FROM review_run_file_analysis WHERE tenant_id=$1 AND review_run_id=$2',
      [seed.tenantId, receipt.runId],
    ),
  );
  assert.equal(rows.rowCount, 1);
  assert.equal(rows.rows[0].snapshot_id, receipt.snapshotId);
  assert.equal(rows.rows[0].head_sha, headSha);
  const admitted = await reader.read(key);
  const inputDigest = digest(
    canonical({
      version: 'ctr-admitted-file-analysis-v1',
      key,
      policy,
      binding: admitted.binding,
      snapshotHash,
      attributesHash,
      gitVersion: attributes.gitVersion,
      selectionVersion: attributes.selectionVersion,
    }),
  );
  assert.equal(rows.rows[0].input_digest, inputDigest);
  assert.deepEqual(rows.rows[0].analysis, result);
  assert.deepEqual(await service.load(key, policy), result);
  await assert.rejects(service.load(key, { ...policy, policyDigest: 'c'.repeat(64) }));
  await assert.rejects(service.load({ ...key, tenantId: randomUUID() }, policy));
  const crossTenantRows = await database.transaction(randomUUID(), (tx) =>
    tx.query('SELECT * FROM review_run_file_analysis'),
  );
  assert.equal(crossTenantRows.rowCount, 0);
  // An operator can move a verified object cache without changing the analysis.
  const relocated = join(directory, 'relocated-objects');
  await rename(objectDirectory, relocated);
  const replay = createAdmittedFileAnalysis(database, reader, relocated);
  assert.deepEqual(await replay.load(key, policy), result);
} finally {
  try {
    await reader?.close();
  } finally {
    try {
      try {
        await database?.close();
      } finally {
        await admissionDatabase?.close();
      }
    } finally {
      try {
        await fixture?.close();
      } finally {
        await rm(directory, { recursive: true, force: true });
      }
    }
  }
}
process.stdout.write('admitted file analysis passed\n');
