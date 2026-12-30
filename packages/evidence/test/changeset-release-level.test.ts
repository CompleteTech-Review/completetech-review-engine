import { describe, expect, it } from 'vitest';
import { checkChangesetReleaseLevels } from '../src/changeset-release-level.js';

const removal = (
  packageName: string,
  name: string,
  requiredLevel: 'patch' | 'minor' | 'major' = 'major',
) => ({
  code: 'removed-export' as const,
  packageName,
  entryPoint: './api',
  name,
  namespace: 'value' as const,
  requiredLevel,
});
const mapping = (packageName: string, exportPackageName = packageName) => ({
  packageName,
  exportPackageName,
});

describe('changeset release levels', () => {
  it('uses the highest competing declaration and reports only unmet removed symbols per package', () => {
    const result = checkChangesetReleaseLevels({
      releasePackages: [mapping('alpha'), mapping('beta')],
      removals: [
        removal('alpha', 'Gone'),
        removal('alpha', 'AlsoGone', 'minor'),
        removal('beta', 'Old'),
      ],
      declarations: [
        { packageName: 'alpha', bump: 'patch' },
        { packageName: 'alpha', bump: 'minor' },
        { packageName: 'beta', bump: 'major' },
      ],
    });
    expect(result.diagnostics).toEqual([
      {
        code: 'insufficient-bump',
        packageName: 'alpha',
        highestDeclaredLevel: 'minor',
        removals: [removal('alpha', 'Gone')],
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('distinguishes a missing declaration from insufficient coverage and keeps satisfied requirements quiet', () => {
    const result = checkChangesetReleaseLevels({
      releasePackages: [mapping('missing'), mapping('low'), mapping('ok')],
      removals: [
        removal('missing', 'Absent'),
        removal('low', 'TooSmall'),
        removal('ok', 'Enough', 'minor'),
      ],
      declarations: [
        { packageName: 'low', bump: 'patch' },
        { packageName: 'ok', bump: 'minor' },
      ],
    });
    expect(result.diagnostics).toEqual([
      {
        code: 'insufficient-bump',
        packageName: 'low',
        highestDeclaredLevel: 'patch',
        removals: [removal('low', 'TooSmall')],
        evidenceLevel: 'static_tool',
      },
      {
        code: 'missing-declaration',
        packageName: 'missing',
        removals: [removal('missing', 'Absent')],
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('maps export identities to release packages and reports absent or ambiguous mappings', () => {
    const result = checkChangesetReleaseLevels({
      releasePackages: [mapping('@org/one', 'shared'), mapping('@org/two', 'shared')],
      removals: [removal('shared', 'Ambiguous'), removal('unknown', 'Missing')],
      declarations: [],
    });
    expect(result.diagnostics).toEqual([
      {
        code: 'ambiguous-package-mapping',
        packageName: 'shared',
        entryPoint: './api',
        name: 'Ambiguous',
        namespace: 'value',
        evidenceLevel: 'static_tool',
      },
      {
        code: 'unmapped-package',
        packageName: 'unknown',
        entryPoint: './api',
        name: 'Missing',
        namespace: 'value',
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('rejects malformed, duplicate and oversized normalized evidence', () => {
    const base = {
      releasePackages: [mapping('pkg')],
      removals: [removal('pkg', 'Gone')],
      declarations: [],
    };
    expect(() =>
      checkChangesetReleaseLevels({
        ...base,
        removals: [removal('pkg', 'Gone'), removal('pkg', 'Gone')],
      }),
    ).toThrow('invalid normalized input');
    expect(() =>
      checkChangesetReleaseLevels({
        ...base,
        declarations: [{ packageName: 'pkg', bump: 'none' as never }],
      }),
    ).toThrow('invalid normalized input');
    expect(() =>
      checkChangesetReleaseLevels({ ...base, releasePackages: Array(1001).fill(mapping('pkg')) }),
    ).toThrow('invalid normalized input');
  });
});
