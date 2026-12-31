import { describe, expect, it } from 'vitest';
import { evaluateAriaLandmarkLabels } from '../src/aria-landmark-labels.js';

const mapping = {
  version: 'accessfirst-landmarks-1',
  roles: [
    { role: 'navigation', wcag: ['2.4.1'] },
    { role: 'main', wcag: ['1.3.1'] },
  ],
};
const landmark = (path: string, line: number, overrides: Record<string, unknown> = {}) => ({
  role: 'navigation',
  nameStatus: 'resolved' as const,
  accessibleName: 'Primary',
  namingEvidence: [{ kind: 'aria-labelledby', reference: 'primary-label' }],
  document: 'page-a',
  group: 'layout',
  location: { path, line },
  ...overrides,
});
const run = (landmarks: unknown[], rules = mapping) =>
  evaluateAriaLandmarkLabels({ mapping: rules, landmarks } as never);

describe('ARIA landmark label distinction', () => {
  it('reports same-name same-role landmarks with distinct naming references in one group', () => {
    const result = run([
      landmark('src/page.tsx', 3),
      landmark('src/page.tsx', 9, {
        namingEvidence: [{ kind: 'aria-labelledby', reference: 'secondary-label' }],
      }),
    ]);
    expect(result.diagnostics).toMatchObject([
      {
        code: 'duplicate_name',
        role: 'navigation',
        name: 'Primary',
        locations: [
          { path: 'src/page.tsx', line: 3 },
          { path: 'src/page.tsx', line: 9 },
        ],
        wcag: ['2.4.1'],
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('does not compare different documents or grouping scopes', () => {
    expect(
      run([
        landmark('a.tsx', 1),
        landmark('b.tsx', 1, { document: 'page-b' }),
        landmark('c.tsx', 1, { group: 'dialog' }),
      ]).diagnostics,
    ).toEqual([]);
  });

  it('accepts explicitly equivalent repeated navigation with identical content', () => {
    expect(
      run([
        landmark('src/header.tsx', 2, {
          equivalentRepeat: 'site-nav',
          contentFingerprint: 'links-1',
        }),
        landmark('src/footer.tsx', 8, {
          equivalentRepeat: 'site-nav',
          contentFingerprint: 'links-1',
        }),
      ]).diagnostics,
    ).toEqual([]);
  });

  it('reports unnamed landmarks and marks unresolved names as incomplete', () => {
    const result = run([
      landmark('a.tsx', 2, { nameStatus: 'missing', accessibleName: '', namingEvidence: [] }),
      landmark('b.tsx', 4, { nameStatus: 'indeterminate' }),
    ]);
    expect(result).toMatchObject({ status: 'incomplete', incompleteLandmarks: 1 });
    expect(result.diagnostics).toMatchObject([{ code: 'unnamed_landmark', role: 'navigation' }]);
  });

  it('keeps unknown role mappings unmapped without WCAG attribution', () => {
    const result = run([landmark('a.tsx', 2, { role: 'complementary' })]);
    expect(result.diagnostics).toMatchObject([
      { code: 'unknown_role', role: 'complementary', wcag: [], mapping: 'unmapped' },
    ]);
  });

  it('does not suppress mismatched repeated navigation or accept incomplete evidence', () => {
    expect(
      run([
        landmark('a.tsx', 1, { equivalentRepeat: 'site-nav', contentFingerprint: 'links-1' }),
        landmark('b.tsx', 2, { equivalentRepeat: 'site-nav', contentFingerprint: 'links-2' }),
      ]).diagnostics[0]?.code,
    ).toBe('duplicate_name');
    expect(() => run([landmark('a.tsx', 1, { namingEvidence: [] })])).toThrow(
      'invalid normalized input',
    );
  });
});
