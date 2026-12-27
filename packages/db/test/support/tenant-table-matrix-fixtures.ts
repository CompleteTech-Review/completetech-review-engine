import { createHash, randomUUID } from 'node:crypto';

export const quote = (name: string) => `"${name.replaceAll('"', '""')}"`;
const sql = (expression: string) => ({ expression });
const hash = (text: string) => createHash('sha256').update(text).digest('hex');
const digest = 'a'.repeat(64);
const head = 'a'.repeat(40);
const now = sql('clock_timestamp()');
const later = sql("clock_timestamp() + interval '1 day'");
export interface MatrixStep {
  table: string;
  row: Record<string, unknown>;
  before?: string[];
}

/** Explicit synthetic rows, in FK/trigger dependency order. No constraints are disabled. */
export function matrixSteps(tenant: string, ordinal: number): MatrixStep[] {
  const ids = new Map<string, string>();
  const id = (name: string): string => {
    if (!ids.has(name)) ids.set(name, randomUUID());
    return ids.get(name)!;
  };
  const steps: MatrixStep[] = [];
  const add = (table: string, row: Record<string, unknown>, hasId = true) => {
    steps.push({ table, row: { ...(hasId ? { id: id(table) } : {}), tenant_id: tenant, ...row } });
  };
  steps.push({
    table: 'tenants',
    row: { id: tenant, slug: `matrix-${tenant}`, name: 'Synthetic matrix' },
  });
  add(
    'subscription_connector_configurations',
    { connector_id: 'connector', provider: 'fixture', terms_version: 'v1', revision: 1 },
    false,
  );
  add(
    'subscription_terms_reviews',
    {
      connector_id: 'connector',
      id: 'review',
      connector_revision: 1,
      provider: 'fixture',
      terms_version: 'v1',
      decision: 'approved',
      reviewed_by: 'reviewer',
      reviewed_at: now,
      expires_at: later,
      revision: 1,
    },
    false,
  );
  add(
    'subscription_operator_authorizations',
    { role_oid: ordinal, role_name: 'fixture', enabled: true },
    false,
  );
  add(
    'subscription_connector_activations',
    {
      idempotency_key: 'fixture',
      connector_id: 'connector',
      config_revision: 1,
      review_revision: 1,
      role_oid: ordinal,
      role_name: 'fixture',
      authorization_generation: 1,
    },
    false,
  );
  add('organizations', { github_org_id: ordinal, login: `org-${ordinal}` });
  add('roles', { key: 'owner', name: 'Synthetic owner' });
  add('members', {
    organization_id: id('organizations'),
    github_user_id: ordinal,
    login: `user-${ordinal}`,
  });
  add('member_roles', { member_id: id('members'), role_id: id('roles') }, false);
  add('installations', {
    organization_id: id('organizations'),
    github_installation_id: ordinal,
    app_slug: 'review',
    app_namespace: 'review',
    github_app_id: 1,
  });
  add('repositories', {
    organization_id: id('organizations'),
    installation_id: id('installations'),
    github_repo_id: ordinal,
    full_name: `synthetic/repo-${ordinal}`,
  });
  add(
    'repository_installation_bindings',
    {
      repository_id: id('repositories'),
      installation_id: id('installations'),
      organization_id: id('organizations'),
      app_namespace: 'review',
      github_app_id: 1,
    },
    false,
  );
  const delivery = (key: string, app: string, installation: string) => ({
    id: id(key),
    app_slug: app,
    delivery_id: id(`${key}-guid`),
    event: 'pull_request',
    payload: {},
    signature_valid: true,
    installation_id: installation,
    github_app_id: 1,
    raw_body: Buffer.from('{}'),
    raw_sha256: hash('{}'),
    retained_headers: {},
    key_generation: 'current',
  });
  add('webhook_deliveries', delivery('webhook_deliveries', 'review', id('installations')));
  add('delivery_reconciliations', {
    app_slug: 'review',
    delivery_id: id('webhook_deliveries-guid'),
    status: 'pending',
  });
  add('webhook_outbox', {
    delivery_id: id('webhook_deliveries'),
    installation_id: id('installations'),
    app_namespace: 'review',
  });
  add('pull_requests', {
    repository_id: id('repositories'),
    github_pr_number: 1,
    title: 'Synthetic',
    author_login: 'synthetic',
    base_ref: 'main',
    head_ref: 'test',
    state: 'open',
  });
  add('commit_snapshots', {
    repository_id: id('repositories'),
    pull_request_id: id('pull_requests'),
    head_sha: head,
  });
  add('review_runs', {
    repository_id: id('repositories'),
    pull_request_id: id('pull_requests'),
    commit_snapshot_id: id('commit_snapshots'),
    head_sha: head,
  });
  add('evidence_upload_admission_roles', { role_oid: ordinal, role_name: 'fixture' }, false);
  add(
    'evidence_upload_approvals',
    {
      review_run_id: id('review_runs'),
      installation_id: id('installations'),
      repository_id: id('repositories'),
      head_sha: head,
      workflow_ref: 'fixture',
      workflow_sha: head,
      github_run_id: '1',
      github_run_attempt: '1',
      tool_name: 'fixture',
      tool_version: 'v1',
      tier: 0,
      expires_at: later,
    },
    false,
  );
  add(
    'evidence_upload_receipts',
    {
      installation_id: id('installations'),
      token_digest: digest,
      token_expires_at: later,
      admitted_at: now,
    },
    false,
  );
  add('context_snapshots', {
    review_run_id: id('review_runs'),
    head_sha: head,
    content_hash: digest,
  });
  add(
    'shared_context_artifacts',
    {
      review_run_id: id('review_runs'),
      head_sha: head,
      context_snapshot_id: id('context_snapshots'),
      content_hash: digest,
      byte_length: 1,
      expires_at: '2099-01-01T00:00:00.000Z',
      ciphertext: Buffer.from('synthetic'),
    },
    false,
  );
  add('tool_executions', {
    review_run_id: id('review_runs'),
    head_sha: head,
    context_snapshot_id: id('context_snapshots'),
    tool_name: 'synthetic',
    status: 'completed',
  });
  const classification = { taxonomyVersion: 'ctr-areas-v1', files: [], areas: [] };
  add(
    'review_run_change_areas',
    {
      review_run_id: id('review_runs'),
      snapshot_id: id('commit_snapshots'),
      head_sha: head,
      taxonomy_version: classification.taxonomyVersion,
      classification,
      classification_digest: hash(JSON.stringify(classification)),
    },
    false,
  );
  add('policy_versions', {
    scope: 'platform',
    version: 1,
    document: {},
    checksum: digest,
    created_by: 'synthetic',
  });
  add('repository_config_snapshots', {
    repository_id: id('repositories'),
    source_branch: 'main',
    source_sha: head,
    document: {},
  });
  add('billing_accounts', {});
  add('billing_channels', {
    // Migration 0019 cannot derive retry identity from default effective_from.
    idempotency_key: id('billing-channel-key'),
    billing_account_id: id('billing_accounts'),
    channel: 'disabled',
    authoritative: true,
  });
  add('subscriptions', {
    billing_account_id: id('billing_accounts'),
    plan_id: id('plans'),
    status: 'active',
    current_period_start: now,
  });
  add('entitlements', {
    billing_account_id: id('billing_accounts'),
    key: 'matrix',
    value: {},
    source: 'override',
    effective_from: now,
  });
  add(
    'developer_review_credentials',
    {
      role_oid: ordinal,
      role_name: `matrix-role-${ordinal}`,
      entitlement_id: id('entitlements'),
      valid_from: now,
      valid_to: later,
    },
    false,
  );
  add('agent_configurations', {
    agent_manifest_id: id('agent_manifests'),
    version: 1,
    model_alias: 'synthetic',
  });
  add('fusion_groups', { review_run_id: id('review_runs'), name: 'synthetic' });
  add(
    'fusion_group_members',
    { fusion_group_id: id('fusion_groups'), agent_manifest_id: id('agent_manifests'), position: 0 },
    false,
  );
  add('review_run_agents', {
    review_run_id: id('review_runs'),
    agent_manifest_id: id('agent_manifests'),
    stage: 'synthetic',
    status: 'pending',
  });
  add('payment_provider_events', {
    provider: 'stripe',
    provider_event_id: id('payment-event'),
    event_type: 'synthetic',
    payload: {},
  });
  add('reconciliation_records', {
    provider: 'stripe',
    reconciliation_key: id('reconciliation-key'),
    object_type: 'account',
    object_id: 'synthetic',
    outcome: 'matched',
  });
  add('audit_events', {
    actor_type: 'system',
    actor_id: 'synthetic',
    action: 'matrix',
    scope: 'tenant',
  });
  add('usage_ledger_accounts', { review_unit_balance: 1000, monetary_balance_micros: 100000 });
  add('usage_reservations', {
    review_run_id: id('review_runs'),
    account_id: id('usage_ledger_accounts'),
    requested_units: 100,
    requested_cost_micros: 10000,
    idempotency_key: id('reservation-key'),
  });
  add('review_unit_quotes', {
    account_id: id('usage_ledger_accounts'),
    review_run_id: id('review_runs'),
    idempotency_key: id('quote-key'),
    quoted_units: 100,
    quoted_cost_micros: 10000,
    formula_version: 'matrix-v1',
  });
  add('credit_ledger_entries', {
    account_id: id('usage_ledger_accounts'),
    reservation_id: id('usage_reservations'),
    idempotency_key: id('credit-key'),
    units_delta: 1,
    reason: 'synthetic grant',
  });
  add('usage_events', {
    reservation_id: id('usage_reservations'),
    kind: 'review',
    units: 1,
    cost_micros: 0,
    idempotency_key: id('usage-key'),
  });
  add('model_invocations', {
    reservation_id: id('usage_reservations'),
    review_run_id: id('review_runs'),
    provider: 'mock',
    model: 'synthetic',
    input_tokens: 0,
    output_tokens: 0,
    cost_micros: 0,
    status: 'completed',
    idempotency_key: id('invocation-key'),
  });
  add(
    'model_invocation_lineage',
    {
      model_invocation_id: id('model_invocations'),
      review_run_id: id('review_runs'),
      head_sha: head,
      context_snapshot_id: id('context_snapshots'),
      endpoint_fingerprint: digest,
      template_version: 'v1',
    },
    false,
  );
  add('usage_settlements', { reservation_id: id('usage_reservations'), currency: 'USD' });
  const finding = {
    review_run_id: id('review_runs'),
    review_run_agent_id: id('review_run_agents'),
    agent_manifest_id: id('agent_manifests'),
    severity: 'info',
    evidence_level: 'model_inferred',
    confidence: 0.5,
  };
  add('findings', {
    ...finding,
    fingerprint: 'synthetic',
    title: 'Synthetic',
    body: 'Synthetic',
    file_path: 'synthetic.ts',
    head_sha: head,
  });
  add('finding_evidence', {
    finding_id: id('findings'),
    source: 'model',
    evidence_level: 'model_inferred',
    evidence_tier: 0,
    summary: 'Synthetic',
  });
  add('finding_votes', {
    ...finding,
    finding_id: id('findings'),
    model_invocation_id: id('model_invocations'),
    idempotency_key: id('vote-key'),
    vote: 'agree',
    rationale: 'Synthetic',
  });
  add('resolution_events', {
    finding_id: id('findings'),
    event_type: 'opened',
    to_status: 'open',
    actor_type: 'system',
    actor_id: 'synthetic',
  });
  add('consensus_decisions', {
    finding_id: id('findings'),
    review_run_id: id('review_runs'),
    outcome: 'accepted',
    severity: 'info',
    evidence_level: 'model_inferred',
    confidence: 0.5,
    votes_for: 1,
    rationale: 'Synthetic',
    decided_by: 'synthetic',
  });
  add('github_publications', {
    review_run_id: id('review_runs'),
    repository_id: id('repositories'),
    pull_request_id: id('pull_requests'),
    head_sha: head,
    kind: 'review',
    idempotency_key: id('publication-key'),
  });
  add('review_checks', { review_run_id: id('review_runs'), name: 'synthetic', head_sha: head });
  add('feedback_signals', {
    review_run_id: id('review_runs'),
    finding_id: id('findings'),
    signal: 'thumbs_up',
    actor_type: 'system',
    actor_id: 'synthetic',
    idempotency_key: id('feedback-key'),
  });
  add('suppressions', {
    scope: 'fingerprint',
    fingerprint: 'synthetic',
    reason: 'Synthetic',
    created_by: 'synthetic',
    audit_event_id: id('audit_events'),
    expires_at: later,
  });
  add('overrides', {
    review_run_id: id('review_runs'),
    finding_id: id('findings'),
    actor_type: 'system',
    actor_id: 'synthetic',
    reason: 'Synthetic',
    scope: 'finding',
    head_sha: head,
    audit_event_id: id('audit_events'),
  });
  add('workflow_templates', { slug: 'synthetic', name: 'Synthetic' });
  add('workflow_versions', {
    template_id: id('workflow_templates'),
    version: 1,
    document: {},
    content_hash: digest,
  });
  add('workflow_stages', {
    workflow_version_id: id('workflow_versions'),
    stage_key: 'start',
    node_type: 'trigger',
    ordinal: 1,
  });
  add(
    'review_execution_evidence',
    {
      review_run_id: id('review_runs'),
      head_sha: head,
      input_digest: digest,
      configuration_digest: digest,
      evidence_digest: digest,
      input_document: {},
      configuration: {},
      outcome: { status: 'completed', decision: 'non_blocking' },
      execution_status: 'completed',
      decision: 'non_blocking',
    },
    false,
  );
  add(
    'installation_lifecycle_state',
    { installation_id: id('installations'), revision: 1, state: 'active' },
    false,
  );
  add(
    'installation_lifecycle_receipts',
    {
      installation_id: id('installations'),
      delivery_id: id('lifecycle-delivery'),
      expected_revision: 0,
      observation: {},
      observation_sha256: hash('{}'),
      revision: 1,
      state: 'active',
    },
    false,
  );
  add(
    'review_workflow_handoffs',
    {
      run_id: id('review_runs'),
      snapshot_id: id('commit_snapshots'),
      head_sha: head,
      content_hash: digest,
      repository: 'synthetic/repo',
      pull_number: 1,
      workflow_id: `ctr-queued-review-v1-${id('review_runs')}`,
      namespace: 'synthetic',
      orchestrator_queue: 'synthetic-review',
      agent_queue: 'synthetic-agent',
      input_digest: digest,
    },
    false,
  );
  add(
    'webhook_workflow_receipts',
    { reference_id: id('webhook_outbox'), run_id: id('review_runs') },
    false,
  );
  add(
    'review_transport_outcomes',
    {
      review_run_id: id('review_runs'),
      temporal_run_id: id('temporal-run'),
      transport_status: 'failed',
    },
    false,
  );
  // Handoffs must be inserted prepared, then advanced through starting.
  steps[steps.length - 1]!.before = [
    `UPDATE review_workflow_handoffs SET state='starting' WHERE run_id='${id('review_runs')}'`,
    `UPDATE review_workflow_handoffs SET state='started', temporal_run_id='${id('temporal-run')}' WHERE run_id='${id('review_runs')}'`,
  ];
  add(
    'review_draft_cancellations',
    {
      review_run_id: id('review_runs'),
      temporal_run_id: id('temporal-run'),
      reference_id: id('webhook_outbox'),
    },
    false,
  );
  const encrypted = `v1.synthetic.${'a'.repeat(16)}.synthetic.${'a'.repeat(22)}`;
  add(
    'identity_oauth_states',
    {
      app_namespace: 'review',
      github_app_id: 1,
      state_hash: digest,
      encrypted_verifier: encrypted,
      expires_at: sql("clock_timestamp() + interval '5 minutes'"),
    },
    false,
  );
  add('identity_sessions', {
    app_namespace: 'review',
    github_app_id: 1,
    session_hash: digest,
    csrf_hash: digest,
    member_id: id('members'),
    github_user_id: ordinal,
    login: 'synthetic',
    encrypted_token: encrypted,
    privilege_fingerprint: digest,
    token_expires_at: later,
    absolute_expires_at: sql("clock_timestamp() + interval '1 hour'"),
  });
  // Planner dependencies use a distinct app-qualified installation and outbox.
  add('installations', {
    id: id('planner-installation'),
    organization_id: id('organizations'),
    github_installation_id: ordinal + 1000,
    app_slug: 'planner',
    app_namespace: 'planner',
    github_app_id: 1,
  });
  add('webhook_deliveries', delivery('planner-delivery', 'planner', id('planner-installation')));
  add('webhook_outbox', {
    id: id('planner-outbox'),
    delivery_id: id('planner-delivery'),
    installation_id: id('planner-installation'),
    app_namespace: 'planner',
  });
  add('planner_sessions', {
    repository_id: id('repositories'),
    installation_id: id('planner-installation'),
    github_app_id: 1,
    github_installation_id: ordinal + 1000,
    github_repository_id: ordinal,
    repository_full_name: 'synthetic/repo',
    issue_number: 1,
  });
  const scope = JSON.stringify({
    interview_id: id('planner_interviews'),
    summary: 'Synthetic scope',
    requirements: [
      { key: 'R1', description: 'Requirement', source: 'Interview', status: 'proposed' },
    ],
    recommendations: [
      { key: 'REC1', specialist_id: 'synthetic-specialist', body: 'Recommendation' },
    ],
    verifier_checks: [{ key: 'V1', verifier: 'verifier', result: 'Recorded' }],
  });
  // Use PostgreSQL's exact jsonb output for both the immutable bytes and their digest.
  const document = `'${scope.replaceAll("'", "''")}'::jsonb::text`;
  add('planner_drafts', {
    session_id: id('planner_sessions'),
    version: 1,
    document_json: sql(document),
    content_hash: sql(`encode(sha256(convert_to(${document},'UTF8')),'hex')`),
  });
  add('planner_attempts', {
    session_id: id('planner_sessions'),
    reference_id: id('planner-outbox'),
    comment_id: 1,
    actor_id: 1,
    actor_login: 'synthetic',
    command: 'help',
    command_hash: digest,
    permission: 'none',
    permission_source: 'unresolved',
    permission_checked_at: now,
    outcome: 'help',
  });
  add('planner_comment_fences', {
    id: ordinal,
    session_id: id('planner_sessions'),
    comment_id: 1,
    reference_id: id('planner-outbox'),
  });
  add('planner_interviews', {
    session_id: id('planner_sessions'),
    repository_id: id('repositories'),
    session_key: 'matrix-interview',
    round_limit: 3,
  });
  add(
    'planner_scope_drafts',
    {
      draft_id: id('planner_drafts'),
      session_id: id('planner_sessions'),
      interview_id: id('planner_interviews'),
      summary: 'Synthetic scope',
    },
    false,
  );
  add(
    'planner_scope_requirements',
    {
      draft_id: id('planner_drafts'),
      requirement_key: 'R1',
      description: 'Requirement',
      source: 'Interview',
      status: 'proposed',
    },
    false,
  );
  add(
    'planner_scope_recommendations',
    {
      draft_id: id('planner_drafts'),
      recommendation_key: 'REC1',
      specialist_id: 'synthetic-specialist',
      body: 'Recommendation',
    },
    false,
  );
  add(
    'planner_scope_verifier_checks',
    {
      draft_id: id('planner_drafts'),
      check_key: 'V1',
      verifier: 'verifier',
      result: 'Recorded',
    },
    false,
  );
  add('planner_scope_posts', { draft_id: id('planner_drafts'), kind: 'seal' }, false);
  add('planner_interview_engagements', {
    interview_id: id('planner_interviews'),
    specialist_id: 'synthetic-specialist',
    reason: 'Synthetic engagement',
  });
  add('planner_interview_rounds', {
    interview_id: id('planner_interviews'),
    round_number: 1,
    comment_id: 1,
    bot_actor_id: 1,
    body: 'Synthetic interview',
    body_hash: hash('Synthetic interview'),
  });
  add('planner_interview_questions', {
    interview_id: id('planner_interviews'),
    round_id: id('planner_interview_rounds'),
    question_number: 1,
    position: 1,
    specialist_id: 'synthetic-specialist',
    prompt: 'Synthetic question?',
  });
  add(
    'planner_interview_options',
    {
      question_id: id('planner_interview_questions'),
      option_key: 'A',
      option_text: 'Synthetic option',
    },
    false,
  );
  add(
    'planner_interview_round_seals',
    {
      round_id: id('planner_interview_rounds'),
      interview_id: id('planner_interviews'),
    },
    false,
  );
  add('planner_interview_observations', {
    interview_id: id('planner_interviews'),
    round_id: id('planner_interview_rounds'),
    reference_id: id('planner-outbox'),
    fence_id: ordinal,
    event_updated_at: now,
    actor_id: 1,
    actor_login: 'synthetic',
    permission: 'write',
    permission_source: 'github_live',
    permission_checked_at: now,
    live_body_hash: digest,
    outcome: 'accepted',
  });
  add('planner_interview_answers', {
    interview_id: id('planner_interviews'),
    round_id: id('planner_interview_rounds'),
    question_id: id('planner_interview_questions'),
    observation_id: id('planner_interview_observations'),
    option_key: 'A',
  });
  add(
    'planner_interview_completions',
    {
      interview_id: id('planner_interviews'),
    },
    false,
  );
  add('planner_delivery_observations', {
    id: ordinal,
    reference_id: id('planner-outbox'),
    attempt_id: id('planner_attempts'),
    fence_id: ordinal,
    permission: 'none',
    permission_source: 'unresolved',
    permission_checked_at: now,
    decision_outcome: 'help',
  });
  add('planner_dry_run_authorizations', {
    session_id: id('planner_sessions'),
    draft_id: id('planner_drafts'),
    attempt_id: id('planner_attempts'),
  });
  add('planner_ignored_deliveries', { reference_id: id('planner-outbox'), reason: 'non_command' });
  add('planner_receipts', {
    session_id: id('planner_sessions'),
    attempt_id: id('planner_attempts'),
    body: 'Synthetic',
    body_hash: hash('Synthetic'),
  });
  add(
    'planner_send_resolutions',
    {
      receipt_id: id('planner_receipts'),
      lease_epoch: 1,
      lease_owner: id('planner-lease'),
      reason: 'not_dispatched',
      retry_not_before: sql("clock_timestamp() + interval '1 minute'"),
    },
    false,
  );
  steps.at(-1)!.before = [
    `UPDATE planner_receipts SET state='prepared',lease_epoch=1,lease_owner='${id('planner-lease')}',lease_until=clock_timestamp()+interval '55 seconds' WHERE id='${id('planner_receipts')}'`,
    `UPDATE planner_receipts SET state='sending' WHERE id='${id('planner_receipts')}'`,
  ];
  add('evidence_artifacts', {
    review_run_id: id('review_runs'),
    head_sha: head,
    plaintext_digest: digest,
    plaintext_bytes: 1,
    expires_at: later,
  });
  add('provider_connection_versions', {
    version: 1,
    provider_id: 'mock',
    endpoint_origin: 'mock://local',
    vault_reference: 'vault://synthetic/matrix',
  });
  add('provider_connection_states', { id: id('provider_connection_versions'), version: 1 });
  add('model_registry_versions', {
    version: 1,
    connection_id: id('provider_connection_versions'),
    connection_version: 1,
    model_alias: 'synthetic',
    streaming: false,
    structured_output: false,
    context_window: 1000,
    max_output_tokens: 100,
    prompt_compatibility: 'ctr-review/v1',
  });
  add('model_registry_states', { id: id('model_registry_versions'), version: 1 });
  add(
    'review_run_file_analysis',
    {
      review_run_id: id('review_runs'),
      snapshot_id: id('commit_snapshots'),
      head_sha: head,
      input_digest: digest,
      analysis: {
        baseSha: head,
        snapshotHash: digest,
        attributesHash: digest,
        policyDigest: digest,
      },
    },
    false,
  );
  add(
    'review_run_routing',
    {
      review_run_id: id('review_runs'),
      snapshot_id: id('commit_snapshots'),
      head_sha: head,
      input_digest: digest,
      floor_depth: 1,
      model_id: id('model_registry_versions'),
      model_version: 1,
      decision: {
        tableVersion: 'ctr-routing-floor-v1',
        mandatoryAgents: ['security-reviewer'],
        selectedAgents: ['security-reviewer'],
        depth: 1,
        justification: 'Retain the synthetic security floor.',
      },
    },
    false,
  );
  add('model_probe_receipts', {
    model_id: id('model_registry_versions'),
    model_version: 1,
    checked_at: sql("date_trunc('milliseconds',clock_timestamp())"),
    outcome: 'passed',
    profile: 'ctr-provider-text-json/v1',
    evidence: 'adapter-invocation',
    transport_provenance: 'unattested',
    input_tokens: 8,
    output_tokens: 3,
  });
  add('provider_activation_reviews', {
    connection_id: id('provider_connection_versions'),
    connection_version: 1,
    provider_fingerprint: 'sha256:ac8d6c8cbb6a877f3d3be7649d020b136100d04638d5ff730217cc09456f62c5',
    contract_version: 'synthetic/v1',
    contract_sha256: `sha256:${digest}`,
    document_url: 'https://example.invalid/synthetic',
    reviewed_by: 'synthetic',
    reviewed_at: sql("date_trunc('milliseconds',clock_timestamp())"),
    expires_at: sql("date_trunc('milliseconds',clock_timestamp())+interval '1 day'"),
    decision: 'rejected',
  });
  add(
    'eval_corpora',
    {
      corpus_digest: digest,
      provenance: {
        format: 'companion-v1+exact-matchers/v1',
        cases: [{ id: 'synthetic', caseDigest: digest, headDigest: digest, expectedFindings: 0 }],
      },
    },
    false,
  );
  add(
    'eval_runs',
    {
      run_id: id('eval_runs'),
      corpus_digest: digest,
      configuration_digest: digest,
      configuration: {
        mode: 'mock-default-v1',
        agent: 'mock-reviewer',
        agentVersion: '1.0.0',
        model: 'ctr-mock/heuristic-v1',
        preset: 'default',
      },
      runtime_provenance: { runnerVersion: 'ctr-eval/mock-default-v1', executableDigest: digest },
      lease_until: sql("clock_timestamp()+interval '60 seconds'"),
    },
    false,
  );
  add(
    'eval_results',
    {
      run_id: id('eval_runs'),
      case_id: 'synthetic',
      result: {
        caseId: 'synthetic',
        caseDigest: digest,
        headDigest: digest,
        resultDigest: null,
        status: 'not_run',
        truePositives: 0,
        falsePositives: 0,
        falseNegatives: 0,
        blockingTruePositives: 0,
        blockingFalsePositives: 0,
        expectedFindings: 0,
        actualFindings: 0,
        clean: true,
        falseBlock: false,
        inlineComments: 0,
        elapsedMs: 0,
        inputTokens: 0,
        outputTokens: 0,
      },
    },
    false,
  );
  add('allowed_model_pool_versions', { version: 1, member_count: 1 });
  add(
    'allowed_model_pool_members',
    {
      pool_id: id('allowed_model_pool_versions'),
      pool_version: 1,
      ordinal: 0,
      model_id: id('model_registry_versions'),
      model_version: 1,
    },
    false,
  );
  add('model_fallback_list_versions', { version: 1, member_count: 1 });
  add(
    'model_fallback_list_members',
    {
      list_id: id('model_fallback_list_versions'),
      list_version: 1,
      ordinal: 0,
      model_id: id('model_registry_versions'),
      model_version: 1,
    },
    false,
  );
  add('tier_mapping_versions', {
    version: 1,
    tier_key: 'synthetic',
    pool_id: id('allowed_model_pool_versions'),
    pool_version: 1,
  });
  add('model_use_grant_locks', { actor_type: 'system', actor_id: 'synthetic' }, false);
  add(
    'model_use_grants',
    {
      actor_type: 'system',
      actor_id: 'synthetic',
      model_id: id('model_registry_versions'),
      model_version: 1,
      expires_at: later,
    },
    false,
  );
  // These records need committed lifecycle boundaries; the matrix stages their
  // prerequisites in separate transactions before probing each candidate.
  add('planner_manifests', {
    session_id: id('planner_sessions'),
    draft_id: id('planner_drafts'),
  });
  add(
    'planner_plan_items',
    {
      manifest_id: id('planner_manifests'),
      item_key: 'item',
      position: 1,
      action: 'create',
      expected_digest: digest,
    },
    false,
  );
  add('planner_manifest_seals', { manifest_id: id('planner_manifests') }, false);
  add('planner_plan_approvals', {
    manifest_id: id('planner_manifests'),
    session_id: id('planner_sessions'),
    draft_id: id('planner_drafts'),
    actor_id: 1,
    permission: 'write',
    permission_source: 'github_live',
    permission_checked_at: now,
  });
  add('planner_write_receipts', {
    manifest_id: id('planner_manifests'),
    approval_id: id('planner_plan_approvals'),
    actor_id: 1,
    permission: 'write',
    permission_source: 'github_live',
    permission_checked_at: now,
  });
  add(
    'planner_write_receipt_items',
    {
      receipt_id: id('planner_write_receipts'),
      manifest_id: id('planner_manifests'),
      item_key: 'item',
      object_id: 'object',
      observed_digest: digest,
      observed_at: now,
    },
    false,
  );
  add('planner_write_receipt_completions', { receipt_id: id('planner_write_receipts') }, false);
  // Global catalogs are prerequisites, not tenant-scoped coverage claims.
  return [
    {
      table: 'plans',
      row: { id: id('plans'), code: `matrix-${ordinal}`, name: 'Synthetic', tier: 'free' },
    },
    {
      table: 'agent_manifests',
      row: {
        id: id('agent_manifests'),
        key: `matrix-${ordinal}`,
        version: '1.0.0',
        name: 'Synthetic',
        document: {},
        checksum: digest,
        created_by: 'synthetic',
      },
    },
    ...steps,
  ];
}

export function insertStep(step: MatrixStep, returning = false) {
  const values: unknown[] = [];
  const expressions = Object.values(step.row).map((value) => {
    if (value && typeof value === 'object' && 'expression' in value)
      return String(value.expression);
    values.push(value);
    return `$${values.length}`;
  });
  return {
    text: `INSERT INTO ${quote(step.table)} (${Object.keys(step.row).map(quote).join(',')}) OVERRIDING SYSTEM VALUE VALUES (${expressions.join(',')})${returning ? ' RETURNING *' : ''}`,
    values,
  };
}
