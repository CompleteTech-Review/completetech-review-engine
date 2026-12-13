import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { verifyTelemetryStructure } from './verify.mjs';

const complete = JSON.parse(readFileSync(new URL('./complete.json', import.meta.url), 'utf8'));
const verifier = fileURLToPath(new URL('./verify.mjs', import.meta.url));
const accepted = { mode: 'synthetic', ok: true, diagnostics: [] };

test('accepts the bundled synthetic capture', () => {
  assert.deepEqual(verifyTelemetryStructure(complete), accepted);
});

test('accepts changed usage when the log, span and histogram agree', () => {
  const bundle = structuredClone(complete);
  bundle.logs[1].attributes.input_tokens += 5;
  bundle.spans[1].attributes['gen_ai.usage.input_tokens'] += 5;
  bundle.histograms[0].value += 5;

  assert.deepEqual(verifyTelemetryStructure(bundle), accepted);
});

const invalidCases = [
  [
    'missing log',
    'logs',
    (bundle) => {
      bundle.logs.pop();
    },
  ],
  [
    'log with an invalid timestamp',
    'logs',
    (bundle) => {
      bundle.logs[0].timestamp = 'fixture-time';
    },
  ],
  [
    'log with non-scalar attributes',
    'logs',
    (bundle) => {
      bundle.logs[1].attributes.input_tokens = [3];
    },
  ],
  [
    'out-of-order events',
    'logs',
    (bundle) => {
      bundle.logs.reverse();
    },
  ],
  [
    'duplicate event',
    'logs',
    (bundle) => {
      bundle.logs[1].event = bundle.logs[0].event;
    },
  ],
  [
    'missing span',
    'spans',
    (bundle) => {
      bundle.spans.pop();
    },
  ],
  [
    'unclosed span',
    'spans',
    (bundle) => {
      bundle.spans[1].ended = false;
    },
  ],
  [
    'logs attributed to different runs',
    'logs',
    (bundle) => {
      bundle.logs[2].runId =
        bundle.logs[0].runId === '1'.repeat(32) ? '2'.repeat(32) : '1'.repeat(32);
    },
  ],
  [
    'span attributed to a different tenant',
    'spans',
    (bundle) => {
      bundle.spans[1].attributes['ctr.tenant_id'] = 'other-synthetic-tenant';
    },
  ],
  [
    'nonfinite counter value',
    'counters',
    (bundle) => {
      bundle.counters[0].value = Number.POSITIVE_INFINITY;
    },
  ],
  [
    'histogram total that disagrees with token counts',
    'histograms',
    (bundle) => {
      bundle.histograms[0].value += 1;
    },
  ],
  [
    'mode claiming runtime verification',
    '$',
    (bundle) => {
      bundle.mode = 'runtime_verified';
    },
  ],
  [
    'undeclared evidence metadata',
    '$',
    (bundle) => {
      bundle.evidenceLevel = 'test_reproduced';
    },
  ],
];

for (const [label, section, change] of invalidCases) {
  test('rejects ' + label, () => {
    const bundle = structuredClone(complete);
    change(bundle);

    const result = verifyTelemetryStructure(bundle);
    assert.equal(result.mode, 'synthetic');
    assert.equal(result.ok, false);
    assert.ok(
      result.diagnostics.some(({ path }) => path === section || path.startsWith(section + '[')),
    );
  });
}

function runVerifier(args, expectedStatus) {
  const result = spawnSync(process.execPath, [verifier, ...args], {
    encoding: 'utf8',
    env: {},
    timeout: 5000,
  });
  assert.ifError(result.error);
  assert.equal(result.status, expectedStatus);
  return result;
}

test('CLI accepts the bundled fixture and the same capture supplied as a local file', (t) => {
  const sandbox = mkdtempSync(join(tmpdir(), 'signalwatch-fixture-'));
  t.after(() => rmSync(sandbox, { recursive: true }));
  const samplePath = join(sandbox, 'copy.json');
  writeFileSync(samplePath, JSON.stringify(complete));

  assert.deepEqual(JSON.parse(runVerifier([], 0).stdout), accepted);
  assert.deepEqual(JSON.parse(runVerifier([samplePath], 0).stdout), accepted);
});

test('CLI distinguishes invalid structure from invalid JSON without echoing input data', (t) => {
  const sandbox = mkdtempSync(join(tmpdir(), 'signalwatch-fixture-'));
  t.after(() => rmSync(sandbox, { recursive: true }));
  const samplePath = join(sandbox, 'invalid.json');
  const sentinel = 'synthetic-input-marker';
  const inputs = [
    [JSON.stringify({ ...complete, mode: sentinel }), 1],
    ['{"mode":"' + sentinel, 2],
  ];

  for (const [source, expectedStatus] of inputs) {
    writeFileSync(samplePath, source);
    const { stdout, stderr } = runVerifier([samplePath], expectedStatus);
    const result = JSON.parse(stdout);
    assert.equal(result.mode, 'synthetic');
    assert.equal(result.ok, false);
    assert.ok(result.diagnostics.length > 0);
    assert.ok(!(stdout + stderr).includes(sentinel));
  }
});
