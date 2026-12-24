import { createPlannerProcessor, type PlannerProcessResult } from '@ctr/planner';
import { createPlannerStore, type ConsumerRouting, type TenantDatabase } from '@ctr/db';
import type {
  PlannerBinding,
  PlannerComment,
  PlannerCommentClient,
  PlannerIssue,
  PlannerPermission,
} from '@ctr/github-app/planner';

/** This transport is a synthetic loopback protocol, never a GitHub client. */
export function syntheticPlannerClient(
  endpoint: string,
  binding: PlannerBinding,
): PlannerCommentClient {
  const url = new URL(endpoint);
  if (
    url.protocol !== 'http:' ||
    !['127.0.0.1', '[::1]'].includes(url.hostname) ||
    !url.port ||
    Number(url.port) < 1024 ||
    url.username ||
    url.password ||
    url.pathname !== '/' ||
    url.search ||
    url.hash ||
    url.origin + '/' !== endpoint
  )
    throw new Error('Invalid synthetic planner endpoint');
  const lifetime = new AbortController();
  async function call<T>(operation: string, input: object, signal?: AbortSignal): Promise<T> {
    const active = AbortSignal.any([
      lifetime.signal,
      AbortSignal.timeout(10_000),
      ...(signal ? [signal] : []),
    ]);
    const response = await fetch(new URL(operation, url), {
      method: 'POST',
      redirect: 'error',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ binding, ...input }),
      signal: active,
    });
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      throw new Error('Synthetic planner unavailable');
    }
    if (!response.body) throw new Error('Synthetic planner unavailable');
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
      while (true) {
        const item = await reader.read();
        if (item.done) break;
        size += item.value.length;
        if (size > 1024 * 1024) throw new Error('Synthetic planner response too large');
        chunks.push(item.value);
      }
      return JSON.parse(Buffer.concat(chunks).toString('utf8')) as T;
    } finally {
      await reader.cancel().catch(() => {});
    }
  }
  return {
    getComment: (id, signal) => call<PlannerComment>('get-comment', { id }, signal),
    getIssue: (number, signal) => call<PlannerIssue>('get-issue', { number }, signal),
    getPermission: (login, actorId, signal) =>
      call<PlannerPermission>('get-permission', { login, actorId }, signal),
    listComments: (number, signal) => call<PlannerComment[]>('list-comments', { number }, signal),
    createComment: (number, body, signal) =>
      call<PlannerComment>('create-comment', { number, body }, signal),
    close: () => lifetime.abort(),
  };
}

export function createPlannerQueueDispatch(options: {
  tenantId: string;
  database: TenantDatabase;
  routing: ConsumerRouting;
  endpoint: string;
}) {
  // Validate before accepting queue work, even if no planner messages arrive.
  syntheticPlannerClient(options.endpoint, {
    app: 'planner',
    appId: 1,
    installationId: 1,
    repositoryId: 1,
    owner: 'fixture',
    repo: 'fixture',
  }).close();
  const processor = createPlannerProcessor({
    allowedTenants: [options.tenantId],
    store: createPlannerStore(options.database),
    plannerWrites: false,
    clientFactory: (binding) => syntheticPlannerClient(options.endpoint, binding),
  });
  return {
    async process(
      referenceId: string,
      signal?: AbortSignal,
    ): Promise<PlannerProcessResult | undefined> {
      const route = await options.routing.resolve(referenceId, signal);
      if (
        signal?.aborted ||
        !route ||
        route.tenantId !== options.tenantId ||
        route.app !== 'planner'
      )
        return undefined;
      return processor.process({ tenantId: options.tenantId, referenceId }, signal);
    },
    close: () => processor.close(),
  };
}
