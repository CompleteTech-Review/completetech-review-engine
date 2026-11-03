# Review operations telemetry dashboard

<!-- ctr-key: CTR-E21-F11-T02 -->

Source of truth: [`infra/observability/dashboards/review-operations.json`](../../infra/observability/dashboards/review-operations.json).
The dashboard covers the queue, agent-failure and false-positive review telemetry for a
single tenant.

## Panels

- **Queue depth and status** — open `review_runs` by lifecycle status. A queue that keeps
  growing, or a run that stays `queued`/`running` for more than ten minutes, is an
  operator action: inspect the worker and Temporal history before admitting more work.
- **Agent failure rate** — failed `review_run_agents` divided by all agent runs, by agent
  and stage. Investigate any failed mandatory agent immediately; investigate a rate above
  10% as a quality/availability issue. Correlate with the `review.run` and `gen_ai.chat`
  spans from [observability.md](../architecture/observability.md).
- **False-positive rate** — distinct findings marked `false_positive` or `dismiss` divided
  by all findings. Review the weekly trend with the quality and pricing owners; a rising
  rate feeds both the evaluation corpus and the cost-per-PR pricing review
  ([spend telemetry](../architecture/spend-telemetry.md)).

## Import

1. Use Grafana 11 or newer with a PostgreSQL data source that has a **read-only** role.
   The SQL only reads `review_runs`, `review_run_agents`, `agent_manifests`, `findings`,
   `feedback_signals` and `tenants`.
2. Import `review-operations.json` and select the Postgres data source.
3. Select a tenant in the **Tenant** variable. Every panel filters on that tenant slug;
   the SQL does not expose another tenant's rows.
4. The dashboard refreshes every minute. The time picker is for navigation; the panels
   show current-state aggregates.

## Safety and privacy

The dashboard exposes lifecycle status, agent/stage identifiers, finding counts and
feedback counts. It does not select prompt text, file contents or finding bodies. Keep the
database role read-only and grant it only the tables above.

## Links

- [Dashboard JSON](../../infra/observability/dashboards/review-operations.json)
- [Observability baseline](../architecture/observability.md)
- [Spend telemetry](../architecture/spend-telemetry.md)
- [Cost-per-PR reporting](../architecture/cost-per-pr-reporting.md)
- Issue #720
