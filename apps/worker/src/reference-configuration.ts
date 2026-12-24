const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const LABEL = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const SCHEMA = /^[a-z_][a-z0-9_]{0,62}$/;
const LOOPBACK = new Set(['127.0.0.1', '[::1]']);

export interface ReferenceConfiguration {
  readonly tenantId: string;
  readonly developerMock: boolean;
  readonly tenantDatabaseUrl: string;
  readonly metadataDatabaseUrl: string;
  readonly schema: string;
  readonly temporalAddress: string;
  readonly namespace: string;
  readonly orchestratorQueue: string;
  readonly agentQueue: string;
  readonly sqsEndpoint: string;
  readonly queueUrl: string;
  readonly region: string;
}

function unavailable(): never {
  // URL constructors may include their input in messages: never expose them.
  throw new Error('Invalid explicit local reference configuration');
}

function localDatabase(value: string | undefined): { value: string; identity: string } {
  if (!value) return unavailable();
  try {
    const url = new URL(value);
    if (
      !['postgres:', 'postgresql:'].includes(url.protocol) ||
      !LOOPBACK.has(url.hostname) ||
      !url.username ||
      !url.pathname ||
      url.pathname === '/' ||
      url.search ||
      url.hash ||
      (url.port && (!/^\d+$/.test(url.port) || Number(url.port) < 1024))
    )
      return unavailable();
    return { value, identity: `${url.hostname}:${url.port || '5432'}${url.pathname}` };
  } catch {
    return unavailable();
  }
}

function topology(environment: NodeJS.ProcessEnv) {
  if (
    environment['CTR_QUEUE_REFERENCE_MODE'] !== 'local-synthetic' ||
    environment['BILLING_MODE'] !== 'disabled'
  )
    return unavailable();
  const temporalAddress = environment['CTR_QUEUE_TEMPORAL_ADDRESS'];
  const namespace = environment['CTR_QUEUE_TEMPORAL_NAMESPACE'];
  const orchestratorQueue =
    environment['CTR_QUEUE_ORCHESTRATOR_TASK_QUEUE'] ?? 'ctr-reference-orchestrator-v1';
  const agentQueue = environment['CTR_QUEUE_AGENT_TASK_QUEUE'] ?? 'ctr-reference-agents-v1';
  if (
    !temporalAddress ||
    !namespace ||
    !namespace.startsWith('ctr-reference-') ||
    !LABEL.test(namespace) ||
    !LABEL.test(orchestratorQueue) ||
    !LABEL.test(agentQueue) ||
    orchestratorQueue === agentQueue
  )
    return unavailable();
  try {
    const address = new URL(`http://${temporalAddress}`);
    if (
      !LOOPBACK.has(address.hostname) ||
      !address.port ||
      Number(address.port) < 1024 ||
      address.username ||
      address.password ||
      address.pathname !== '/' ||
      address.search ||
      address.hash ||
      address.host !== temporalAddress
    )
      return unavailable();
  } catch {
    return unavailable();
  }
  return { temporalAddress, namespace, orchestratorQueue, agentQueue };
}

/** Activity workers need no consumer-routing/SQS/capture credential. */
export function readReferenceWorkerConfiguration(environment: NodeJS.ProcessEnv) {
  const queues = topology(environment);
  const tenantId = environment['CTR_MOCK_TENANT_ID'];
  const tenant = localDatabase(environment['CTR_MOCK_TENANT_DATABASE_URL']);
  const schema = environment['CTR_MOCK_DATABASE_SCHEMA'] ?? 'public';
  if (!tenantId || !UUID.test(tenantId) || !SCHEMA.test(schema)) return unavailable();
  return Object.freeze({
    tenantId,
    tenantDatabaseUrl: tenant.value,
    schema,
    ...queues,
  });
}

/** The reference executable cannot silently fall back to Cloud or a migration pool. */
export function readReferenceConfiguration(environment: NodeJS.ProcessEnv): ReferenceConfiguration {
  const queues = topology(environment);
  const developerGrantMode = environment['CTR_QUEUE_DEVELOPER_GRANT_MODE'];
  if (developerGrantMode !== undefined && developerGrantMode !== 'fixture-v3') return unavailable();
  const tenantId = environment['CTR_SNAPSHOT_TENANT_ID'];
  const schema = environment['CTR_SNAPSHOT_DATABASE_SCHEMA'] ?? 'public';
  const tenant = localDatabase(environment['CTR_SNAPSHOT_TENANT_DATABASE_URL']);
  const metadata = localDatabase(environment['CTR_QUEUE_METADATA_DATABASE_URL']);
  const endpointValue = environment['CTR_QUEUE_SQS_ENDPOINT'];
  const queueValue = environment['CTR_QUEUE_URL'];
  const region = environment['CTR_QUEUE_REGION'] ?? 'us-east-1';
  if (
    !tenantId ||
    !UUID.test(tenantId) ||
    !SCHEMA.test(schema) ||
    tenant.identity !== metadata.identity ||
    !endpointValue ||
    !queueValue ||
    !/^[a-z]{2}(?:-gov)?-[a-z]+-\d$/.test(region)
  )
    return unavailable();
  try {
    const endpoint = new URL(endpointValue);
    const queue = new URL(queueValue);
    if (
      endpoint.protocol !== 'http:' ||
      !LOOPBACK.has(endpoint.hostname) ||
      !endpoint.port ||
      Number(endpoint.port) < 1024 ||
      endpoint.username ||
      endpoint.password ||
      endpoint.pathname !== '/' ||
      endpoint.search ||
      endpoint.hash ||
      queue.origin !== endpoint.origin ||
      queue.username ||
      queue.password ||
      queue.search ||
      queue.hash ||
      !/^\/\d{12}\/[A-Za-z0-9_-]{1,80}$/.test(queue.pathname) ||
      queue.pathname.toLowerCase().endsWith('.fifo')
    )
      return unavailable();
    return Object.freeze({
      tenantId,
      developerMock: developerGrantMode === 'fixture-v3',
      tenantDatabaseUrl: tenant.value,
      metadataDatabaseUrl: metadata.value,
      schema,
      ...queues,
      sqsEndpoint: endpoint.origin,
      queueUrl: queue.href,
      region,
    });
  } catch {
    return unavailable();
  }
}
