import { describe, expect, it } from 'vitest';
import {
  CHANGED_AREAS,
  CHANGED_AREA_RULES,
  ChangedAreaClassificationSchema,
  classifyChangedAreas,
  classifyChangedPath,
} from '../src/index.js';

describe('changed-area classification', () => {
  it.each([
    ['packages/db/migrations/0047_x.sql', ['database']],
    ['src/auth/session.ts', ['auth-security', 'source']],
    ['src/auth/session.test.ts', ['auth-security', 'source', 'tests']],
    ['web/components/Button.tsx', ['frontend', 'source']],
    ['pnpm-lock.yaml', ['configuration', 'dependencies']],
    ['package.json', ['dependencies']],
    ['.github/workflows/ci.yml', ['ci-cd', 'configuration']],
    ['infra/main.tf', ['infrastructure']],
    ['Dockerfile', ['infrastructure']],
    ['docs/guide.md', ['documentation']],
    ['README', ['documentation']],
    ['locales/fr/messages.po', ['localization']],
    ['src/api/routes.ts', ['api', 'source']],
    ['src/observability/metrics.ts', ['observability', 'source']],
    ['prompts/review.prompt', ['ai-ml']],
    ['assets/logo.png', ['general']],
  ])('%s -> %s', (path, areas) => {
    expect(classifyChangedPath(path)).toEqual(areas);
  });

  it('matches directories and names case-insensitively', () => {
    expect(classifyChangedPath('Src/Auth/Login.TS')).toEqual(['auth-security', 'source']);
    expect(classifyChangedPath('DOCKERFILE')).toEqual(['infrastructure']);
  });

  it('maps every changed file to one or more areas', () => {
    const paths = [
      'a.unknownext',
      'Makefile',
      '.gitignore',
      'src/index.ts',
      'docs/a.md',
      'packages/db/migrations/0001.down.sql',
      'img/x.svg',
    ];
    const classification = classifyChangedAreas(paths);
    expect(classification.files).toHaveLength(paths.length);
    for (const file of classification.files) {
      expect(file.areas.length).toBeGreaterThan(0);
      for (const area of file.areas) expect(CHANGED_AREAS).toContain(area);
    }
  });

  it('builds a deterministic, normalized record with an area index', () => {
    const first = classifyChangedAreas([
      'src\\auth\\token.ts',
      './docs/a.md',
      'docs/a.md',
      'assets/x.bin',
    ]);
    const second = classifyChangedAreas(['assets/x.bin', 'docs/a.md', 'src/auth/token.ts']);
    expect(first).toEqual(second);
    expect(first).toEqual({
      taxonomyVersion: 'ctr-areas-v1',
      files: [
        { path: 'assets/x.bin', areas: ['general'] },
        { path: 'docs/a.md', areas: ['documentation'] },
        { path: 'src/auth/token.ts', areas: ['auth-security', 'source'] },
      ],
      areas: [
        { area: 'auth-security', paths: ['src/auth/token.ts'] },
        { area: 'documentation', paths: ['docs/a.md'] },
        { area: 'general', paths: ['assets/x.bin'] },
        { area: 'source', paths: ['src/auth/token.ts'] },
      ],
    });
  });

  it('records an empty change set as an empty classification', () => {
    expect(classifyChangedAreas([])).toEqual({
      taxonomyVersion: 'ctr-areas-v1',
      files: [],
      areas: [],
    });
  });

  it.each(['', './', '/etc/passwd', 'src/../secret.ts', '..'])(
    'rejects the invalid path %j instead of dropping it',
    (path) => {
      expect(() => classifyChangedAreas(['src/a.ts', path])).toThrow();
      expect(() => classifyChangedPath(path)).toThrow();
    },
  );

  it('rejects stored records whose index, ordering or areas are inconsistent', () => {
    const valid = classifyChangedAreas(['src/a.ts', 'docs/b.md']);
    expect(ChangedAreaClassificationSchema.parse(valid)).toEqual(valid);
    expect(() =>
      ChangedAreaClassificationSchema.parse({ ...valid, files: [...valid.files].reverse() }),
    ).toThrow('files must be sorted and unique');
    expect(() =>
      ChangedAreaClassificationSchema.parse({
        ...valid,
        files: [{ path: 'src/a.ts', areas: [] }],
        areas: [],
      }),
    ).toThrow();
    expect(() => ChangedAreaClassificationSchema.parse({ ...valid, areas: [] })).toThrow(
      'area index must match the file areas',
    );
    expect(() =>
      ChangedAreaClassificationSchema.parse({
        ...valid,
        files: [{ path: 'src/a.ts', areas: ['source', 'api'] }],
        areas: [
          { area: 'api', paths: ['src/a.ts'] },
          { area: 'source', paths: ['src/a.ts'] },
        ],
      }),
    ).toThrow('file areas must be sorted and unique');
    expect(() =>
      ChangedAreaClassificationSchema.parse({ ...valid, taxonomyVersion: 'ctr-areas-v0' }),
    ).toThrow();
    expect(() =>
      ChangedAreaClassificationSchema.parse({
        ...valid,
        files: [{ path: 'src/a.ts', areas: ['unknown'] }],
      }),
    ).toThrow();
  });

  it('defines a rule for every area except the fallback, with lowercase patterns', () => {
    const ruled = CHANGED_AREA_RULES.map((rule) => rule.area);
    expect(new Set(ruled).size).toBe(ruled.length);
    expect([...ruled, 'general'].sort()).toEqual([...CHANGED_AREAS]);
    for (const rule of CHANGED_AREA_RULES) {
      for (const pattern of rule.patterns) expect(pattern).toBe(pattern.toLowerCase());
    }
  });
});
