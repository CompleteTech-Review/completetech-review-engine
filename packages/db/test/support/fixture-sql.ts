import { MigrationError } from '../../src/migrations.js';

// Recognize top-level statement boundaries without interpreting quoted SQL or
// function bodies. The server parses each file with standard strings enabled.
export function assertAtomicSql(sql: string): void {
  let index = 0;
  let first = true;
  while (index < sql.length) {
    const char = sql[index]!;
    if (/\s/.test(char)) {
      index++;
      continue;
    }
    if (sql.startsWith('--', index)) {
      const end = sql.indexOf('\n', index + 2);
      index = end < 0 ? sql.length : end + 1;
      continue;
    }
    if (sql.startsWith('/*', index)) {
      let depth = 1;
      index += 2;
      while (index < sql.length && depth) {
        if (sql.startsWith('/*', index)) {
          depth++;
          index += 2;
        } else if (sql.startsWith('*/', index)) {
          depth--;
          index += 2;
        } else index++;
      }
      if (depth) throw new MigrationError('unterminated SQL comment');
      continue;
    }
    if (char === ';') {
      first = true;
      index++;
      continue;
    }
    if (char === '$') {
      const tag = /^\$(?:[a-zA-Z_][a-zA-Z_0-9]*)?\$/.exec(sql.slice(index))?.[0];
      if (tag) {
        const end = sql.indexOf(tag, index + tag.length);
        if (end < 0) throw new MigrationError('unterminated dollar-quoted SQL');
        index = end + tag.length;
        first = false;
        continue;
      }
    }
    if (char === "'" || char === '"') {
      const escaped =
        char === "'" &&
        index > 0 &&
        /[eE]/.test(sql[index - 1]!) &&
        (index < 2 || !/[a-zA-Z_0-9$]/.test(sql[index - 2]!));
      const quote = char;
      index++;
      let closed = false;
      while (index < sql.length) {
        if (escaped && sql[index] === '\\') {
          index += 2;
          continue;
        }
        if (sql[index] === quote) {
          if (sql[index + 1] === quote) {
            index += 2;
            continue;
          }
          index++;
          closed = true;
          break;
        }
        index++;
      }
      if (!closed) throw new MigrationError('unterminated quoted SQL');
      first = false;
      continue;
    }
    const word = /^[a-zA-Z_][a-zA-Z_0-9$]*/.exec(sql.slice(index))?.[0];
    if (word) {
      if (
        first &&
        /^(?:BEGIN|START|COMMIT|END|ROLLBACK|ABORT|SAVEPOINT|RELEASE|PREPARE)$/i.test(word)
      )
        throw new MigrationError(
          'transaction-control statements are not allowed in fixture migrations',
        );
      index += word.length;
      first = false;
      continue;
    }
    first = false;
    index++;
  }
}
