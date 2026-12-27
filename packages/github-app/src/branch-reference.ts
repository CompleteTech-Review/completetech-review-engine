/** Git branch labels accepted by admission, preserved exactly. */
export function isBranchReference(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    Buffer.byteLength(value) <= 1024 &&
    !/[\ud800-\udfff]/u.test(value) &&
    !Array.from(value).some((character) => {
      const code = character.codePointAt(0)!;
      return code <= 32 || code === 127;
    }) &&
    !/[~^:?*[\\]/u.test(value) &&
    !value.startsWith('-') &&
    value !== 'HEAD' &&
    !value.includes('..') &&
    !value.includes('@{') &&
    !value.endsWith('.') &&
    !value
      .split('/')
      .some((segment) => !segment || segment.startsWith('.') || segment.endsWith('.lock'))
  );
}
