import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { compareTraceability } from './compare.mjs';

const libraryHolds = JSON.parse(
  readFileSync(new URL('./library-holds.json', import.meta.url), 'utf8'),
);
const expected = {
  requirements: {
    referenced: ['FIC-REQ-HOLD', 'FIC-REQ-QUEUE'],
    missing: ['FIC-REQ-EXPIRY'],
    unknown: ['FIC-REQ-RENEWAL'],
  },
  criteria: {
    linked: [
      { requirementId: 'FIC-REQ-HOLD', criterionId: 'AC-REQUEST' },
      { requirementId: 'FIC-REQ-QUEUE', criterionId: 'AC-ORDER' },
    ],
    unlinked: [
      { requirementId: 'FIC-REQ-EXPIRY', criterionId: 'AC-NOTICE' },
      { requirementId: 'FIC-REQ-EXPIRY', criterionId: 'AC-RELEASE' },
      { requirementId: 'FIC-REQ-HOLD', criterionId: 'AC-DUPLICATE' },
    ],
    unresolved: [
      { requirementId: 'FIC-REQ-HOLD', criterionId: 'AC-ORDER', reason: 'unknown-criterion' },
      {
        requirementId: 'FIC-REQ-RENEWAL',
        criterionId: 'AC-REQUEST',
        reason: 'unknown-requirement',
      },
    ],
  },
};

test('reports the fictional library-holds fixture as expected', () => {
  assert.deepEqual(compareTraceability(libraryHolds), expected);
});

test('produces the same report after reordering and repeating trace rows', () => {
  const reordered = {
    requirements: libraryHolds.requirements.toReversed().map(({ id, criterionIds }) => ({
      id,
      criterionIds: criterionIds.toReversed(),
    })),
    traces: [...libraryHolds.traces.toReversed(), ...libraryHolds.traces],
  };
  assert.deepEqual(compareTraceability(reordered), expected);
});

test('scopes criteria by requirement and compares both IDs exactly', () => {
  const input = {
    requirements: [
      { id: 'FIC-REQ-A', criterionIds: ['AC-COMMON'] },
      { id: 'FIC-REQ-B', criterionIds: ['AC-COMMON'] },
    ],
    traces: [
      { requirementId: 'FIC-REQ-B', criterionId: 'AC-COMMON' },
      { requirementId: 'FIC-REQ-A', criterionId: 'AC-common' },
      { requirementId: 'fic-req-b', criterionId: 'AC-COMMON' },
    ],
  };
  assert.deepEqual(compareTraceability(input), {
    requirements: {
      referenced: ['FIC-REQ-A', 'FIC-REQ-B'],
      missing: [],
      unknown: ['fic-req-b'],
    },
    criteria: {
      linked: [{ requirementId: 'FIC-REQ-B', criterionId: 'AC-COMMON' }],
      unlinked: [{ requirementId: 'FIC-REQ-A', criterionId: 'AC-COMMON' }],
      unresolved: [
        { requirementId: 'FIC-REQ-A', criterionId: 'AC-common', reason: 'unknown-criterion' },
        { requirementId: 'fic-req-b', criterionId: 'AC-COMMON', reason: 'unknown-requirement' },
      ],
    },
  });
});

test('reports an empty comparison', () => {
  assert.deepEqual(compareTraceability({ requirements: [], traces: [] }), {
    requirements: { referenced: [], missing: [], unknown: [] },
    criteria: { linked: [], unlinked: [], unresolved: [] },
  });
});

test('reports missing requirements and criteria when there are no trace rows', () => {
  const requirements = [{ id: 'FIC-REQ-SHELF', criterionIds: ['AC-LABEL'] }];
  assert.deepEqual(compareTraceability({ requirements, traces: [] }), {
    requirements: { referenced: [], missing: ['FIC-REQ-SHELF'], unknown: [] },
    criteria: {
      linked: [],
      unlinked: [{ requirementId: 'FIC-REQ-SHELF', criterionId: 'AC-LABEL' }],
      unresolved: [],
    },
  });
});

test('reports unknown trace rows when there are no requirement definitions', () => {
  const traces = [{ requirementId: 'FIC-REQ-SHELF', criterionId: 'AC-LABEL' }];
  assert.deepEqual(compareTraceability({ requirements: [], traces }), {
    requirements: { referenced: [], missing: [], unknown: ['FIC-REQ-SHELF'] },
    criteria: {
      linked: [],
      unlinked: [],
      unresolved: [
        { requirementId: 'FIC-REQ-SHELF', criterionId: 'AC-LABEL', reason: 'unknown-requirement' },
      ],
    },
  });
});

test('rejects malformed fixture input', () => {
  const invalid = [
    null,
    { requirements: [], traces: {} },
    { requirements: [null], traces: [] },
    { requirements: [{ id: 'FIC-REQ-SHELF', criterionIds: [] }], traces: [] },
    { requirements: [{ id: '', criterionIds: ['AC-LABEL'] }], traces: [] },
    { requirements: [{ id: 'FIC-REQ-SHELF', criterionIds: [' AC-LABEL'] }], traces: [] },
    { requirements: [], traces: [{ requirementId: 'FIC-REQ-SHELF', criterionId: 1 }] },
  ];
  for (const input of invalid) {
    assert.throws(() => compareTraceability(input), TypeError);
  }
});

test('rejects duplicate requirements and criteria in the specification', () => {
  const shelf = { id: 'FIC-REQ-SHELF', criterionIds: ['AC-LABEL'] };
  assert.throws(() => compareTraceability({ requirements: [shelf, shelf], traces: [] }), TypeError);
  assert.throws(
    () =>
      compareTraceability({
        requirements: [{ id: shelf.id, criterionIds: ['AC-LABEL', 'AC-LABEL'] }],
        traces: [],
      }),
    TypeError,
  );
});

test('prints the golden report when the fixture runs from the command line', () => {
  const main = fileURLToPath(new URL('./compare.mjs', import.meta.url));
  const stdout = execFileSync(process.execPath, [main], { encoding: 'utf8', env: {} });
  assert.deepEqual(JSON.parse(stdout), expected);
});
