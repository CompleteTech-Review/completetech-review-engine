import assert from 'node:assert/strict';
import { describe, it } from 'vitest';
import { assertStoredPublication } from './support/assert-stored-publication.mjs';

const expected = {
  tenantId: 'tenant-1',
  repository: 'example/repo',
  pullRequestNumber: 7,
  runId: 'run-1',
  headSha: 'a'.repeat(40),
};

function stored() {
  return {
    tenant_id: expected.tenantId,
    review_run_id: expected.runId,
    head_sha: expected.headSha,
    input_document: { ...expected },
    outcome: {
      publication: {
        runId: expected.runId,
        repository: expected.repository,
        pullRequestNumber: expected.pullRequestNumber,
        headSha: expected.headSha,
        review: { event: 'COMMENT', commit_id: expected.headSha },
        check: { head_sha: expected.headSha },
        dryRun: true,
        writes: [],
      },
    },
  };
}

type StoredEvidence = ReturnType<typeof stored>;

describe('assertStoredPublication', () => {
  it('accepts the complete stored identity and dry-run publication', () => {
    assert.doesNotThrow(() => assertStoredPublication(stored(), expected));
  });

  it.each([
    ['tenant', (value: StoredEvidence) => (value.tenant_id = 'other-tenant')],
    ['stored run', (value: StoredEvidence) => (value.review_run_id = 'other-run')],
    [
      'repository',
      (value: StoredEvidence) => (value.outcome.publication.repository = 'other/repo'),
    ],
    ['pull request', (value: StoredEvidence) => (value.outcome.publication.pullRequestNumber = 8)],
    ['run', (value: StoredEvidence) => (value.outcome.publication.runId = 'other-run')],
    [
      'workflow input head',
      (value: StoredEvidence) => (value.input_document.headSha = 'b'.repeat(40)),
    ],
    [
      'publication head',
      (value: StoredEvidence) => (value.outcome.publication.headSha = 'b'.repeat(40)),
    ],
    [
      'review commit',
      (value: StoredEvidence) => (value.outcome.publication.review.commit_id = 'b'.repeat(40)),
    ],
    [
      'aggregate check head',
      (value: StoredEvidence) => (value.outcome.publication.check.head_sha = 'b'.repeat(40)),
    ],
  ])('rejects a swapped %s', (_field, mutate: (value: StoredEvidence) => void) => {
    const value = stored();
    mutate(value);
    assert.throws(() => assertStoredPublication(value, expected));
  });

  it.each([
    ['evidence', undefined],
    ['input payload', { ...stored(), input_document: undefined }],
    ['outcome', { ...stored(), outcome: undefined }],
    ['publication', { ...stored(), outcome: {} }],
    [
      'review payload',
      {
        ...stored(),
        outcome: { publication: { ...stored().outcome.publication, review: undefined } },
      },
    ],
    [
      'check payload',
      {
        ...stored(),
        outcome: { publication: { ...stored().outcome.publication, check: undefined } },
      },
    ],
  ])('rejects missing %s payloads', (_field, value: unknown) => {
    assert.throws(() => assertStoredPublication(value, expected));
  });
});
