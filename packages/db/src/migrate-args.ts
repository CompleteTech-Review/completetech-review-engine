/**
 * Parse the migration CLI arguments. The only supported option is `--schema`, either as
 * `--schema <name>` or `--schema=<name>`; the runner validates the identifier itself.
 */
export function parseSchemaArgument(argv: readonly string[]): string | undefined {
  let schema: string | undefined;
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === '--schema') {
      const value = argv[index + 1];
      if (value === undefined || value.length === 0) {
        throw new Error('--schema requires a value');
      }
      if (schema !== undefined) {
        throw new Error('--schema may be specified once');
      }
      schema = value;
      index += 1;
      continue;
    }
    if (argument?.startsWith('--schema=')) {
      const value = argument.slice('--schema='.length);
      if (value.length === 0) {
        throw new Error('--schema requires a value');
      }
      if (schema !== undefined) {
        throw new Error('--schema may be specified once');
      }
      schema = value;
      continue;
    }
    throw new Error(`unknown argument ${argument ?? ''}`);
  }
  return schema;
}
