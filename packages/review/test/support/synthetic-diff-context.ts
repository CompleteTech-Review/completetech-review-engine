import { createHash } from 'node:crypto';
import type { DiffPositionContext } from '../../src/publisher.js';
import type { MockReviewResult } from '../../src/types.js';

/** Synthetic diff evidence for renderer tests; never use this to infer a real PR diff. */
export function syntheticDiffContext(result: MockReviewResult): DiffPositionContext {
  const paths = [...new Set(result.findings.map((finding) => finding.file))];
  const files = paths.map((filename) => {
    const count = Math.max(
      1,
      ...result.findings.filter((f) => f.file === filename).map((f) => f.line ?? 1),
    );
    const content = Array.from({ length: count }, (_, line) => `synthetic line ${line + 1}\n`).join(
      '',
    );
    return {
      filename,
      status: 'added',
      sha: createHash('sha1')
        .update(`blob ${Buffer.byteLength(content)}\0`)
        .update(content)
        .digest('hex'),
      additions: count,
      deletions: 0,
      changes: count,
      content,
    };
  });
  const slash = result.repository.indexOf('/');
  return {
    snapshot: {
      owner: result.repository.slice(0, slash),
      repo: result.repository.slice(slash + 1),
      pullNumber: result.pullRequestNumber,
      headSha: result.headSha,
      files,
      diff: files
        .map(
          (file) =>
            `diff --git a/${file.filename} b/${file.filename}\n--- /dev/null\n+++ b/${file.filename}\n@@ -0,0 +1,${file.additions} @@\n+${file.content.trimEnd().replaceAll('\n', '\n+')}\n`,
        )
        .join(''),
    },
  };
}
