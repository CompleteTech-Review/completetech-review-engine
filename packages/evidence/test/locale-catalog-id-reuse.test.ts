import { describe, expect, it } from 'vitest';
import {
  detectLocaleCatalogIdReuse,
  type LocaleCatalogIdReuseExtractionUnit,
  type LocaleCatalogIdReuseInput,
} from '../src/locale-catalog-id-reuse.js';

const location = (file: string, line: number, column?: number) => ({
  file,
  line,
  ...(column !== undefined ? { column } : {}),
});

const unit = (
  catalogScope: string,
  messages: LocaleCatalogIdReuseExtractionUnit['messages'],
  extractionComplete = true,
): LocaleCatalogIdReuseExtractionUnit => ({ catalogScope, extractionComplete, messages });

const run = (extractionUnits: LocaleCatalogIdReuseInput['extractionUnits']) =>
  detectLocaleCatalogIdReuse({ extractionUnits });

describe('FormatJS catalog ID reuse', () => {
  it('coalesces repeated identical definitions and sorts distinct source locations', () => {
    const result = run([
      unit('web/en', [
        { id: 'shared', defaultMessage: 'Welcome {name}', location: location('z.tsx', 8) },
      ]),
      unit('web/en', [
        { id: 'shared', defaultMessage: 'Welcome {name}', location: location('a.tsx', 3, 2) },
        { id: 'shared', defaultMessage: 'Welcome {name}', location: location('a.tsx', 3, 2) },
      ]),
    ]);
    expect(result.diagnostics).toEqual([]);
  });

  it('reports exact default message conflicts with unique sorted locations and no message text', () => {
    const result = run([
      unit('web/en', [
        { id: 'shared', defaultMessage: 'Count: {count, number}', location: location('z.tsx', 8) },
      ]),
      unit('web/en', [
        { id: 'shared', defaultMessage: 'Count: {total, number}', location: location('a.tsx', 4) },
        { id: 'shared', defaultMessage: 'Count: {count, number}', location: location('m.tsx', 2) },
      ]),
    ]);
    expect(result.diagnostics).toEqual([
      {
        code: 'conflicting-default-message',
        catalogScope: 'web/en',
        messageId: 'shared',
        locations: [location('a.tsx', 4), location('m.tsx', 2), location('z.tsx', 8)],
      },
    ]);
    expect(JSON.stringify(result)).not.toContain('Count:');
    expect(JSON.stringify(result)).not.toContain('{total');
  });

  it('does not compare equal IDs in independent catalog scopes', () => {
    const result = run([
      unit('admin/en', [
        { id: 'shared', defaultMessage: 'Admin', location: location('admin.tsx', 1) },
      ]),
      unit('store/en', [
        { id: 'shared', defaultMessage: 'Store', location: location('store.tsx', 1) },
      ]),
    ]);
    expect(result.diagnostics).toEqual([]);
  });

  it('preserves Unicode and whitespace distinctions in default text', () => {
    const result = run([
      unit('web/en', [
        { id: 'unicode', defaultMessage: 'café', location: location('one.tsx', 1) },
        { id: 'spacing', defaultMessage: 'Hello', location: location('one.tsx', 2) },
      ]),
      unit('web/en', [
        { id: 'unicode', defaultMessage: 'cafe\u0301', location: location('two.tsx', 1) },
        { id: 'spacing', defaultMessage: ' Hello', location: location('two.tsx', 2) },
      ]),
    ]);
    expect(result.diagnostics.map(({ messageId }) => messageId)).toEqual(['spacing', 'unicode']);
  });

  it('reports incomplete extraction once per scope alongside any observed conflict', () => {
    const result = run([
      unit(
        'web/en',
        [{ id: 'shared', defaultMessage: 'First', location: location('one.tsx', 1) }],
        false,
      ),
      unit(
        'web/en',
        [{ id: 'shared', defaultMessage: 'Second', location: location('two.tsx', 1) }],
        true,
      ),
    ]);
    expect(result.diagnostics).toEqual([
      { code: 'incomplete-extraction', catalogScope: 'web/en' },
      {
        code: 'conflicting-default-message',
        catalogScope: 'web/en',
        messageId: 'shared',
        locations: [location('one.tsx', 1), location('two.tsx', 1)],
      },
    ]);
  });

  it('enforces input and diagnostic bounds', () => {
    expect(() =>
      run([
        unit('web/en', [
          { id: 'oversized', defaultMessage: 'x'.repeat(100_001), location: location('a.tsx', 1) },
        ]),
      ]),
    ).toThrow('resource limit');
    expect(() =>
      run([
        unit('web/en', [
          { id: 'same', defaultMessage: 'A', location: location('a.tsx', 1) },
          { id: 'same', defaultMessage: 'B', location: location('b.tsx', 1) },
        ]),
      ]),
    ).not.toThrow();
  });
});
