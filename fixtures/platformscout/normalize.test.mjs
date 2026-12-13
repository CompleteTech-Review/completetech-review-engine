import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import process from 'node:process';
import test from 'node:test';
import { fileURLToPath, URL } from 'node:url';
import { normalizeCompatibilityObservations } from './normalize.mjs';

const target = {
  os: 'petal-os',
  osVersion: 'R2.1',
  architecture: 'orbit-64',
  toolchain: 'pine-kit',
  toolchainVersion: 'V3.0',
  capability: 'symbol-index',
};

function normalize(...observations) {
  return normalizeCompatibilityObservations({ schemaVersion: 1, observations });
}

function fixturePath(name) {
  return fileURLToPath(new URL(name, import.meta.url));
}

function runCli(...args) {
  return spawnSync(process.execPath, [fixturePath('normalize.mjs'), ...args], {
    encoding: 'utf8',
  });
}

test('empty input yields no observations, with a static ceiling and no CI evidence', () => {
  assert.deepEqual(normalize(), {
    schemaVersion: 1,
    agent: 'platform-scout',
    synthetic: true,
    maxEvidenceLevel: 'static_tool',
    ciEvidence: 'none',
    observations: [],
  });
});

test('normalizes labels and status while preserving the case of each version', () => {
  const result = normalize({
    os: ' Petal __ OS ',
    osVersion: ' R2.1 ',
    architecture: 'Orbit\t_64',
    toolchain: '  PINE--Kit',
    toolchainVersion: ' V3.0\t',
    capability: 'SYMBOL Index ',
    status: ' SuPpOrTeD ',
  });

  assert.deepEqual(result.observations, [
    { ...target, status: 'supported', observedStatuses: ['supported'] },
  ]);
});

test('input order and repeated aliases produce identical bytes and leave input intact', () => {
  const input = {
    schemaVersion: 1,
    observations: [
      { ...target, os: 'tulip-os', status: 'supported' },
      { ...target, status: 'unsupported' },
      { ...target, status: 'supported' },
      { ...target, status: 'unknown' },
    ],
  };
  const snapshot = JSON.stringify(input);
  const result = normalizeCompatibilityObservations(input);
  const [tulip, unsupported, supported, unknown] = input.observations;
  const replay = normalize(
    unknown,
    supported,
    unsupported,
    tulip,
    { ...supported, os: ' Petal_OS ', status: 'SUPPORTED' },
    { ...unsupported },
  );

  assert.equal(JSON.stringify(input), snapshot);
  assert.equal(JSON.stringify(replay), JSON.stringify(result));
  assert.deepEqual(result.observations, [
    {
      ...target,
      status: 'conflicting',
      observedStatuses: ['supported', 'unknown', 'unsupported'],
    },
    {
      ...target,
      os: 'tulip-os',
      status: 'supported',
      observedStatuses: ['supported'],
    },
  ]);
});

test('reports unknown only when observed and retains determinate results beside unknown', () => {
  const result = normalize(
    { ...target, status: 'unknown' },
    { ...target, capability: 'source-map', status: 'unknown' },
    { ...target, capability: 'source-map', status: 'supported' },
    { ...target, capability: 'debug-info', status: 'unknown' },
    { ...target, capability: 'debug-info', status: 'unsupported' },
  );

  assert.deepEqual(result.observations, [
    {
      ...target,
      capability: 'debug-info',
      status: 'unsupported',
      observedStatuses: ['unknown', 'unsupported'],
    },
    {
      ...target,
      capability: 'source-map',
      status: 'supported',
      observedStatuses: ['supported', 'unknown'],
    },
    { ...target, status: 'unknown', observedStatuses: ['unknown'] },
  ]);
});

test('keeps separate target tuples and sorts by fields using codepoint order', () => {
  const result = normalize(
    { ...target, status: 'supported' },
    { ...target, toolchainVersion: 'v3.0', status: 'unsupported' },
    { ...target, toolchain: 'elm-kit', status: 'unsupported' },
    { ...target, osVersion: 'R10', status: 'unsupported' },
    { ...target, architecture: 'orbit-32', status: 'unsupported' },
  );

  assert.deepEqual(result.observations, [
    {
      ...target,
      osVersion: 'R10',
      status: 'unsupported',
      observedStatuses: ['unsupported'],
    },
    {
      ...target,
      architecture: 'orbit-32',
      status: 'unsupported',
      observedStatuses: ['unsupported'],
    },
    {
      ...target,
      toolchain: 'elm-kit',
      status: 'unsupported',
      observedStatuses: ['unsupported'],
    },
    { ...target, status: 'supported', observedStatuses: ['supported'] },
    {
      ...target,
      toolchainVersion: 'v3.0',
      status: 'unsupported',
      observedStatuses: ['unsupported'],
    },
  ]);
});

test('rejects malformed envelopes and attempts to supply CI evidence', () => {
  const invalid = [
    null,
    [],
    {},
    { schemaVersion: 2, observations: [] },
    { schemaVersion: '1', observations: [] },
    { schemaVersion: 1, observations: {} },
    { schemaVersion: 1, observations: [], ciEvidence: 'runtime_verified' },
  ];

  for (const value of invalid) {
    assert.throws(() => normalizeCompatibilityObservations(value), TypeError);
  }
});

test('rejects malformed observations and attempts to raise their evidence level', () => {
  const valid = { ...target, status: 'supported' };
  const invalid = [
    null,
    [],
    { os: target.os, status: 'supported' },
    { ...valid, architecture: 64 },
    { ...valid, platform: 'petal-os' },
    { ...valid, capability: 'symbol/index' },
    { ...valid, toolchainVersion: ' ' },
    { ...valid, status: 'passed on my machine' },
    { ...valid, status: 'conflicting' },
    { ...valid, evidenceLevel: 'test_reproduced' },
  ];

  for (const observation of invalid) {
    assert.throws(() => normalize(valid, observation), TypeError);
  }
});

test('CLI matches the serialized golden output byte for byte', () => {
  const expected = JSON.parse(readFileSync(fixturePath('expected.json'), 'utf8'));
  const result = runCli(fixturePath('observations.json'));
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, '');
  assert.equal(result.stdout, JSON.stringify(expected, null, 2) + '\n');
});

test('CLI rejects malformed JSON and invalid envelopes without writing partial output', () => {
  for (const path of [fileURLToPath(import.meta.url), fixturePath('expected.json')]) {
    const result = runCli(path);
    assert.equal(result.status, 1);
    assert.equal(result.stdout, '');
    assert.ok(result.stderr.trim());
  }
});

test('CLI rejects missing or extra positional arguments', () => {
  const path = fixturePath('observations.json');
  for (const args of [[], [path, path]]) {
    const result = runCli(...args);
    assert.equal(result.status, 2);
    assert.equal(result.stdout, '');
    assert.ok(result.stderr.trim());
  }
});
