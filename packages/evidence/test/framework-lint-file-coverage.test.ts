import { describe, expect, it } from 'vitest';
import { projectFrameworkLintFileCoverage } from '../src/framework-lint-file-coverage.js';

const provenance = { toolName: 'eslint', toolVersion: '10.0', tier: 0 as const };
const changed = (...paths: string[]) =>
  paths.map((path) => ({ path, lines: [{ start: 1, end: 1 }] }));
const message = (ruleId: string | null, text = 'synthetic diagnostic', fatal = false) => ({
  ruleId,
  message: text,
  line: 1,
  severity: fatal ? 2 : 1,
  ...(fatal ? { fatal: true } : {}),
});
const row = (filePath: string, messages: ReturnType<typeof message>[] = []) => ({
  filePath,
  messages,
  errorCount: messages.filter((item) => item.severity === 2).length,
  warningCount: messages.filter((item) => item.severity === 1).length,
  fatalErrorCount: messages.filter((item) => item.fatal).length,
});
const bytes = (value: unknown) => Buffer.from(JSON.stringify(value));
const project = (
  files: unknown[],
  paths: string[],
  origin: 'executed' | 'caller_claimed' = 'executed',
  repositoryRoot?: string,
) =>
  projectFrameworkLintFileCoverage(bytes(files), provenance, changed(...paths), {
    origin,
    ruleIds: ['framework/no-unsafe'],
    ...(repositoryRoot ? { repositoryRoot } : {}),
  });

describe('framework lint file coverage', () => {
  it('preserves clean file rows and distinguishes an omitted sibling', () => {
    expect(project([row('src/Card.tsx')], ['src/Card.tsx', 'src/Card.test.tsx']).files).toEqual([
      { path: 'src/Card.tsx', status: 'clean', selectedDiagnosticCount: 0 },
      { path: 'src/Card.test.tsx', status: 'missing', selectedDiagnosticCount: 0 },
    ]);
  });

  it('distinguishes ignored files and fatal parser errors', () => {
    const result = project(
      [
        row('src/ignored.tsx', [
          message(null, 'File ignored because of a matching ignore pattern.'),
        ]),
        row('src/broken.tsx', [message(null, 'Parsing error: unexpected token', true)]),
      ],
      ['src/ignored.tsx', 'src/broken.tsx'],
    );
    expect(result.files.map(({ status }) => status)).toEqual(['ignored', 'unparseable']);
  });

  it('counts only exact trusted framework rules and attributes static evidence only to execution', () => {
    const files = [row('src/Card.tsx', [message('framework/no-unsafe'), message('other/rule')])];
    expect(project(files, ['src/Card.tsx']).files[0]?.selectedDiagnosticCount).toBe(1);
    expect(project(files, ['src/Card.tsx'])).toMatchObject({
      source: 'static_tool',
      evidenceLevel: 'static_tool',
    });
    expect(project(files, ['src/Card.tsx'], 'caller_claimed')).toMatchObject({
      source: 'model',
      evidenceLevel: 'model_inferred',
    });
  });

  it('rejects duplicate paths after normalization and report paths outside the trusted root', () => {
    expect(() => project([row('src/Card.tsx'), row('./src/Card.tsx')], ['src/Card.tsx'])).toThrow(
      'invalid_json',
    );
    expect(() =>
      project([row('/other/src/Card.tsx')], ['src/Card.tsx'], 'executed', '/repo'),
    ).toThrow('invalid_json');
  });
});
