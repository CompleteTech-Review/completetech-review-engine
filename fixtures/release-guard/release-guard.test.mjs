import assert from 'node:assert/strict';
import test from 'node:test';
import { checkRelease } from './check-release.mjs';

function snapshot(version, overrides = {}) {
  return {
    version,
    api: { getWidget: '() => Widget' },
    exports: { formatWidget: 'format.mjs' },
    schema: { name: { type: 'string', required: true } },
    ...overrides,
  };
}

function migrationEntry(surface, target) {
  return {
    surface,
    target,
    impact: 'The mock Widget client must update its contract.',
    steps: 'Update the local Widget adapter and regenerate its sample payload.',
    rollback: 'Restore the previous Widget adapter and its saved sample payload.',
  };
}

function migrationNote(entries, { from = '1.4.2', to = '2.0.0' } = {}) {
  return { from, to, entries };
}

function findingCodes(result) {
  return result.findings.map(({ code }) => code);
}

test('accepts a patch with an unchanged public contract and no migration note', () => {
  const result = checkRelease(snapshot('1.4.2'), snapshot('1.4.3'));

  assert.equal(result.status, 'accepted');
  assert.equal(result.declaredBump, 'patch');
  assert.equal(result.requiredBump, 'patch');
  assert.deepEqual(result.changes, []);
  assert.deepEqual(result.findings, []);
});

test('accepts additive API, export and optional schema changes in a minor release', () => {
  const previous = snapshot('1.9.0');
  const candidate = snapshot('1.10.0', {
    api: {
      listWidgets: '() => Widget[]',
      createWidget: '(name: string) => Widget',
      ...previous.api,
    },
    exports: { ...previous.exports, listWidgets: 'list.mjs' },
    schema: { ...previous.schema, alias: { type: 'string', required: false } },
  });
  const result = checkRelease(previous, candidate);

  assert.equal(result.status, 'accepted');
  assert.equal(result.declaredBump, 'minor');
  assert.equal(result.requiredBump, 'minor');
  assert.deepEqual(result.findings, []);
  assert.deepEqual(result.changes, [
    { surface: 'api', target: 'createWidget', kind: 'added', breaking: false },
    { surface: 'api', target: 'listWidgets', kind: 'added', breaking: false },
    { surface: 'exports', target: 'listWidgets', kind: 'added', breaking: false },
    { surface: 'schema', target: 'alias', kind: 'added', breaking: false },
  ]);
});

test('requires a minor bump for an optional field added in a patch release', () => {
  const previous = snapshot('1.4.2');
  const candidate = snapshot('1.4.3', {
    schema: { ...previous.schema, alias: { type: 'string', required: false } },
  });
  const result = checkRelease(previous, candidate);

  assert.equal(result.status, 'revisions_required');
  assert.equal(result.declaredBump, 'patch');
  assert.equal(result.requiredBump, 'minor');
  assert.deepEqual(findingCodes(result), ['insufficient-version-bump']);
});

test('accepts a major release with an exact-pair note for every breaking change', () => {
  const candidate = snapshot('2.0.0', {
    api: { getWidget: '(name: string) => Widget' },
    exports: {},
    schema: {
      name: { type: 'number', required: true },
      id: { type: 'string', required: true },
    },
  });
  const note = migrationNote([
    migrationEntry('schema', 'name'),
    migrationEntry('exports', 'formatWidget'),
    migrationEntry('schema', 'id'),
    migrationEntry('api', 'getWidget'),
  ]);
  const result = checkRelease(snapshot('1.4.2'), candidate, note);

  assert.equal(result.status, 'accepted');
  assert.equal(result.declaredBump, 'major');
  assert.equal(result.requiredBump, 'major');
  assert.deepEqual(result.findings, []);
  assert.deepEqual(result.changes, [
    { surface: 'api', target: 'getWidget', kind: 'changed', breaking: true },
    { surface: 'exports', target: 'formatWidget', kind: 'removed', breaking: true },
    { surface: 'schema', target: 'id', kind: 'added', breaking: true },
    { surface: 'schema', target: 'name', kind: 'changed', breaking: true },
  ]);
});

test('a complete migration note cannot substitute for a required major bump', () => {
  const candidate = snapshot('1.5.0', { exports: {} });
  const note = migrationNote([migrationEntry('exports', 'formatWidget')], { to: '1.5.0' });
  const result = checkRelease(snapshot('1.4.2'), candidate, note);

  assert.equal(result.status, 'revisions_required');
  assert.equal(result.requiredBump, 'major');
  assert.deepEqual(findingCodes(result), ['insufficient-version-bump']);
});

test('requires a migration note even when the version uses a major bump', () => {
  const result = checkRelease(snapshot('1.4.2'), snapshot('2.0.0', { exports: {} }));

  assert.equal(result.status, 'revisions_required');
  assert.equal(result.declaredBump, 'major');
  assert.deepEqual(findingCodes(result), ['migration-note-missing']);
});

test('requires the migration note to name both exact versions', () => {
  for (const versions of [{ from: '1.4.1' }, { to: '2.0.1' }]) {
    const note = migrationNote([migrationEntry('exports', 'formatWidget')], versions);
    const result = checkRelease(snapshot('1.4.2'), snapshot('2.0.0', { exports: {} }), note);

    assert.equal(result.status, 'revisions_required');
    assert.deepEqual(findingCodes(result), ['migration-note-version-mismatch']);
  }
});

test('requires a separate note entry for every breaking target on its own surface', () => {
  const candidate = snapshot('2.0.0', { api: {}, exports: {} });
  const note = migrationNote([
    migrationEntry('exports', 'formatWidget'),
    migrationEntry('exports', 'getWidget'),
  ]);
  const result = checkRelease(snapshot('1.4.2'), candidate, note);

  assert.equal(result.status, 'revisions_required');
  assert.deepEqual(findingCodes(result), ['migration-note-entry-missing']);
  assert.equal(result.findings[0].surface, 'api');
  assert.equal(result.findings[0].target, 'getWidget');
});

test('requires nonblank impact, migration steps and rollback instructions', () => {
  for (const field of ['impact', 'steps', 'rollback']) {
    const entry = { ...migrationEntry('exports', 'formatWidget'), [field]: '  \n' };
    const note = migrationNote([entry]);
    const result = checkRelease(snapshot('1.4.2'), snapshot('2.0.0', { exports: {} }), note);

    assert.equal(result.status, 'revisions_required', field);
    assert.deepEqual(findingCodes(result), ['migration-note-entry-incomplete'], field);
  }
});

test('flags duplicate entries for a breaking target', () => {
  const entry = migrationEntry('exports', 'formatWidget');
  const note = migrationNote([entry, { ...entry, steps: 'Use the alternate local adapter.' }]);
  const result = checkRelease(snapshot('1.4.2'), snapshot('2.0.0', { exports: {} }), note);

  assert.equal(result.status, 'revisions_required');
  assert.deepEqual(findingCodes(result), ['migration-note-entry-duplicate']);
  assert.equal(result.findings[0].target, 'formatWidget');
});

test('rejects both equal and backward versions for an unchanged contract', () => {
  for (const version of ['1.4.2', '1.4.1', '1.3.99']) {
    const result = checkRelease(snapshot('1.4.2'), snapshot(version));

    assert.equal(result.status, 'revisions_required', version);
    assert.equal(result.declaredBump, null, version);
    assert.deepEqual(findingCodes(result), ['version-not-forward'], version);
  }
});

test('rejects malformed and prerelease version strings outside the fixture scope', () => {
  for (const version of ['1.5', '01.5.0', '1.5.0-rc.1']) {
    assert.throws(() => checkRelease(snapshot('1.4.2'), snapshot(version)), TypeError, version);
  }
});

test('keeps the mock evidence at Tier 0 despite claimed CI evidence', () => {
  const candidate = snapshot('2.0.0', {
    exports: {},
    ciEvidence: { source: 'runtime', evidenceLevel: 'runtime_verified', tier: 2 },
  });
  const result = checkRelease(snapshot('1.4.2'), candidate);

  assert.equal(result.status, 'revisions_required');
  assert.deepEqual(findingCodes(result), ['migration-note-missing']);
  assert.deepEqual(result.evidence, {
    mode: 'offline_mock',
    evidenceLevel: 'static_tool',
    tier: 0,
    customerCi: 'absent',
  });
});
