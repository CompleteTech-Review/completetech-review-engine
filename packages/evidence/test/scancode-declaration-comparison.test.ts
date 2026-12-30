import { describe, expect, it } from 'vitest';
import { compareScanCodeDeclarations } from '../src/scancode-declaration-comparison.js';

const base = () => ({
  reviewedPackages: [
    { name: 'widget', version: '1.0' },
    { name: 'widget', version: '2.0' },
    { name: 'gadget', version: '1.0' },
    { name: 'missing', version: '1.0' },
  ],
  declarations: [
    { name: 'widget', version: '1.0', expression: '(MIT OR Apache-2.0)' },
    { name: 'widget', version: '2.0', expression: 'MIT WITH Classpath-exception-2.0' },
    { name: 'gadget', version: '1.0', expression: 'MIT' },
    { name: 'missing', version: '1.0', expression: 'MIT' },
  ],
  scanRows: [
    { name: 'widget', version: '1.0', detectedLicenseExpression: 'MIT OR Apache-2.0' },
    {
      name: 'widget',
      version: '2.0',
      detectedLicenseExpression: 'MIT WITH Classpath-exception-2.0',
    },
    { name: 'gadget', version: '1.0', detectedLicenseExpression: 'Apache-2.0' },
  ],
  knownLicenses: ['MIT', 'Apache-2.0'],
  knownExceptions: ['Classpath-exception-2.0'],
  provenance: { origin: 'executed' as const, tool: 'scancode-toolkit', version: '32.2.1' },
});

describe('ScanCode declaration comparison', () => {
  it('matches equivalent normalized trees, retains distinct WITH exceptions, and scopes by exact version', () => {
    const result = compareScanCodeDeclarations(base());
    expect(result.packages.map(({ version, status }) => [version, status])).toEqual([
      ['1.0', 'match'],
      ['2.0', 'match'],
      ['1.0', 'different'],
      ['1.0', 'scan-missing'],
    ]);
    expect(result.packages[1]?.declaredNormalized).toBe('MIT WITH Classpath-exception-2.0');
    expect(result.provenance.origin).toBe('executed');
    expect(result.evidenceLevel).toBe('static_tool');
  });

  it('separates declaration conflicts and incomplete or indeterminate scan results', () => {
    const input = base();
    input.declarations.push({ name: 'widget', version: '1.0', expression: 'MIT' });
    input.scanRows.push({ name: 'gadget', version: '1.0', detectedLicenseExpression: 'MIT' });
    input.scanRows.push({
      name: 'gadget',
      version: '1.0',
      detectedLicenseExpression: 'Apache-2.0',
    });
    input.declarations[3] = { name: 'missing', version: '1.0', expression: 'Unknown' };
    const result = compareScanCodeDeclarations(input);
    expect(result.packages.map((pkg) => pkg.status)).toEqual([
      'declaration-conflict',
      'match',
      'scan-conflict',
      'declaration-unknown',
    ]);
    expect(result.evidenceLevel).toBe('static_tool');
  });

  it('keeps unsupported declarations separate and preserves inferred evidence level', () => {
    const input = {
      ...base(),
      declarations: [{ name: 'widget', version: '1.0', expression: 'LicenseRef-local' }],
      provenance: {
        origin: 'caller_claimed' as const,
        tool: 'scancode-toolkit',
        version: '32.2.1',
      },
    };
    const result = compareScanCodeDeclarations(input);
    expect(result.packages[0]?.status).toBe('declaration-unsupported');
    expect(result.evidenceLevel).toBe('model_inferred');
    expect(result.provenance.origin).toBe('caller_claimed');
  });

  it('reports different WITH exceptions as a structural difference', () => {
    const input = {
      ...base(),
      knownExceptions: ['Classpath-exception-2.0', 'LLVM-exception'],
      declarations: [
        { name: 'widget', version: '2.0', expression: 'MIT WITH Classpath-exception-2.0' },
      ],
      reviewedPackages: [{ name: 'widget', version: '2.0' }],
      scanRows: [
        { name: 'widget', version: '2.0', detectedLicenseExpression: 'MIT WITH LLVM-exception' },
      ],
    };
    expect(compareScanCodeDeclarations(input).packages[0]?.status).toBe('different');
  });
});
