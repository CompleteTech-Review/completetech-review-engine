import { describe, expect, it } from 'vitest';
import { parseSchemaArgument } from '../src/migrate-args.js';

describe('migration CLI arguments', () => {
  it('defaults to the runner schema when no option is present', () => {
    expect(parseSchemaArgument([])).toBeUndefined();
  });

  it('accepts --schema with a separate value', () => {
    expect(parseSchemaArgument(['--schema', 'ctr_smoke'])).toBe('ctr_smoke');
  });

  it('accepts --schema=value', () => {
    expect(parseSchemaArgument(['--schema=ctr_smoke'])).toBe('ctr_smoke');
  });

  it('rejects a missing or empty schema value', () => {
    expect(() => parseSchemaArgument(['--schema'])).toThrow('--schema requires a value');
    expect(() => parseSchemaArgument(['--schema='])).toThrow('--schema requires a value');
  });

  it('rejects unknown arguments', () => {
    expect(() => parseSchemaArgument(['--verbose'])).toThrow('unknown argument --verbose');
    expect(() => parseSchemaArgument(['--schema', 'ctr_smoke', 'extra'])).toThrow(
      'unknown argument extra',
    );
  });

  it('rejects specifying the schema twice', () => {
    expect(() => parseSchemaArgument(['--schema', 'a', '--schema', 'b'])).toThrow(
      '--schema may be specified once',
    );
  });
});
