import process from 'node:process';
import { URL } from 'node:url';
import { strict as assert } from 'node:assert';
import { readFileSync, mkdtempSync, readFileSync as read, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';

const workflow = readFileSync(
  new URL('../../.github/workflows/planner-permission-sandbox.yml', import.meta.url),
  'utf8',
);

test('secret job requires a separate unprivileged exact protected main check', () => {
  assert.match(
    workflow,
    /validate-ref:[\s\S]*?permissions: \{\}[\s\S]*?outputs:[\s\S]*?allowed: \$\{\{ steps\.policy\.outputs\.allowed \}\}/,
  );
  assert.match(
    workflow,
    /planner-permissions:\s+needs: validate-ref\s+if: needs\.validate-ref\.outputs\.allowed == 'true'/,
  );
  const gate = workflow.split('  planner-permissions:')[0];
  assert.match(gate, /EVENT_NAME: \$\{\{ github\.event_name \}\}/);
  assert.match(gate, /SOURCE_REF: \$\{\{ github\.ref \}\}/);
  assert.match(gate, /REF_PROTECTED: \$\{\{ github\.ref_protected \}\}/);
  assert.doesNotMatch(gate, /secrets\./);
  const script = workflow.match(/ {8}run: \|\n((?: {10}.*\n)+)\n {2}planner-permissions:/)?.[1];
  assert.ok(script);
  const dir = mkdtempSync(join(tmpdir(), 'planner-ref-'));
  try {
    for (const [event, ref, protectedRef, expected] of [
      ['workflow_dispatch', 'refs/heads/main', 'true', 'true'],
      ['workflow_dispatch', 'refs/heads/Main', 'true', 'false'],
      ['workflow_dispatch', 'refs/heads/main', 'false', 'false'],
      ['push', 'refs/heads/main', 'true', 'false'],
    ]) {
      const output = join(dir, `${event}-${ref.split('/').at(-1)}-${protectedRef}`);
      const result = spawnSync('bash', ['-c', script], {
        env: {
          ...process.env,
          EVENT_NAME: event,
          SOURCE_REF: ref,
          REF_PROTECTED: protectedRef,
          GITHUB_OUTPUT: output,
        },
      });
      assert.equal(result.status, expected === 'true' ? 0 : 1, output);
      if (expected === 'false')
        assert.match(result.stderr.toString(), /manual dispatch on protected main/);
      assert.equal(read(output, 'utf8'), `allowed=${expected}\n`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
