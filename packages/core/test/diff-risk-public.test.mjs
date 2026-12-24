import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CHANGED_AREAS, scoreDiffRisk } from '@ctr/core';

test('built package entry exposes the replayable offline scorer', () => {
  const rubric = {
    method: 'weighted-sum-v1',
    version: 'example-1',
    areaWeights: CHANGED_AREAS.map((area) => ({
      area,
      weight: area === 'documentation' ? 3 : 0,
    })),
    perChangedLine: 2,
    sensitivityWeights: [{ key: 'ordinary', weight: 1 }],
  };
  const record = scoreDiffRisk(
    { paths: ['notes/guide.md'], changedLines: 4, sensitivity: 'ordinary' },
    rubric,
  );
  assert.equal(record.score, 12);
  assert.deepEqual(scoreDiffRisk(record.inputs, record.rubric), record);
});
