import { describe, expect, it } from 'vitest';
import {
  compareSpdxExceptionBindings,
  type SpdxExceptionBindingInventory,
} from '../src/spdx-exception-binding.js';

const licenses = ['MIT', 'Apache-2.0', 'GPL-2.0-only', 'BSD-3-Clause'];
const exceptions = ['Classpath-exception-2.0', 'LLVM-exception'];

function inventory(expressions: readonly { file: string; expression: string }[]): SpdxExceptionBindingInventory {
  return {
    observations: expressions,
    knownLicenses: licenses,
    knownExceptions: exceptions,
    provenance: { origin: 'executed', tool: 'synthetic', version: '1' },
  };
}

describe('compareSpdxExceptionBindings', () => {
  it('reports counted pair changes for repeated licenses in nested groups', () => {
    const result = compareSpdxExceptionBindings({
      before: inventory([{ file: 'src/a.c', expression: '(MIT WITH LLVM-exception) AND (MIT WITH LLVM-exception OR GPL-2.0-only)' }]),
      after: inventory([{ file: 'src/a.c', expression: '(GPL-2.0-only OR MIT WITH LLVM-exception) AND (MIT WITH LLVM-exception)' }]),
    });
    expect(result).toEqual({ validatorVersion: '1.0.0', status: 'compared', changes: [], inconclusiveFiles: [] });
  });

  it('ignores reformatting, operand order, and associative regrouping', () => {
    const result = compareSpdxExceptionBindings({
      before: inventory([{ file: 'src/a.c', expression: '(MIT WITH LLVM-exception AND Apache-2.0) OR GPL-2.0-only WITH Classpath-exception-2.0' }]),
      after: inventory([{ file: 'src/a.c', expression: 'GPL-2.0-only WITH Classpath-exception-2.0 OR (Apache-2.0 AND MIT WITH LLVM-exception)' }]),
    });
    expect(result.changes).toEqual([]);
    expect(result.inconclusiveFiles).toEqual([]);
  });

  it('reports two exceptions trading licenses while both inventories remain identical', () => {
    const result = compareSpdxExceptionBindings({
      before: inventory([{ file: 'src/runtime.c', expression: 'MIT WITH LLVM-exception AND Apache-2.0 WITH Classpath-exception-2.0' }]),
      after: inventory([{ file: 'src/runtime.c', expression: 'MIT WITH Classpath-exception-2.0 AND Apache-2.0 WITH LLVM-exception' }]),
    });
    expect(result.status).toBe('compared');
    expect(result.changes).toEqual([
      { file: 'src/runtime.c', license: 'Apache-2.0', exception: 'Classpath-exception-2.0', beforeCount: 1, afterCount: 0 },
      { file: 'src/runtime.c', license: 'Apache-2.0', exception: 'LLVM-exception', beforeCount: 0, afterCount: 1 },
      { file: 'src/runtime.c', license: 'MIT', exception: 'Classpath-exception-2.0', beforeCount: 0, afterCount: 1 },
      { file: 'src/runtime.c', license: 'MIT', exception: 'LLVM-exception', beforeCount: 1, afterCount: 0 },
    ]);
  });

  it('marks missing exception text inconclusive instead of calling it a moved binding', () => {
    const result = compareSpdxExceptionBindings({
      before: inventory([{ file: 'src/a.c', expression: 'MIT WITH LLVM-exception AND Apache-2.0' }]),
      after: inventory([{ file: 'src/a.c', expression: 'MIT AND Apache-2.0' }]),
    });
    expect(result).toEqual({ validatorVersion: '1.0.0', status: 'inconclusive', changes: [], inconclusiveFiles: ['src/a.c'] });
  });

  it('marks unsupported syntax and conflicting file observations inconclusive', () => {
    const result = compareSpdxExceptionBindings({
      before: inventory([
        { file: 'bad.c', expression: 'MIT+' },
        { file: 'ambiguous.c', expression: 'MIT WITH LLVM-exception' },
        { file: 'ambiguous.c', expression: 'Apache-2.0 WITH LLVM-exception' },
      ]),
      after: inventory([
        { file: 'bad.c', expression: 'MIT' },
        { file: 'ambiguous.c', expression: 'MIT WITH LLVM-exception' },
      ]),
    });
    expect(result.status).toBe('inconclusive');
    expect(result.inconclusiveFiles).toEqual(['ambiguous.c', 'bad.c']);
    expect(result.changes).toEqual([]);
  });

  it('honors normalization size limits', () => {
    expect(() => compareSpdxExceptionBindings({
      before: inventory([{ file: 'large.c', expression: `MIT ${' '.repeat(8192)}` }]),
      after: inventory([{ file: 'large.c', expression: 'MIT' }]),
    })).toThrow();
  });
});
