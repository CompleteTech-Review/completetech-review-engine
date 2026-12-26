export function encodeBoundedJson(
  value: unknown,
  prefix: string,
  budget: number,
  overflow: () => never,
): string {
  const parts: string[] = [];
  let bytes = 0;
  const append = (piece: string) => {
    bytes += Buffer.byteLength(piece, 'utf8');
    if (bytes > budget) overflow();
    parts.push(piece);
  };
  const emitString = (value: string) => {
    append('"');
    for (let start = 0; start < value.length;) {
      let end = Math.min(start + 4096, value.length);
      const last = value.charCodeAt(end - 1);
      if (end < value.length && last >= 0xd800 && last <= 0xdbff) end--;
      append(JSON.stringify(value.slice(start, end))!.slice(1, -1));
      start = end;
    }
    append('"');
  };
  const emit = (v: unknown): void => {
    if (typeof v === 'string') {
      emitString(v);
      return;
    }
    if (v === null || typeof v === 'boolean' || typeof v === 'number') {
      append(JSON.stringify(v)!);
      return;
    }
    if (Array.isArray(v)) {
      append('[');
      v.forEach((entry, index) => {
        if (index) append(',');
        emit(entry);
      });
      append(']');
      return;
    }
    const entries = Object.entries(v as Record<string, unknown>).filter(
      ([, entry]) => entry !== undefined,
    );
    append('{');
    entries.forEach(([key, entry], index) => {
      if (index) append(',');
      emitString(key);
      append(':');
      emit(entry);
    });
    append('}');
  };
  append(prefix);
  emit(value);
  return parts.join('');
}
