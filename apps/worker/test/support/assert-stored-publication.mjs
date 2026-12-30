import assert from 'node:assert/strict';

/** Assert the independently stored publication fields against an admitted PR identity. */
export function assertStoredPublication(evidence, expected) {
  assert.ok(evidence && typeof evidence === 'object', 'stored evidence is missing');
  assert.ok(evidence.input_document && typeof evidence.input_document === 'object');
  assert.ok(evidence.outcome && typeof evidence.outcome === 'object');
  const input = evidence.input_document;
  const outcome = evidence.outcome;
  const publication = outcome.publication;
  assert.ok(publication && typeof publication === 'object', 'stored publication is missing');
  assert.ok(publication.review && typeof publication.review === 'object');
  assert.ok(publication.check && typeof publication.check === 'object');

  assert.equal(evidence.tenant_id, expected.tenantId);
  assert.equal(evidence.review_run_id, expected.runId);
  assert.equal(evidence.head_sha, expected.headSha);
  assert.equal(input.tenantId, expected.tenantId);
  assert.equal(input.repository, expected.repository);
  assert.equal(input.pullRequestNumber, expected.pullRequestNumber);
  assert.equal(input.headSha, expected.headSha);
  assert.equal(publication.runId, expected.runId);
  assert.equal(publication.repository, expected.repository);
  assert.equal(publication.pullRequestNumber, expected.pullRequestNumber);
  assert.equal(publication.headSha, expected.headSha);
  assert.equal(publication.review.event, 'COMMENT');
  assert.equal(publication.review.commit_id, expected.headSha);
  assert.equal(publication.check.head_sha, expected.headSha);
  assert.equal(publication.dryRun, true);
  assert.deepEqual(publication.writes, []);
}
