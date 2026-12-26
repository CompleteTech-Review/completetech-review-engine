export async function runProbes({ owner, repo, pr, sha, nonce }, request) {
  const base = `/repos/${owner}/${repo}`;
  const probes = [
    [
      'contents',
      `${base}/contents/permission-probe-${nonce}.txt`,
      'PUT',
      {
        message: 'Sandbox planner permission probe',
        content: Buffer.from('Sandbox permission probe\n').toString('base64'),
      },
    ],
    [
      'review',
      `${base}/pulls/${pr}/reviews`,
      'POST',
      {
        body: 'Sandbox planner permission probe',
        event: 'COMMENT',
        commit_id: sha,
      },
    ],
    [
      'check',
      `${base}/check-runs`,
      'POST',
      {
        name: 'Sandbox planner permission probe',
        head_sha: sha,
        status: 'completed',
        conclusion: 'neutral',
      },
    ],
  ];
  const failed = [];
  for (const [name, path, method, body] of probes) {
    try {
      const result = await request(path, method, body);
      if (
        result.status !== 403 ||
        result.data?.message !== 'Resource not accessible by integration'
      )
        failed.push(name);
    } catch {
      failed.push(name);
    }
  }
  if (failed.length) throw new Error(`permission probes failed: ${failed.join(', ')}`);
}
