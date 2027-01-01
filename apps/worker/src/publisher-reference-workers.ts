import { NativeConnection, Worker } from '@temporalio/worker';
import {
  createWorkflowDryPublisherHandler,
  type LocalReviewPublisher,
  type WorkflowDryPublisherReceipt,
} from './workflow-dry-publisher.js';
import type { PublisherReferenceInput } from './publisher-reference-workflow.js';
import type { ReviewWorkflowResult } from './types.js';

export interface PublisherReferenceTopology {
  readonly namespace: string;
  readonly orchestratorQueue: string;
  readonly agentQueue: string;
  readonly publisherQueue: string;
}

export interface PublisherReferenceReader {
  read(input: PublisherReferenceInput): Promise<unknown>;
}

export interface PublisherReferenceReviewActivity {
  complete(input: PublisherReferenceInput): Promise<ReviewWorkflowResult>;
}

export function validatePublisherReferenceTopology(topology: PublisherReferenceTopology): void {
  const queues = [topology.orchestratorQueue, topology.agentQueue, topology.publisherQueue];
  if (
    !topology.namespace ||
    queues.some((queue) => !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(queue)) ||
    new Set(queues).size !== 3
  ) {
    throw new Error('Invalid publisher rehearsal topology');
  }
}

/** Activity bindings for the agent and dry publisher workers. */
export function createPublisherReferenceActivities(
  reviewActivity: PublisherReferenceReviewActivity,
  reader: PublisherReferenceReader,
  publisher: LocalReviewPublisher,
) {
  return {
    async completePublisherReferenceReview(
      input: PublisherReferenceInput,
    ): Promise<ReviewWorkflowResult> {
      return reviewActivity.complete(input);
    },
    async publishPublisherReference(
      input: PublisherReferenceInput,
    ): Promise<{ readonly published: true }> {
      const payload = await reader.read(input);
      const handler = createWorkflowDryPublisherHandler({
        sourceNodeId: 'review',
        repository: input.repository,
        pullRequestNumber: input.pullRequestNumber,
        reviewedSha: input.headSha,
        publisher,
      });
      const receipt = handler({
        node: {
          id: 'publish',
          type: 'publisher',
          dependsOn: ['review'],
          config: { channel: 'github', mode: 'dry_run', timeoutMs: 5_000 },
        },
        dependencies: { review: payload },
      }) as WorkflowDryPublisherReceipt;
      if (
        receipt.reviewedSha !== input.headSha ||
        receipt.repository.toLowerCase() !== input.repository.toLowerCase()
      ) {
        throw new Error('Publisher receipt identity mismatch');
      }
      return { published: true };
    },
  };
}

export interface PublisherReferenceWorkerPorts {
  connect(address: string): Promise<NativeConnection>;
  create(options: Parameters<typeof Worker.create>[0]): Promise<Worker>;
}

const sdkPorts: PublisherReferenceWorkerPorts = {
  connect: (address) => NativeConnection.connect({ address }),
  create: (options) => Worker.create(options),
};

/** Explicit local opt-in launcher; creates one worker per validated queue. */
export async function runPublisherReferenceWorkers(
  address: string,
  topology: PublisherReferenceTopology,
  reviewActivity: PublisherReferenceReviewActivity,
  reader: PublisherReferenceReader,
  publisher: LocalReviewPublisher,
  ports: PublisherReferenceWorkerPorts = sdkPorts,
): Promise<void> {
  validatePublisherReferenceTopology(topology);
  let connection: NativeConnection | undefined;
  const workers: Worker[] = [];
  const runs: Promise<void>[] = [];
  try {
    connection = await ports.connect(address);
    const orchestration = await ports.create({
      connection,
      namespace: topology.namespace,
      taskQueue: topology.orchestratorQueue,
      workflowsPath: new URL('./publisher-reference-workflow.js', import.meta.url).pathname,
    });
    workers.push(orchestration);
    const orchestrationRun = orchestration.run();
    runs.push(orchestrationRun);
    void orchestrationRun.catch(() => workers.forEach((worker) => worker.shutdown()));
    const activities = createPublisherReferenceActivities(reviewActivity, reader, publisher);
    const agent = await ports.create({
      connection,
      namespace: topology.namespace,
      taskQueue: topology.agentQueue,
      activities: { completePublisherReferenceReview: activities.completePublisherReferenceReview },
    });
    workers.push(agent);
    const agentRun = agent.run();
    runs.push(agentRun);
    void agentRun.catch(() => workers.forEach((worker) => worker.shutdown()));
    const publisherWorker = await ports.create({
      connection,
      namespace: topology.namespace,
      taskQueue: topology.publisherQueue,
      activities: { publishPublisherReference: activities.publishPublisherReference },
    });
    workers.push(publisherWorker);
    const publisherRun = publisherWorker.run();
    runs.push(publisherRun);
    void publisherRun.catch(() => workers.forEach((worker) => worker.shutdown()));
    await Promise.all(runs);
  } finally {
    workers.forEach((worker) => {
      if (worker.getState() === 'RUNNING') worker.shutdown();
    });
    await Promise.allSettled(runs);
    await connection?.close();
  }
}
