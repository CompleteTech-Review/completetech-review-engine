import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { expect, it } from 'vitest';
import nextConfig from '../next.config';

it.each([
  ['POSIX', path.posix],
  ['Windows', path.win32],
] as const)(
  'typechecks app sources in production and keeps tests in the normal typecheck with %s paths',
  (_, paths) => {
    const webDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
    // Use the forward-slash form that TypeScript returns so both path styles can read it.
    const relativeRoot = webDir.split(path.sep).join('/');
    function files(configName: string): string[] {
      const configPath = path.join(webDir, configName);
      const config = ts.readConfigFile(configPath, ts.sys.readFile);
      expect(config.error).toBeUndefined();
      const parsed = ts.parseJsonConfigFileContent(
        config.config,
        ts.sys,
        webDir,
        undefined,
        configPath,
      );
      expect(parsed.errors).toEqual([]);
      return parsed.fileNames.map((file) =>
        paths.relative(relativeRoot, file).split(paths.sep).join('/'),
      );
    }
    expect(nextConfig.typescript?.tsconfigPath).toBe('tsconfig.build.json');
    const productionFiles = files('tsconfig.build.json');
    expect(productionFiles).toContain('app/_components/no-payment-grants.tsx');
    expect(productionFiles).not.toContain('test/no-payment-grants.test.tsx');
    expect(files('tsconfig.json')).toContain('test/no-payment-grants.test.tsx');
  },
);
