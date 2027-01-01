import { describe, expect, it } from 'vitest';
import {
  SPECTRAL_DOCUMENT_COVERAGE_VERSION,
  projectSpectralDocumentCoverage,
  type SpectralDocumentCoverageInput,
} from '../src/spectral-document-coverage.js';

const observation = (overrides: Record<string, unknown> = {}) => ({
  source: 'specs/a.json',
  code: 'operation-tag-defined',
  path: ['paths', '/pets', 'get'],
  range: { start: { line: 0, character: 0 }, end: { line: 0, character: 5 } },
  severity: 0,
  ...overrides,
});

const baseInput = (overrides: Record<string, unknown> = {}): SpectralDocumentCoverageInput =>
  ({
    revision: 'rev-abc123',
    expectedDocuments: ['specs/a.json', 'specs/b.json'],
    outcomes: [
      { path: 'specs/a.json', status: 'completed' },
      { path: 'specs/b.json', status: 'completed' },
    ],
    toolVersion: '6.14.1',
    observations: [],
    changedFiles: [
      { path: 'specs/a.json', lines: [{ start: 1, end: 10 }] },
      { path: 'specs/b.json', lines: [{ start: 5, end: 10 }] },
    ],
    repositoryRoot: '/checkout',
    ...overrides,
  }) as SpectralDocumentCoverageInput;

describe('Spectral document coverage projection', () => {
  it('reconciles mixed completed, failed, skipped, timed_out and omitted documents as incomplete', () => {
    const result = projectSpectralDocumentCoverage(
      baseInput({
        expectedDocuments: [
          'specs/omitted.json',
          'specs/timed-out.json',
          'specs/skipped.json',
          'specs/failed.json',
          'specs/completed.json',
        ],
        outcomes: [
          { path: 'specs/completed.json', status: 'completed' },
          { path: 'specs/failed.json', status: 'failed' },
          { path: 'specs/skipped.json', status: 'skipped' },
          { path: 'specs/timed-out.json', status: 'timed_out' },
        ],
        observations: [observation({ source: 'specs/completed.json', path: ['info', 'title'] })],
        changedFiles: [{ path: 'specs/completed.json', lines: [{ start: 1, end: 3 }] }],
      }),
    );

    expect(result.validatorVersion).toBe(SPECTRAL_DOCUMENT_COVERAGE_VERSION);
    expect(result.revision).toBe('rev-abc123');
    expect(result.toolVersion).toBe('6.14.1');
    expect(result.status).toBe('incomplete');
    expect(result.completedCount).toBe(1);
    expect(result.incompleteCount).toBe(4);
    expect(result.unlintedDocuments).toEqual([
      'specs/failed.json',
      'specs/omitted.json',
      'specs/skipped.json',
      'specs/timed-out.json',
    ]);
    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.evidence).toEqual({ source: 'static_tool', tier: 0 });
    expect(result.documents.map((doc) => ({ path: doc.path, status: doc.status }))).toEqual([
      { path: 'specs/completed.json', status: 'completed' },
      { path: 'specs/failed.json', status: 'failed' },
      { path: 'specs/omitted.json', status: 'omitted' },
      { path: 'specs/skipped.json', status: 'skipped' },
      { path: 'specs/timed-out.json', status: 'timed_out' },
    ]);
    expect(result.documents[0]?.diagnosticCount).toBe(1);
    for (const doc of result.documents.slice(1)) {
      expect(doc.diagnosticCount).toBe(0);
      expect(doc.diagnostics).toEqual([]);
      expect(doc.changeSummary).toEqual({
        changedLine: 0,
        changedFile: 0,
        unchangedFile: 0,
        unmapped: 0,
      });
    }
  });

  it('prevents an empty diagnostic list from certifying skipped documents as linted', () => {
    const result = projectSpectralDocumentCoverage(
      baseInput({
        outcomes: [
          { path: 'specs/a.json', status: 'completed' },
          { path: 'specs/b.json', status: 'skipped' },
        ],
        observations: [],
      }),
    );

    expect(result.status).toBe('incomplete');
    expect(result.completedCount).toBe(1);
    expect(result.incompleteCount).toBe(1);
    expect(result.unlintedDocuments).toEqual(['specs/b.json']);
  });

  it('certifies complete when every expected document completed even with no diagnostics', () => {
    const result = projectSpectralDocumentCoverage(baseInput({ observations: [] }));

    expect(result.status).toBe('complete');
    expect(result.completedCount).toBe(2);
    expect(result.incompleteCount).toBe(0);
    expect(result.unlintedDocuments).toEqual([]);
    expect(result.documents.every((doc) => doc.status === 'completed')).toBe(true);
  });

  it('rejects inconsistent observations reported for skipped, failed, timed_out or omitted files', () => {
    for (const nonCompleted of ['skipped', 'failed', 'timed_out'] as const) {
      expect(() =>
        projectSpectralDocumentCoverage(
          baseInput({
            outcomes: [
              { path: 'specs/a.json', status: 'completed' },
              { path: 'specs/b.json', status: nonCompleted },
            ],
            observations: [observation({ source: 'specs/b.json' })],
          }),
        ),
      ).toThrow('invalid normalized input');
    }

    expect(() =>
      projectSpectralDocumentCoverage(
        baseInput({
          outcomes: [{ path: 'specs/a.json', status: 'completed' }],
          observations: [observation({ source: 'specs/b.json' })],
        }),
      ),
    ).toThrow('invalid normalized input');
  });

  it('preserves identical logical property paths and changed-line flags separately per file', () => {
    const result = projectSpectralDocumentCoverage(
      baseInput({
        expectedDocuments: ['specs/a.json', 'specs/b.json', 'specs/c.json'],
        outcomes: [
          { path: 'specs/a.json', status: 'completed' },
          { path: 'specs/b.json', status: 'completed' },
          { path: 'specs/c.json', status: 'completed' },
        ],
        observations: [
          observation({ source: 'specs/a.json', path: ['paths', '/pets', 'get'] }),
          observation({ source: 'specs/b.json', path: ['paths', '/pets', 'get'], severity: 1 }),
          observation({ source: 'specs/c.json', path: ['paths', '/pets', 'get'], severity: 2 }),
        ],
        changedFiles: [
          { path: 'specs/a.json', lines: [{ start: 1, end: 5 }] },
          { path: 'specs/b.json', lines: [{ start: 10, end: 15 }] },
        ],
      }),
    );

    expect(result.status).toBe('complete');
    expect(result.documents[0]).toMatchObject({
      path: 'specs/a.json',
      diagnosticCount: 1,
      changeSummary: { changedLine: 1, changedFile: 0, unchangedFile: 0, unmapped: 0 },
      diagnostics: [
        expect.objectContaining({
          propertyPath: ['paths', '/pets', 'get'],
          change: 'changed_line',
          evidenceLevel: 'static_tool',
          evidence: { source: 'static_tool', tier: 0 },
        }),
      ],
    });
    expect(result.documents[1]).toMatchObject({
      path: 'specs/b.json',
      diagnosticCount: 1,
      changeSummary: { changedLine: 0, changedFile: 1, unchangedFile: 0, unmapped: 0 },
      diagnostics: [
        expect.objectContaining({
          propertyPath: ['paths', '/pets', 'get'],
          change: 'changed_file',
          severity: 1,
        }),
      ],
    });
    expect(result.documents[2]).toMatchObject({
      path: 'specs/c.json',
      diagnosticCount: 1,
      changeSummary: { changedLine: 0, changedFile: 0, unchangedFile: 1, unmapped: 0 },
      diagnostics: [
        expect.objectContaining({
          propertyPath: ['paths', '/pets', 'get'],
          change: 'unchanged_file',
          severity: 2,
        }),
      ],
    });
  });

  it('canonicalizes absolute paths under the approved root and rejects paths outside it', () => {
    const result = projectSpectralDocumentCoverage(
      baseInput({
        expectedDocuments: ['/checkout/specs/a.json', './specs/b.json'],
        outcomes: [
          { path: './specs/a.json', status: 'completed' },
          { path: '/checkout/specs/b.json', status: 'completed' },
        ],
        observations: [
          observation({ source: '/checkout/specs/a.json', path: ['paths', '/orders'] }),
        ],
      }),
    );

    expect(result.status).toBe('complete');
    expect(result.documents.map((doc) => doc.path)).toEqual(['specs/a.json', 'specs/b.json']);
    expect(result.documents[0]?.diagnostics[0]?.location.path).toBe('specs/a.json');

    expect(() =>
      projectSpectralDocumentCoverage(baseInput({ expectedDocuments: ['/outside/specs/a.json'] })),
    ).toThrow('invalid normalized input');
    expect(() =>
      projectSpectralDocumentCoverage(
        baseInput({
          outcomes: [
            { path: '/outside/specs/a.json', status: 'completed' },
            { path: 'specs/b.json', status: 'completed' },
          ],
        }),
      ),
    ).toThrow('invalid normalized input');
    expect(() =>
      projectSpectralDocumentCoverage(
        baseInput({ observations: [observation({ source: '/outside/specs/a.json' })] }),
      ),
    ).toThrow('invalid normalized input');
  });

  it('produces deterministic ordering and omits unreviewed valid observations and payload fields', () => {
    const first = projectSpectralDocumentCoverage(
      baseInput({
        expectedDocuments: ['specs/b.json', 'specs/a.json'],
        outcomes: [
          { path: 'specs/b.json', status: 'skipped' },
          { path: 'specs/a.json', status: 'completed' },
        ],
        observations: [
          observation({
            source: 'unreviewed.json',
            message: 'should not appear',
          }),
          observation({
            source: 'specs/a.json',
            path: ['b'],
            range: { start: { line: 4, character: 0 }, end: { line: 4, character: 2 } },
            message: 'sensitive diagnostic text',
            example: { token: 'secret-value' },
          }),
          observation({
            source: 'specs/a.json',
            path: ['a'],
            range: { start: { line: 1, character: 0 }, end: { line: 1, character: 2 } },
          }),
        ],
      }),
    );

    const second = projectSpectralDocumentCoverage(
      baseInput({
        expectedDocuments: ['specs/a.json', 'specs/b.json'],
        outcomes: [
          { path: 'specs/a.json', status: 'completed' },
          { path: 'specs/b.json', status: 'skipped' },
        ],
        observations: [
          observation({
            source: 'specs/a.json',
            path: ['a'],
            range: { start: { line: 1, character: 0 }, end: { line: 1, character: 2 } },
          }),
          observation({
            source: 'specs/a.json',
            path: ['b'],
            range: { start: { line: 4, character: 0 }, end: { line: 4, character: 2 } },
          }),
        ],
      }),
    );

    expect(first).toEqual(second);
    expect(JSON.stringify(first)).not.toContain('sensitive');
    expect(JSON.stringify(first)).not.toContain('secret-value');
    expect(JSON.stringify(first)).not.toContain('unreviewed.json');
  });

  it('rejects duplicate canonical paths, unexpected outcomes, bad statuses and oversized inputs', () => {
    expect(() =>
      projectSpectralDocumentCoverage(
        baseInput({ expectedDocuments: ['specs/a.json', '/checkout/specs/a.json'] }),
      ),
    ).toThrow('invalid normalized input');

    expect(() =>
      projectSpectralDocumentCoverage(
        baseInput({
          outcomes: [
            { path: 'specs/a.json', status: 'completed' },
            { path: '/checkout/specs/a.json', status: 'completed' },
          ],
        }),
      ),
    ).toThrow('invalid normalized input');

    expect(() =>
      projectSpectralDocumentCoverage(
        baseInput({
          outcomes: [
            { path: 'specs/a.json', status: 'completed' },
            { path: 'specs/extra.json', status: 'completed' },
          ],
        }),
      ),
    ).toThrow('invalid normalized input');

    expect(() =>
      projectSpectralDocumentCoverage(
        baseInput({
          outcomes: [
            { path: 'specs/a.json', status: 'passed' },
            { path: 'specs/b.json', status: 'completed' },
          ],
        }),
      ),
    ).toThrow('invalid normalized input');

    expect(() =>
      projectSpectralDocumentCoverage(baseInput({ revision: 'bad revision with spaces' })),
    ).toThrow('invalid normalized input');

    expect(() =>
      projectSpectralDocumentCoverage(baseInput({ repositoryRoot: 'relative/root' })),
    ).toThrow('invalid normalized input');

    const tooMany = Array.from({ length: 1001 }, (_, i) => `specs/doc-${i}.json`);
    expect(() =>
      projectSpectralDocumentCoverage(baseInput({ expectedDocuments: tooMany, outcomes: [] })),
    ).toThrow('invalid normalized input');

    expect(() => projectSpectralDocumentCoverage(null as never)).toThrow(
      'invalid normalized input',
    );
  });
});
