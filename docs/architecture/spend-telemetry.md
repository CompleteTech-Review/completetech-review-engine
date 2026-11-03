# Spend telemetry

`@ctr/core` computes a deterministic spend snapshot from the usage ledger rows, and
`@ctr/review` records the snapshot through the OpenTelemetry telemetry seam. The core
module is infrastructure-free: the caller supplies rows from `usage_reservations`,
`usage_events` and `usage_settlements`.

## Snapshot

| Field                     | Meaning                                                                                  |
| ------------------------- | ---------------------------------------------------------------------------------------- |
| `committedMicros`         | Sum of every reservation's requested cost (the amount admitted for review work)          |
| `reservedMicros`          | Reserved cost still open on `reserved` reservations                                      |
| `actualMicros`            | Sum of usage event costs, including review, model and tool events                        |
| `settledMicros`           | Sum of finalized settlement costs                                                        |
| `overageMicros`           | Sum of settlement overage above the reserved cap                                         |
| `releasedMicros`          | Sum of unused reserve released at settlement                                             |
| `byModel`                 | Model attribution from usage event `details.model`: actual micros, units and event count |
| `byTool`                  | Tool attribution from usage event `details.tool`: actual micros, units and event count   |
| `unattributedModelMicros` | Model-event spend without `details.model`                                                |
| `unattributedToolMicros`  | Tool-event spend without `details.tool`                                                  |

`computeSpendSnapshot` validates every row, rejects negative/fractional cost values and
sorts model/tool keys so the result is stable across runs. Review events contribute to
actual spend but are not attributed to a model or tool.

## Anomalies

`detectSpendAnomalies` returns sorted operator-facing alerts:

| Code                       | Severity | Trigger                                      |
| -------------------------- | -------- | -------------------------------------------- |
| `actual_exceeds_committed` | critical | actual spend is greater than committed spend |
| `overage`                  | warning  | settlements contain overage                  |
| `unattributed_model_spend` | warning  | model spend has no model attribution         |
| `unattributed_tool_spend`  | warning  | tool spend has no tool attribution           |
| `model_concentration`      | warning  | one model's share exceeds `maxModelShare`    |
| `tool_concentration`       | warning  | one tool's share exceeds `maxToolShare`      |

Defaults are `maxModelShare=0.9`, `maxToolShare=0.9`, `minShareMicros=1_000_000`,
`alertOnOverage=true` and `alertOnUnattributed=true`. Concentration only applies above
`minShareMicros`; the share boundary is inclusive, so a share equal to the maximum does
not alert. Each alert carries the total actual/committed spend where relevant, plus the
specific overage, unattributed or attributed amount, the share and the model/tool name.

## Telemetry

`recordSpendTelemetry` in `@ctr/review` records:

- `ctr.spend.committed_micros`, `reserved_micros`, `actual_micros`, `settled_micros`,
  `overage_micros`, `released_micros`
- `ctr.spend.unattributed_model_micros` and `unattributed_tool_micros`
- `ctr.spend.model_micros` and `model_units` with a `model` attribute
- `ctr.spend.tool_micros` and `tool_units` with a `tool` attribute

Each anomaly emits a structured `spend.anomaly` log with the run/tenant IDs, code,
attribution and spend values. Critical anomalies use `error`; warnings use `warn`. The
function returns the anomalies so the caller can also persist or render them.

## Privacy

Spend telemetry carries only identifiers, costs, units, model/tool names and event counts.
It never carries prompts, file contents or finding text.
