import { describe, expect, it } from 'vitest';
import { formatQueueDiagnostic, queueDiagnostic } from './support/queue-diagnostics.mjs';

describe('queue failure diagnostics', () => {
  it('reports only allowed fields and bounded exit details', () => {
    const sentinel = 'secret SQL url token child output';
    const result = formatQueueDiagnostic({
      kind: 'operation', phase: 'command-replay', category: 'child-exit', code: 42,
      signal: sentinel, error: new Error(sentinel), stdout: sentinel,
    });
    expect(result).toBe('kind=operation phase=command-replay category=child-exit code=42');
    expect(result).not.toContain(sentinel);
    expect(formatQueueDiagnostic({ kind: 'wrapper', phase: 'wrapper', category: 'child-signal', code: Infinity, signal: 'SIGKILL' }))
      .toBe('kind=wrapper phase=wrapper category=child-signal signal=SIGKILL');
    expect(queueDiagnostic({ kind: 'operation', phase: 'roundtrip', category: 'child-exit', code: 256 })).toEqual({ kind: 'operation', phase: 'roundtrip', category: 'child-exit' });
  });

  it('rejects unknown labels and distinguishes operation from cleanup', () => {
    expect(formatQueueDiagnostic({ kind: 'operation', phase: 'secret', category: 'failure' })).toBeUndefined();
    expect(formatQueueDiagnostic({ kind: 'operation', phase: 'roundtrip', category: 'secret' })).toBeUndefined();
    expect(formatQueueDiagnostic(new Error('secret'))).toBeUndefined();
    expect(formatQueueDiagnostic({ kind: 'cleanup', phase: 'roundtrip', category: 'failure' })).toBeUndefined();
    expect(formatQueueDiagnostic({ kind: 'cleanup', phase: 'cleanup', category: 'cleanup-failure' })).toBe('kind=cleanup phase=cleanup category=cleanup-failure');
    expect(formatQueueDiagnostic({ kind: 'operation', phase: 'command-replay', category: 'command-deadline' })).toBe('kind=operation phase=command-replay category=command-deadline');
  });
});
