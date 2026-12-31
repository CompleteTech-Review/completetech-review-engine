import { describe, expect, it } from 'vitest';
import { admitSpectralJsonObservations } from '../src/spectral-json-admission.js';

const inventory = ['specs/a.json', 'specs/b.json'];
const changed = [
  { path: 'specs/a.json', lines: [{ start: 1, end: 20 }] },
  { path: 'specs/b.json', lines: [{ start: 1, end: 20 }] },
];
const observation = (overrides: Record<string, unknown> = {}) => ({
  source: 'specs/a.json',
  code: 'operation-tag-defined',
  path: ['paths', '/pets', 'get'],
  range: { start: { line: 0, character: 0 }, end: { line: 0, character: 5 } },
  severity: 0,
  ...overrides,
});
const run = (
  observations: unknown,
  reviewedDocuments: unknown = inventory,
  toolVersion: unknown = '6.14.1',
  changedFiles: unknown = changed,
  repositoryRoot: unknown = '/checkout',
) =>
  admitSpectralJsonObservations(
    reviewedDocuments as never,
    toolVersion as never,
    observations as never,
    changedFiles as never,
    repositoryRoot as never,
  );

describe('Spectral JSON admission', () => {
  it('uses each trusted source as repository path and keeps identical logical paths separate', () => {
    const result = run([
      observation({ source: '/checkout/specs/a.json' }),
      observation({ source: '/checkout/specs/b.json', severity: 1 }),
    ]);
    expect(result.diagnostics).toEqual([
      expect.objectContaining({
        rule: 'operation-tag-defined',
        location: {
          path: 'specs/a.json',
          start: { line: 1, column: 1 },
          end: { line: 1, column: 6 },
        },
        propertyPath: ['paths', '/pets', 'get'],
        change: 'changed_line',
      }),
      expect.objectContaining({
        severity: 1,
        location: expect.objectContaining({ path: 'specs/b.json' }),
        propertyPath: ['paths', '/pets', 'get'],
      }),
    ]);
  });

  it('retains multiline ranges and repeated observations in deterministic order', () => {
    const repeated = observation({
      path: ['components', 'schemas', 'Pet'],
      range: { start: { line: 2, character: 3 }, end: { line: 4, character: 8 } },
    });
    const result = run([repeated, repeated]);
    expect(result.diagnostics).toHaveLength(2);
    expect(result.diagnostics[0]).toMatchObject({
      location: { start: { line: 3, column: 4 }, end: { line: 5, column: 9 } },
      propertyPath: ['components', 'schemas', 'Pet'],
    });
    expect(result.diagnostics[1]).toEqual(result.diagnostics[0]);
  });

  it('rejects missing sources and malformed severity', () => {
    const { source: _source, ...missing } = observation();
    expect(() => run([missing])).toThrow('invalid normalized input');
    for (const severity of [-1, 4, 1.5, 'error', null])
      expect(() => run([observation({ severity })])).toThrow('invalid normalized input');
  });

  it('rejects a source outside the trusted checkout and omits a valid unreviewed source', () => {
    expect(() => run([observation({ source: '/outside/specs/a.json' })])).toThrow(
      'invalid normalized input',
    );
    expect(run([observation({ source: 'unreviewed.json' })]).diagnostics).toEqual([]);
  });

  it('does not copy messages, examples, or arbitrary payload fields', () => {
    const result = run([
      observation({
        message: 'sensitive diagnostic text',
        example: { token: 'sensitive payload' },
      }),
    ]);
    expect(JSON.stringify(result)).not.toContain('sensitive');
    expect(JSON.stringify(result)).not.toContain('example');
  });
});
